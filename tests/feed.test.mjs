// @vitest-environment node
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import https from 'node:https'
import { resolve4 } from 'node:dns/promises'
import { getFeed, isFeedServiceBusy } from '../server/feed.mjs'

vi.mock('node:dns/promises', () => ({ resolve4: vi.fn() }))
const xml = '<rss version="2.0"><channel><title>Fixture</title><link>https://example.com</link><item><guid>one</guid><title>Article</title></item></channel></rss>'
const rss = { status: 200, headers: { 'content-type': 'application/rss+xml' }, body: xml }
let responses, transport

// Simulate Node's outbound HTTP stream, including errors, hangs and redirects.
beforeEach(() => {
  vi.mocked(resolve4).mockReset().mockResolvedValue(['93.184.215.14'])
  responses = []
  transport = vi.spyOn(https, 'get').mockImplementation((_url, _options, callback) => {
    const req = new EventEmitter()
    let destroyed = false
    req.destroy = error => {
      destroyed = true
      req.emit('error', error)
      req.emit('close')
    }
    const fixture = responses.shift()
    if (!fixture) return req // no response: exercise the request deadline
    queueMicrotask(() => {
      if (destroyed) return
      const res = new EventEmitter()
      res.statusCode = fixture.status
      res.headers = fixture.headers || {}
      res.resume = () => {}
      callback(res)
      if (fixture.body) res.emit('data', Buffer.from(fixture.body))
      if (!destroyed) res.emit('end')
      req.emit('close')
    })
    return req
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('outbound feed service', () => {
  it('pins the validated IPv4 address and parses the feed response', async () => {
    responses.push(rss)
    const result = await getFeed('https://pin.example.com/feed')
    expect(result.title).toBe('Fixture')
    expect(result.items).toHaveLength(1)
    expect(resolve4).toHaveBeenCalledWith('pin.example.com')
    const options = transport.mock.calls[0][1]
    const single = vi.fn(), all = vi.fn()
    options.lookup('pin.example.com', { all: false }, single)
    options.lookup('pin.example.com', { all: true }, all)
    expect(single).toHaveBeenCalledWith(null, '93.184.215.14', 4)
    expect(all).toHaveBeenCalledWith(null, [{ address: '93.184.215.14', family: 4 }])
  })

  it('deduplicates simultaneous requests and caches a fresh result', async () => {
    responses.push(rss)
    const url = 'https://cache.example.com/feed'
    const [one, two] = await Promise.all([getFeed(url), getFeed(url)])
    expect(one).toEqual(two)
    expect(await getFeed(url)).toEqual(one)
    expect(await getFeed(url, true)).toEqual(one)
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it('revalidates expired entries with ETag and Last-Modified and handles 304', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(100000)
    responses.push({ ...rss, headers: { ...rss.headers, 'cache-control': 'max-age=60', etag: '"one"', 'last-modified': 'Tue, 01 Dec 2026 00:00:00 GMT' } })
    const url = 'https://etag.example.com/feed'
    const first = await getFeed(url)
    now.mockReturnValue(160001)
    responses.push({ status: 304 })
    const refreshed = await getFeed(url)
    expect(transport.mock.calls[1][1].headers).toMatchObject({ 'If-None-Match': '"one"', 'If-Modified-Since': 'Tue, 01 Dec 2026 00:00:00 GMT' })
    expect(refreshed.items).toEqual(first.items)
    expect(await getFeed(url)).toEqual(refreshed)
    expect(transport).toHaveBeenCalledTimes(2)
  })

  it.each(['no-cache', 'max-age=0', 'max-age="0"'])('revalidates responses with Cache-Control: %s', async directive => {
    const url = 'https://revalidate.example.com/' + encodeURIComponent(directive)
    responses.push({ ...rss, headers: { ...rss.headers, 'cache-control': directive, etag: '"one"' } }, { status: 304 })
    await getFeed(url)
    await getFeed(url)
    expect(transport).toHaveBeenCalledTimes(2)
    expect(transport.mock.calls[1][1].headers['If-None-Match']).toBe('"one"')
  })

  it.each(['no-store', 'private, max-age=600'])('does not cache a %s response or reuse its validators', async directive => {
    const fixture = { ...rss, headers: { ...rss.headers, 'cache-control': directive, etag: '"private"' } }
    responses.push(fixture, fixture)
    const url = 'https://no-store.example.com/' + encodeURIComponent(directive)
    await getFeed(url)
    await getFeed(url)
    expect(transport).toHaveBeenCalledTimes(2)
    expect(transport.mock.calls[1][1].headers['If-None-Match']).toBeUndefined()
  })

  it('honors upstream Age and shared-cache s-maxage', async () => {
    const url = 'https://age.example.com/feed'
    responses.push({ ...rss, headers: { ...rss.headers, 'cache-control': 'public, max-age=600, s-maxage=30', age: '30' } }, rss)
    await getFeed(url)
    await getFeed(url)
    expect(transport).toHaveBeenCalledTimes(2)
  })

  it('follows permanent and temporary redirects while retaining correct URL and headers', async () => {
    const original = 'https://redirect.example.com/feed'
    const permanent = 'https://moved.example.com/rss'
    const final = 'https://cdn.example.com/rss'
    const redirect = [{ status: 301, headers: { location: permanent } }, { status: 302, headers: { location: final } }]
    responses.push(...redirect, { ...rss, headers: { ...rss.headers, 'cache-control': 'no-cache', etag: '"content"' } })
    const result = await getFeed(original)
    expect(result.feedUrl).toBe(permanent)
    expect(transport.mock.calls[2][1].headers['User-Agent']).toContain('Frontpage')
    responses.push(...redirect, { status: 304 })
    expect((await getFeed(original)).items).toEqual(result.items)
    expect(transport.mock.calls[3][1].headers['If-None-Match']).toBeUndefined()
    expect(transport.mock.calls[4][1].headers['If-None-Match']).toBeUndefined()
    expect(transport.mock.calls[5][1].headers['If-None-Match']).toBe('"content"')
  })

  it('rejects private DNS responses and redirects into private networks', async () => {
    vi.mocked(resolve4).mockResolvedValueOnce(['93.184.215.14', '10.0.0.1'])
    await expect(getFeed('https://mixed.example.com/feed')).rejects.toThrow(/public/)
    expect(transport).not.toHaveBeenCalled()
    responses.push({ status: 302, headers: { location: 'https://127.0.0.1/feed' } })
    await expect(getFeed('https://private-redirect.example.com/feed')).rejects.toThrow(/public/)
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it('bounds redirect chains and rejects 304 without cached content', async () => {
    responses.push(...Array.from({ length: 6 }, (_, i) => ({ status: 302, headers: { location: '/loop/' + i } })))
    await expect(getFeed('https://loop.example.com/feed')).rejects.toThrow(/Too many feed redirects/)
    expect(transport).toHaveBeenCalledTimes(6)
    responses.push({ status: 304 })
    await expect(getFeed('https://uncached.example.com/feed')).rejects.toThrow(/304 without cached/)
  })

  it('backs off after an unavailable feed and allows retry after the backoff', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(200000)
    const url = 'https://retry.example.com/feed'
    responses.push({ status: 404 })
    await expect(getFeed(url)).rejects.toThrow(/404/)
    await expect(getFeed(url)).rejects.toThrow(/404/)
    expect(transport).toHaveBeenCalledTimes(1)
    now.mockReturnValue(230001)
    responses.push(rss)
    expect((await getFeed(url)).title).toBe('Fixture')
    expect(transport).toHaveBeenCalledTimes(2)
  })

  it('rejects responses larger than 3 MB', async () => {
    responses.push({ ...rss, body: 'x'.repeat(3 * 1024 * 1024 + 1) })
    await expect(getFeed('https://large.example.com/feed')).rejects.toThrow(/3 MB size limit/)
  })

  it('enforces the timeout on both stalled DNS and stalled HTTP responses', async () => {
    vi.useFakeTimers()
    vi.mocked(resolve4).mockImplementationOnce(() => new Promise(() => {}))
    const dns = expect(getFeed('https://slow-dns.example.com/feed')).rejects.toThrow(/timed out/)
    await vi.advanceTimersByTimeAsync(10000)
    await dns
    expect(transport).not.toHaveBeenCalled()
    const http = expect(getFeed('https://slow-http.example.com/feed')).rejects.toThrow(/timed out/)
    await vi.advanceTimersByTimeAsync(10000)
    await http
    expect(isFeedServiceBusy()).toBe(false)
  })

  it('reports when the concurrent fetch limit is reached and recovers', async () => {
    vi.useFakeTimers()
    const jobs = Array.from({ length: 24 }, (_, i) => getFeed('https://concurrent.example.com/feed-' + i).catch(error => error.message))
    expect(isFeedServiceBusy()).toBe(true)
    await vi.advanceTimersByTimeAsync(10000)
    expect(await Promise.all(jobs)).toEqual(Array(24).fill('Feed request timed out.'))
    expect(isFeedServiceBusy()).toBe(false)
  })
})
