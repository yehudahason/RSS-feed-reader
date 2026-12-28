import express from 'express'
import { getFeed, isFeedServiceBusy } from './feed.mjs'

// A standalone Express app also works as Connect middleware in Vite.
export function createFeedApi({ fetchFeed = getFeed, isBusy = isFeedServiceBusy } = {}) {
  const app = express()
  const rate = new Map()
  app.disable('x-powered-by')
  app.disable('etag')
  app.enable('strict routing')
  app.enable('case sensitive routing')

  app.all('/api/feed', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
    if (req.method !== 'GET') {
      return res.set('Allow', 'GET').status(405).json({ error: 'Method not allowed.' })
    }

    // Do not trust spoofable forwarded IP headers.
    const ip = req.socket.remoteAddress || 'unknown'
    const now = Date.now()
    const entry = rate.get(ip) || { count: 0, reset: now + 60000 }
    if (now >= entry.reset) {
      entry.count = 0
      entry.reset = now + 60000
    }
    entry.count++
    rate.set(ip, entry)
    if (rate.size > 1000) rate.delete(rate.keys().next().value)
    if (entry.count > 90) {
      return res.set('Retry-After', String(Math.max(1, Math.ceil((entry.reset - now) / 1000)))).status(429).json({ error: 'Too many requests. Please try again in a minute.' })
    }
    if (isBusy()) {
      return res.set('Retry-After', '5').status(503).json({ error: 'Feed service is busy. Please try again shortly.' })
    }

    // Preserve first-value semantics for repeated query parameters.
    const first = value => Array.isArray(value) ? value[0] : value
    const url = first(req.query.url)
    const refresh = first(req.query.refresh) === '1'
    try {
      const data = await fetchFeed(typeof url === 'string' ? url : '', refresh)
      return res.json(data)
    } catch (error) {
      return res.status(422).json({ error: error.message || 'Feed unavailable.' })
    }
  })

  app.use('/api', (_req, res) => res
    .set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
    .status(404)
    .json({ error: 'API endpoint not found.' }))

  return app
}
