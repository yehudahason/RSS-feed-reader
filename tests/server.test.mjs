// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Duplex } from 'node:stream'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFeedApi } from '../server/api.mjs'
import { createApp } from '../server/app.mjs'

// Exercise real Express request/response and static middleware without opening
// a network listener, so the HTTP tests also run in restricted CI sandboxes.
function request(app, url, { method = 'GET', headers = {}, ip = '127.0.0.1', next } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = []
    const socket = new Duplex({
      read() {},
      write(chunk, _encoding, callback) {
        chunks.push(Buffer.from(chunk))
        callback()
      }
    })
    Object.defineProperty(socket, 'remoteAddress', { value: ip })
    const req = new IncomingMessage(socket)
    Object.assign(req, { url, method, headers, httpVersion: '1.1', httpVersionMajor: 1, httpVersionMinor: 1, complete: true })
    req.push(null)
    const res = new ServerResponse(req)
    res.assignSocket(socket)
    res.on('finish', () => {
      const raw = Buffer.concat(chunks).toString()
      const body = raw.slice(raw.indexOf('\r\n\r\n') + 4)
      resolve({ status: res.statusCode, headers: res.getHeaders(), body })
      socket.destroy()
    })
    socket.on('error', reject)
    res.on('error', reject)
    app(req, res, next ? () => next(req, res) : undefined)
  })
}

describe('Express feed API', () => {
  it('returns a feed as JSON with no-store headers and forwards refresh correctly', async () => {
    const feed = { title: 'Feed', items: [] }
    const fetchFeed = vi.fn().mockResolvedValue(feed)
    const app = createFeedApi({ fetchFeed })
    const response = await request(app, '/api/feed?url=https%3A%2F%2Fexample.com%2Ffeed&refresh=1&url=ignored')
    expect(response.status).toBe(200)
    expect(JSON.parse(response.body)).toEqual(feed)
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.headers['content-type']).toContain('application/json')
    expect(response.headers['x-content-type-options']).toBe('nosniff')
    expect(response.headers['x-powered-by']).toBeUndefined()
    expect(fetchFeed).toHaveBeenCalledWith('https://example.com/feed', true)
  })

  it('rejects disallowed methods and unsafe URLs without fetching external content', async () => {
    const app = createFeedApi()
    const post = await request(app, '/api/feed', { method: 'POST' })
    expect(post.status).toBe(405)
    expect(post.headers.allow).toBe('GET')
    expect((await request(app, '/api/feed', { method: 'HEAD' })).status).toBe(405)
    const blocked = await request(app, '/api/feed?url=http%3A%2F%2F127.0.0.1')
    expect(blocked.status).toBe(422)
    expect(JSON.parse(blocked.body).error).toMatch(/public/)
  })

  it('returns feed failures and busy responses in the existing JSON format', async () => {
    const failed = await request(createFeedApi({ fetchFeed: async () => { throw Error('Feed returned HTTP 404') } }), '/api/feed')
    expect(failed.status).toBe(422)
    expect(JSON.parse(failed.body)).toEqual({ error: 'Feed returned HTTP 404' })
    const fetchFeed = vi.fn()
    const busy = await request(createFeedApi({ fetchFeed, isBusy: () => true }), '/api/feed')
    expect(busy.status).toBe(503)
    expect(busy.headers['retry-after']).toBe('5')
    expect(JSON.parse(busy.body).error).toContain('busy')
    expect(fetchFeed).not.toHaveBeenCalled()
  })

  it('limits each socket address and ignores spoofed forwarding headers', async () => {
    const app = createFeedApi({ fetchFeed: async () => ({ items: [] }) })
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
    try {
      for (let i = 0; i < 90; i++) {
        expect((await request(app, '/api/feed', { headers: { 'x-forwarded-for': '192.0.2.' + (i + 1) } })).status).toBe(200)
      }
      const limited = await request(app, '/api/feed')
      expect(limited.status).toBe(429)
      expect(limited.headers['retry-after']).toBe('60')
      expect((await request(app, '/api/feed', { ip: '127.0.0.2' })).status).toBe(200)
      now.mockReturnValue(61000)
      expect((await request(app, '/api/feed')).status).toBe(200)
    } finally {
      now.mockRestore()
    }
  })

  it('falls through on unrelated Vite routes and matches only the intended API path', async () => {
    const app = createFeedApi()
    const next = (_req, res) => { res.statusCode = 204; res.end() }
    for (const url of ['/app', '/src/main.tsx', '/API/feed']) {
      expect((await request(app, url, { next })).status).toBe(204)
    }
    for (const url of ['/api/feed/', '/api/unknown']) {
      const response = await request(app, url, { next })
      expect(response.status).toBe(404)
      expect(JSON.parse(response.body).error).toBe('API endpoint not found.')
    }
  })
})

describe('Express production server', () => {
  let root
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'frontpage-server-'))
    mkdirSync(join(root, 'assets'))
    writeFileSync(join(root, 'index.html'), '<!doctype html><title>Frontpage test</title>')
    writeFileSync(join(root, 'assets', 'app.js'), 'console.log("app")')
    writeFileSync(join(root, '.env'), 'SECRET_TEST_VALUE')
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('serves the SPA and its deep links without caching the HTML', async () => {
    const app = createApp({ root })
    for (const url of ['/', '/app', '/guest']) {
      const response = await request(app, url)
      expect(response.status).toBe(200)
      expect(response.body).toContain('Frontpage test')
      expect(response.headers['content-type']).toContain('text/html')
      expect(response.headers['cache-control']).toBe('no-cache')
      expect(response.headers['x-content-type-options']).toBe('nosniff')
      expect(response.headers['x-powered-by']).toBeUndefined()
    }
  })

  it('serves static assets with immutable caching and proper MIME types', async () => {
    const app = createApp({ root })
    const response = await request(app, '/assets/app.js')
    expect(response.status).toBe(200)
    expect(response.body).toBe('console.log("app")')
    expect(response.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(response.headers['content-type']).toMatch(/javascript/)
    expect((await request(app, '/assets/app.js', { method: 'HEAD' })).body).toBe('')
    expect((await request(app, '/assets/missing.js')).status).toBe(404)
  })

  it('keeps API routes separate from the SPA and does not expose hidden files', async () => {
    const app = createApp({ root, api: createFeedApi({ fetchFeed: async () => ({ title: 'Feed' }) }) })
    expect(JSON.parse((await request(app, '/api/feed')).body)).toEqual({ title: 'Feed' })
    expect((await request(app, '/api/unknown')).status).toBe(404)
    expect((await request(app, '/app', { method: 'POST' })).status).toBe(405)
    expect((await request(app, '/.env')).body).not.toContain('SECRET_TEST_VALUE')
  })

  it('reports an unbuilt application', async () => {
    const response = await request(createApp({ root: join(root, 'not-built') }), '/app')
    expect(response.status).toBe(503)
    expect(response.body).toContain('npm run build')
  })
})
