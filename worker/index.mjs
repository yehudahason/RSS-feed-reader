import { ApiError, checkLimit, createWorkerFeedService, json } from './feed.mjs'

export function createWorker(dependencies) {
  const serveFeed = createWorkerFeedService(dependencies)
  return {
    async fetch(request, env, ctx) {
      const { pathname } = new URL(request.url)
      if (pathname === '/api/feed') {
        if (request.method !== 'GET') {
          return json({ error: 'Method not allowed.' }, 405, { Allow: 'GET' }, request.method === 'HEAD')
        }
        try {
          // Cloudflare sets this header on incoming production requests; do not
          // use client-supplied X-Forwarded-For to select a rate-limit bucket.
          await checkLimit(env.FEED_CLIENT_LIMITER, request.headers.get('CF-Connecting-IP') || 'anonymous')
          return await serveFeed(request, env, ctx)
        } catch (error) {
          const status = error instanceof ApiError ? error.status : 422
          return json({ error: error.message || 'Feed unavailable.' }, status,
            error instanceof ApiError && error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : {})
        }
      }
      if (pathname === '/api' || pathname.startsWith('/api/') || pathname.startsWith('/__frontpage_cache/')) {
        return json({ error: 'API endpoint not found.' }, 404)
      }
      // Wrangler serves matching assets without invoking the Worker. This is
      // the fallback for other requests, including React's SPA routes.
      if (env.ASSETS) return env.ASSETS.fetch(request)
      return new Response('Not found', { status: 404 })
    }
  }
}

export default createWorker()
