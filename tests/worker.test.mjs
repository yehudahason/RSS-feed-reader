// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { createWorker } from '../worker/index.mjs'
import { validateWorkerUrl } from '../worker/feed.mjs'

const rss = '<rss version="2.0"><channel><title>Fixture</title><link>https://example.com</link><item><guid>one</guid><title>Article</title></item></channel></rss>'
const base = 'https://frontpage.example.net'
const feed = 'https://example.com/feed'
const ok = (headers = {}, body = rss) => new Response(body, { headers: { 'content-type': 'application/rss+xml', ...headers } })
const rate = () => ({ limit: vi.fn(async () => ({ success: true })) })

function setup() {
  const storage = new Map(), pending = []
  const cache = {
    match: vi.fn(async key => {
      const entry = storage.get(key.url)
      return entry ? new Response(entry.body, { headers: entry.headers }) : undefined
    }),
    put: vi.fn(async (key, response) => storage.set(key.url, { body: await response.text(), headers: [...response.headers] })),
    delete: vi.fn(async key => storage.delete(key.url))
  }
  const fetcher = vi.fn(), resolveHost = vi.fn(async () => ['93.184.215.14'])
  const env = {
    FEED_CLIENT_LIMITER: rate(), FEED_ORIGIN_LIMITER: rate(),
    ASSETS: { fetch: vi.fn(async () => new Response('<!doctype html><title>Frontpage</title>')) }
  }
  const worker = createWorker({ fetcher, resolveHost, openCache: async () => cache })
  const ctx = { waitUntil: promise => pending.push(promise) }
  const request = async (path, init) => {
    const response = await worker.fetch(new Request(base + path, init), env, ctx)
    await Promise.all(pending.splice(0))
    return response
  }
  const feedRequest = (url = feed, refresh = false, init) => request('/api/feed?url=' + encodeURIComponent(url) + (refresh ? '&refresh=1' : ''), init)
  return { request, feedRequest, env, fetcher, resolveHost, cache, storage }
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('Cloudflare Worker routing and configuration', () => {
  it('uses the built Vite assets and invokes the Worker first only for reserved routes', () => {
    const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'))
    expect(config.main).toBe('worker/index.mjs')
    expect(config.assets).toMatchObject({ directory: './dist', binding: 'ASSETS', not_found_handling: 'single-page-application' })
    expect(config.assets.run_worker_first).toEqual(['/api', '/api/*', '/__frontpage_cache/*'])
    expect(config.compatibility_flags).toContain('nodejs_compat')
    expect(config.compatibility_flags).toContain('global_fetch_strictly_public')
    expect(config.ratelimits.map(limiter => limiter.name)).toEqual(['FEED_CLIENT_LIMITER', 'FEED_ORIGIN_LIMITER'])
  })

  it('forwards SPA paths to the static-assets binding and keeps API errors separate', async () => {
    const { request, env } = setup()
    for (const path of ['/', '/app', '/guest', '/assets/index.js']) {
      expect((await request(path)).status).toBe(200)
      expect(new URL(env.ASSETS.fetch.mock.calls.at(-1)[0].url).pathname).toBe(path)
    }
    for (const path of ['/api', '/api/unknown', '/api/feed/', '/__frontpage_cache/test']) {
      const response = await request(path)
      expect(response.status).toBe(404)
      expect(await response.json()).toEqual({ error: 'API endpoint not found.' })
    }
    expect(env.ASSETS.fetch).toHaveBeenCalledTimes(4)
  })

  it('rejects unsupported methods and preserves response headers', async () => {
    const { request, fetcher } = setup()
    const response = await request('/api/feed', { method: 'POST' })
    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe('GET')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect((await request('/api/feed', { method: 'HEAD' })).body).toBe(null)
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('Cloudflare feed API', () => {
  it('returns the same parsed feed schema and caches a public result', async () => {
    const { feedRequest, fetcher, resolveHost, storage } = setup()
    fetcher.mockResolvedValueOnce(ok({ 'cache-control': 'max-age=300' }))
    const result = await feedRequest()
    expect(result.status).toBe(200)
    expect(result.headers.get('x-frontpage-cache')).toBe('MISS')
    expect(result.headers.get('cache-control')).toBe('no-store')
    const data = await result.json()
    expect(data).toMatchObject({ title: 'Fixture', feedUrl: feed, items: [{ title: 'Article', id: expect.any(String) }] })
    expect(resolveHost).toHaveBeenCalledWith('example.com')
    expect(fetcher.mock.calls[0][1]).toMatchObject({ method: 'GET', redirect: 'manual', cache: 'no-store', headers: { Accept: expect.any(String) } })
    const cached = await feedRequest()
    expect(cached.headers.get('x-frontpage-cache')).toBe('HIT')
    expect(await cached.json()).toEqual(data)
    expect((await feedRequest(feed, true)).headers.get('x-frontpage-cache')).toBe('HIT')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect([...storage.keys()][0]).toMatch(/\/__frontpage_cache\/[a-f\d]{64}$/)
    expect(cached.headers.has('x-fp-validator-url')).toBe(false)
  })

  it('revalidates expired responses without marking 304 as an error', async () => {
    const { feedRequest, fetcher } = setup()
    const now = vi.spyOn(Date, 'now').mockReturnValue(100000)
    fetcher.mockResolvedValueOnce(ok({ 'cache-control': 'max-age=30', etag: '"one"', 'last-modified': 'Tue, 01 Dec 2026 00:00:00 GMT' }))
    const first = await (await feedRequest()).json()
    now.mockReturnValue(130001)
    fetcher.mockResolvedValueOnce(new Response(null, { status: 304 }))
    const response = await feedRequest()
    expect(response.status).toBe(200)
    expect(response.headers.get('x-frontpage-cache')).toBe('REVALIDATED')
    expect((await response.json()).items).toEqual(first.items)
    expect(fetcher.mock.calls[1][1].headers).toMatchObject({ 'If-None-Match': '"one"', 'If-Modified-Since': 'Tue, 01 Dec 2026 00:00:00 GMT' })
    expect((await feedRequest()).headers.get('x-frontpage-cache')).toBe('HIT')
  })

  it.each(['no-store', 'private, max-age=600'])('does not store a %s response', async directive => {
    const { feedRequest, fetcher, cache, storage } = setup()
    fetcher.mockImplementation(async () => ok({ 'cache-control': directive, etag: '"secret"' }))
    expect((await feedRequest()).status).toBe(200)
    expect((await feedRequest()).status).toBe(200)
    expect(cache.put).not.toHaveBeenCalled()
    expect(storage.size).toBe(0)
    expect(fetcher.mock.calls[1][1].headers['If-None-Match']).toBeUndefined()
  })

  it('revalidates no-cache even when the request is not forced, and removes old entries marked private', async () => {
    const { feedRequest, fetcher, storage } = setup()
    fetcher.mockResolvedValueOnce(ok({ 'cache-control': 'no-cache', etag: '"one"' }))
    await feedRequest()
    expect(storage.size).toBe(1)
    fetcher.mockResolvedValueOnce(ok({ 'cache-control': 'private' }))
    expect((await feedRequest()).status).toBe(200)
    expect(fetcher.mock.calls[1][1].headers['If-None-Match']).toBe('"one"')
    expect(storage.size).toBe(0)
  })

  it('does not share responses with Set-Cookie or Vary: *', async () => {
    const { feedRequest, fetcher, cache } = setup()
    fetcher.mockResolvedValueOnce(ok({ 'set-cookie': 'test=one' }))
    fetcher.mockResolvedValueOnce(ok({ vary: '*' }))
    expect((await feedRequest()).status).toBe(200)
    expect((await feedRequest()).status).toBe(200)
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('limits clients using the Cloudflare address and not spoofed forwarding headers', async () => {
    const { feedRequest, env, fetcher } = setup()
    env.FEED_CLIENT_LIMITER.limit.mockResolvedValueOnce({ success: false })
    const response = await feedRequest(feed, false, { headers: { 'CF-Connecting-IP': '192.0.2.5', 'X-Forwarded-For': '203.0.113.9' } })
    expect(response.status).toBe(429)
    expect(response.headers.get('retry-after')).toBe('60')
    expect(env.FEED_CLIENT_LIMITER.limit).toHaveBeenCalledWith({ key: '192.0.2.5' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('enforces upstream rate limiting before fetching and fails closed if a binding is absent', async () => {
    const { feedRequest, env, fetcher } = setup()
    env.FEED_ORIGIN_LIMITER.limit.mockResolvedValueOnce({ success: false })
    expect((await feedRequest()).status).toBe(429)
    expect(env.FEED_ORIGIN_LIMITER.limit).toHaveBeenCalledWith({ key: 'example.com' })
    expect(fetcher).not.toHaveBeenCalled()
    delete env.FEED_CLIENT_LIMITER
    expect((await feedRequest()).status).toBe(503)
  })

  it('rejects private addresses, public IP literals, credentials, own host, and non-HTTP URLs', async () => {
    const { feedRequest, fetcher, resolveHost } = setup()
    for (const url of ['http://127.0.0.1', 'http://8.8.8.8/feed', 'http://localhost', 'https://host.local/feed', 'https://host.internal/feed', 'https://user@example.com', 'https://example.com:1234', 'ftp://example.com', base + '/api/feed', 'http://[::1]/feed']) {
      expect((await feedRequest(url)).status).toBe(422)
    }
    expect(fetcher).not.toHaveBeenCalled()
    expect(resolveHost).not.toHaveBeenCalled()
    expect(validateWorkerUrl('https://example.com/feed#anchor', 'frontpage.example.net').href).toBe(feed)
  })

  it('checks DNS results and each redirect target before fetching', async () => {
    const { feedRequest, fetcher, resolveHost } = setup()
    resolveHost.mockResolvedValueOnce(['93.184.215.14', '10.0.0.1'])
    expect((await feedRequest()).status).toBe(422)
    expect(fetcher).not.toHaveBeenCalled()
    fetcher.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/feed' } }))
    expect((await feedRequest()).status).toBe(422)
    expect(fetcher).toHaveBeenCalledTimes(1)
    fetcher.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://private.example.com/feed' } }))
    resolveHost.mockResolvedValueOnce(['93.184.215.14']).mockResolvedValueOnce(['192.168.1.1'])
    expect((await feedRequest()).status).toBe(422)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('preserves permanent redirects, validators, and does not forward user cookies or credentials', async () => {
    const { feedRequest, fetcher, env } = setup()
    const permanent = 'https://moved.example.com/rss'
    const final = 'https://cdn.example.com/rss'
    const redirects = () => {
      fetcher.mockResolvedValueOnce(new Response(null, { status: 301, headers: { location: permanent } }))
      fetcher.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: final } }))
    }
    redirects()
    fetcher.mockResolvedValueOnce(ok({ 'cache-control': 'no-cache', etag: '"content"' }))
    const response = await feedRequest(feed, false, { headers: { Cookie: 'private=one', Authorization: 'Bearer secret' } })
    expect((await response.json()).feedUrl).toBe(permanent)
    expect(fetcher.mock.calls[0][1].headers.Cookie).toBeUndefined()
    expect(fetcher.mock.calls[0][1].headers.Authorization).toBeUndefined()
    expect(env.FEED_ORIGIN_LIMITER.limit.mock.calls.map(([value]) => value.key)).toEqual(['example.com', 'moved.example.com', 'cdn.example.com'])
    redirects()
    fetcher.mockResolvedValueOnce(new Response(null, { status: 304 }))
    expect((await feedRequest()).status).toBe(200)
    expect(fetcher.mock.calls[3][1].headers['If-None-Match']).toBeUndefined()
    expect(fetcher.mock.calls[4][1].headers['If-None-Match']).toBeUndefined()
    expect(fetcher.mock.calls[5][1].headers['If-None-Match']).toBe('"content"')
  })

  it('bounds redirects and rejects unavailable, malformed and unexpected 304 responses', async () => {
    const { feedRequest, fetcher } = setup()
    fetcher.mockImplementation(async () => new Response(null, { status: 302, headers: { location: '/loop' } }))
    const loop = await feedRequest()
    expect(loop.status).toBe(422)
    expect((await loop.json()).error).toContain('Too many feed redirects')
    expect(fetcher).toHaveBeenCalledTimes(6)
    fetcher.mockResolvedValueOnce(new Response(null, { status: 404 }))
    expect((await (await feedRequest()).json()).error).toContain('404')
    fetcher.mockResolvedValueOnce(ok({}, '<html>No feed</html>'))
    expect((await feedRequest()).status).toBe(422)
    fetcher.mockResolvedValueOnce(new Response(null, { status: 304 }))
    expect((await (await feedRequest()).json()).error).toContain('304 without cached')
  })

  it('rejects oversized declared and streamed feed responses', async () => {
    const { feedRequest, fetcher } = setup()
    fetcher.mockResolvedValueOnce(ok({ 'content-length': String(4 * 1024 * 1024) }))
    expect((await (await feedRequest()).json()).error).toContain('3 MB')
    fetcher.mockResolvedValueOnce(ok({}, 'x'.repeat(3 * 1024 * 1024 + 1)))
    expect((await (await feedRequest()).json()).error).toContain('3 MB')
  })

  it('enforces the same deadline for stalled DNS, fetch and response body reads', async () => {
    vi.useFakeTimers()
    const { feedRequest, fetcher, resolveHost } = setup()
    resolveHost.mockImplementationOnce(() => new Promise(() => {}))
    const dns = feedRequest()
    await vi.advanceTimersByTimeAsync(10000)
    expect((await (await dns).json()).error).toContain('timed out')
    expect(fetcher).not.toHaveBeenCalled()
    fetcher.mockImplementationOnce(() => new Promise(() => {}))
    const network = feedRequest()
    await vi.advanceTimersByTimeAsync(10000)
    expect((await (await network).json()).error).toContain('timed out')
    fetcher.mockResolvedValueOnce(new Response(new ReadableStream({ start() {} })))
    const body = feedRequest()
    await vi.advanceTimersByTimeAsync(10000)
    expect((await (await body).json()).error).toContain('timed out')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('still works if edge caching is unavailable and bounds entry count by configuration', async () => {
    const { feedRequest, fetcher, cache, env } = setup()
    cache.match.mockRejectedValueOnce(Error('Cache unavailable'))
    cache.put.mockRejectedValueOnce(Error('Cache unavailable'))
    env.FEED_MAX_ENTRIES = '2'
    const xml = '<rss><channel><title>Feed</title>' + Array.from({ length: 10 }, (_, i) => '<item><title>Item ' + i + '</title><guid>' + i + '</guid></item>').join('') + '</channel></rss>'
    fetcher.mockResolvedValueOnce(ok({}, xml))
    const response = await feedRequest()
    expect(response.status).toBe(200)
    expect((await response.json()).items).toHaveLength(2)
  })
})
