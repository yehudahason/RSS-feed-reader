import { createApp } from './app.mjs'

const port = Number(process.env.PORT || 4173)
createApp().listen(port, '0.0.0.0', () => console.log(`Frontpage running on port ${port}`))
