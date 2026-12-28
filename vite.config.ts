import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
// @ts-expect-error Node-only Express app, shared with the production server
import { createFeedApi } from './server/api.mjs'
export default defineConfig({
  plugins: [react(), tailwindcss(), {
    name: 'frontpage-feed-api',
    configureServer(server) { server.middlewares.use(createFeedApi()) },
    configurePreviewServer(server) { server.middlewares.use(createFeedApi()) },
  }],
})
