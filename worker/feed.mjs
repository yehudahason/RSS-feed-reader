import dns from 'node:dns'
import { isIP } from 'node:net'
import { createHash } from 'node:crypto'
import { decodeXml, parseFeed } from '../server/parser.mjs'
import { validateUrl, isPublicIPv4, feedHeaders, feedCachePolicy, feedHttpError, MAX_FEED_BYTES, FEED_TIMEOUT_MS, MAX_REDIRECTS, REDIRECT_STATUSES } from '../server/feed-policy.mjs'

const CACHE_NAMESPACE = 'frontpage-feeds-v1'
const CACHE_RETENTION = 86400 // Retain public validators for revalidation, not freshness.
const DEFAULT_MAX_ENTRIES = 100
const canonicalHost = hostname => hostname.toLowerCase().replace(/\.$/, '')

export class ApiError extends Error {
  constructor(status, message, retryAfter) {
    super(message)
    this.status = status
    this.retryAfter = retryAfter
  }
}

export async function checkLimit(binding, key) {
  if (!binding || typeof binding.limit !== 'function') {
    throw new ApiError(503, 'Feed rate limiter is unavailable. Please try again shortly.', 5)
  }
  let result
  try { result = await binding.limit({ key }) }
  catch { throw new ApiError(503, 'Feed rate limiter is unavailable. Please try again shortly.', 5) }
  if (!result.success) throw new ApiError(429, 'Too many requests. Please try again in a minute.', 60)
}

export function validateWorkerUrl(raw, ownHost) {
  if (typeof raw !== 'string' || raw.length > 4096) throw new Error('Enter a valid HTTPS or HTTP feed URL.')
  const url = validateUrl(raw)
  const host = canonicalHost(url.hostname)
  if (isIP(host) || !host.includes('.') || /(?:^|\.)(?:localhost|local|internal|onion|home\.arpa)$/.test(host)) {
    throw new Error('Only public HTTP(S) feed hostnames are supported.')
  }
  if (host === canonicalHost(ownHost)) throw new Error('A feed cannot point to this service.')
  return url
}

function abortable(promise, signal) {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

async function discard(response) {
  try { await response.body?.cancel() } catch { /* Already closed or aborted. */ }
}

async function readLimited(response, signal) {
  if (Number(response.headers.get('content-length')) > MAX_FEED_BYTES) {
    await abortable(discard(response), signal)
    throw new Error('Feed exceeds the 3 MB size limit.')
  }
  if (!response.body) return new Uint8Array()
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  try {
    while (true) {
      const { value, done } = await abortable(reader.read(), signal)
      if (done) break
      size += value.byteLength
      if (size > MAX_FEED_BYTES) throw new Error('Feed exceeds the 3 MB size limit.')
      chunks.push(value)
    }
  } catch (error) {
    // Do not let a stalled stream's cleanup extend the request deadline.
    void reader.cancel().catch(() => {})
    throw error
  } finally { reader.releaseLock() }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length }
  return bytes
}

async function download(initialUrl, previous, { fetcher, resolveHost, ownHost, originLimiter }) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(new Error('Feed request timed out.')), FEED_TIMEOUT_MS)
  const signal = controller.signal
  let url = initialUrl, permanentUrl = ''
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const host = canonicalHost(url.hostname)
      await abortable(checkLimit(originLimiter, host), signal)
      let addresses
      try { addresses = await abortable(resolveHost(host), signal) }
      catch (error) {
        if (signal.aborted) throw signal.reason
        throw new Error('Feed host could not be reached.')
      }
      if (!addresses.length || addresses.some(address => !isPublicIPv4(address))) {
        throw new Error('Only public feed hosts are allowed.')
      }
      // Workers fetch enforces public destination IP restrictions at connection
      // time. DNS preflight adds validation but cannot pin the fetch address.
      // Never allow automatic redirects or forward the incoming user's headers.
      let response
      try {
        response = await abortable(fetcher(url.href, {
          method: 'GET', headers: feedHeaders(url, previous), redirect: 'manual',
          cache: 'no-store', signal
        }), signal)
      } catch (error) {
        if (signal.aborted) throw signal.reason
        throw new Error('Feed host could not be reached.')
      }
      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get('location')
        await abortable(discard(response), signal)
        if (!location) throw new Error('Feed redirect has no destination.')
        if (hop === MAX_REDIRECTS) throw new Error('Too many feed redirects.')
        const next = validateWorkerUrl(new URL(location, url).href, ownHost)
        if (response.status === 301 || response.status === 308) permanentUrl = next.href
        url = next
        continue
      }
      if (response.status === 304) {
        await abortable(discard(response), signal)
        return { status: 304, headers: response.headers, finalUrl: url.href, permanentUrl }
      }
      if (response.status !== 200) {
        await abortable(discard(response), signal)
        throw feedHttpError(response.status)
      }
      const body = await readLimited(response, signal)
      return { status: 200, headers: response.headers, body, finalUrl: url.href, permanentUrl }
    }
    throw new Error('Too many feed redirects.')
  } finally { clearTimeout(timeout) }
}

