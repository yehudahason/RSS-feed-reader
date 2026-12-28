import express from 'express'
import { existsSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { createFeedApi } from './api.mjs'

export function createApp({ root = resolve('dist'), api = createFeedApi() } = {}) {
  const app = express()
  const dist = resolve(root)
  const index = resolve(dist, 'index.html')
  const assets = resolve(dist, 'assets') + sep

  app.disable('x-powered-by')
  app.use((_req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff')
    next()
  })

  app.use(api)
  app.use('/api', (_req, res) => res
    .set('Cache-Control', 'no-store')
    .status(404)
    .json({ error: 'API endpoint not found.' }))

  app.use(express.static(dist, {
    index: false,
    setHeaders(res, file) {
      res.setHeader('Cache-Control', file.startsWith(assets)
        ? 'public, max-age=31536000, immutable'
        : 'no-cache')
    }
  }))

  // A missing compiled asset should not receive the SPA HTML (wrong MIME type).
  app.use('/assets', (_req, res) => res.set('Cache-Control', 'no-store').sendStatus(404))

  // Support client-side routes such as /app and /guest on direct navigation.
  app.get('/{*path}', (_req, res) => {
    if (!existsSync(index)) return res.status(503).send('Run npm run build first.')
    return res.set('Cache-Control', 'no-cache').sendFile(index)
  })

  app.use((_req, res) => res.set('Allow', 'GET, HEAD').sendStatus(405))

  return app
}
