import { isIP } from 'node:net'

export const MAX_FEED_BYTES = 3 * 1024 * 1024
export const FEED_TIMEOUT_MS = 10000
export const MAX_REDIRECTS = 5
export const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export function isPublicIPv4(ip) {
  if (isIP(ip) !== 4) return false
  const [a,b,c] = ip.split('.').map(Number)
  return !(a===0 || a===10 || a===127 || a>=224 || (a===169&&b===254) || (a===172&&b>=16&&b<=31) || (a===192&&b===168) || (a===100&&b>=64&&b<=127) || (a===192&&(b===0||b===88||b===2)) || (a===198&&(b===18||b===19||b===51)) || (a===203&&b===0&&c===113))
}

export function validateUrl(raw) {
  let url
  try { url = new URL(raw) } catch { throw new Error('Enter a valid HTTPS or HTTP feed URL.') }
  if (!['https:','http:'].includes(url.protocol) || url.username || url.password || url.port || !url.hostname.includes('.') || (isIP(url.hostname) && !isPublicIPv4(url.hostname))) throw new Error('Only public HTTP(S) feed URLs are supported.')
  url.hash = ''
  return url
}

export function feedHeaders(target, previous) {
  const headers = {
    'User-Agent': 'Frontpage RSS reader/1.0',
    Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*'
  }
  if (previous?.validatorUrl === target.href) {
    if (previous.etag) headers['If-None-Match'] = previous.etag
    if (previous.modified) headers['If-Modified-Since'] = previous.modified
  }
  return headers
}

export function feedCachePolicy(headers, previousCacheControl = '') {
  const get = name => typeof headers.get === 'function' ? headers.get(name) ?? undefined : headers[name]
  const cacheControl = String(get('cache-control') ?? previousCacheControl)
  const directives = cacheControl.split(',').map(s => s.trim().toLowerCase())
  const maxAge = Number((directives.find(s=>/^s-maxage\s*=\s*"?\d+"?$/.test(s))||directives.find(s=>/^max-age\s*=\s*"?\d+"?$/.test(s)))?.match(/\d+/)?.[0]??300)
  const age = Number(get('age')) || 0
  const ttl = directives.some(s => /^no-cache(?:\s*=|$)/.test(s)) ? 0 : Math.max(0, Math.min(maxAge - Math.max(0, age), 3600))
  const store = !directives.some(s => s === 'no-store' || /^private(?:\s*=|$)/.test(s))
    && get('vary') !== '*' && get('set-cookie') === undefined
  return { cacheControl, ttl, store }
}

export function feedHttpError(status) {
  return new Error('Feed returned HTTP ' + status + (status === 404 || status === 410 ? ' — it may have moved.' : '.'))
}