const publicHeaders = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff'
}

export function json(data, status = 200, extraHeaders = {}, head = false) {
  return new Response(head ? null : JSON.stringify(data), {
    status, headers: { ...publicHeaders, ...extraHeaders }
  })
}

function cacheMetadata(response) {
  if (!response) return undefined
  const headers = response.headers
  return {
    validatorUrl: headers.get('x-fp-validator-url'),
    etag: headers.get('x-fp-etag'),
    modified: headers.get('x-fp-modified'),
    cacheControl: headers.get('x-fp-cache-control') || '',
    checkedAt: Number(headers.get('x-fp-checked-at')),
    freshUntil: Number(headers.get('x-fp-fresh-until'))
  }
}

function internalHeaders({ response, previous, cacheControl, freshUntil, checkedAt }) {
  const headers = new Headers({
    'Content-Type': publicHeaders['Content-Type'],
    'Cache-Control': 'public, max-age=' + CACHE_RETENTION,
    'x-fp-validator-url': response.finalUrl,
    'x-fp-cache-control': cacheControl,
    'x-fp-checked-at': String(checkedAt),
    'x-fp-fresh-until': String(freshUntil)
  })
  const etag = response.headers.get('etag') ?? (response.status === 304 ? previous?.etag : null)
  const modified = response.headers.get('last-modified') ?? (response.status === 304 ? previous?.modified : null)
  if (etag) headers.set('x-fp-etag', etag)
  if (modified) headers.set('x-fp-modified', modified)
  return headers
}

// No request-bound promises, streams or Response objects are shared across invocations.
export function createWorkerFeedService({
  fetcher = (...args) => fetch(...args),
  resolveHost = host => dns.promises.resolve4(host),
  openCache = () => caches.open(CACHE_NAMESPACE)
} = {}) {
  return async function serveFeed(request, env, ctx) {
    const requestUrl = new URL(request.url)
    const now = Date.now()
    const force = requestUrl.searchParams.get('refresh') === '1'
    const url = validateWorkerUrl(requestUrl.searchParams.get('url') || '', requestUrl.hostname)

    // A synthetic hashed URL in a named cache prevents query-string collisions
    // and avoids putting feed URLs (which may contain tokens) in cache keys.
    const digest = createHash('sha256').update(url.href).digest('hex')
    const key = new Request(new URL('/__frontpage_cache/' + digest, requestUrl.origin))
    let cache, cached
    try {
      cache = await openCache()
      cached = await cache.match(key)
    } catch { /* The cache is best effort; fetch directly on a cache failure. */ }
    const previous = cacheMetadata(cached)
    if (cached && now < previous.freshUntil && (!force || now - previous.checkedAt < 10000)) {
      return new Response(cached.body, { headers: { ...publicHeaders, 'X-Frontpage-Cache': 'HIT' } })
    }

    let response
    try {
      response = await download(url, previous, {
        fetcher, resolveHost, ownHost: requestUrl.hostname, originLimiter: env.FEED_ORIGIN_LIMITER
      })
    } catch (error) {
      if (cached) await discard(cached)
      throw error
    }
    const unchanged = response.status === 304
    let data
    if (unchanged) {
      if (!cached || previous.validatorUrl !== response.finalUrl) {
        if (cached) await discard(cached)
        throw new Error('Feed returned HTTP 304 without cached content.')
      }
      data = { ...await cached.json(), fetchedAt: new Date().toISOString() }
    } else {
      if (cached) await discard(cached)
      const configured = Number(env.FEED_MAX_ENTRIES)
      const maxEntries = Number.isInteger(configured) && configured > 0 ? Math.min(150, configured) : DEFAULT_MAX_ENTRIES
      data = {
        ...parseFeed(decodeXml(response.body, response.headers.get('content-type') || ''), response.finalUrl, { maxEntries, stopAfterEntries: true }),
        feedUrl: response.permanentUrl || url.href, fetchedAt: new Date().toISOString()
      }
    }
    const { cacheControl, ttl, store } = feedCachePolicy(response.headers, unchanged ? previous.cacheControl : '')
    const body = JSON.stringify(data)
    if (cache) {
      if (store) {
        const freshUntil = Date.now() + ttl * 1000
        const cacheResponse = new Response(body, {
          headers: internalHeaders({ response, previous, cacheControl, freshUntil, checkedAt: now })
        })
        ctx.waitUntil(cache.put(key, cacheResponse).catch(() => {}))
      } else {
        // Remove an older public entry if the publisher now marks it private.
        await cache.delete(key).catch(() => {})
      }
    }
    return new Response(body, { headers: { ...publicHeaders, 'X-Frontpage-Cache': unchanged ? 'REVALIDATED' : 'MISS' } })
  }
}
