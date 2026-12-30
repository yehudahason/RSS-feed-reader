# Frontpage — Feed reader

![Frontpage RSS reader dashboard](./frontpage.png)

Your personalized front page for tech content. Frontpage brings RSS and Atom subscriptions into a calm, customizable reading dashboard.

Challenge: [Frontend Mentor RSS feed reader challenge](https://www.frontendmentor.io/challenges/rss-feed-reader).

**Live site:** [Frontpage Feed Reader](https://frontpage-feed-reader.yehudaxt.workers.dev)

## Stack

| Layer        | Technology                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------ |
| UI           | React 19, TypeScript, Vite                                                                             |
| Styling      | Tailwind CSS 4, brand CSS tokens, Lucide                                                               |
| Persistence  | Browser localStorage                                                                                   |
| Feed service | Express 5 / Node.js locally, Cloudflare Workers in the cloud; shared saxes XML and parse5 HTML parsers |
| Tests        | Vitest, React Testing Library, jsdom, axe-core                                                         |

## Running locally

Requires Node.js 22.13 or later in the Node.js 22 release line, or Node.js 24 or later (Node.js 24 recommended).

```bash
npm ci
npm run dev
```

Open the URL Vite prints (normally http://localhost:5173). The Express RSS API runs in the same Vite process, so there is no separate backend to configure. The landing page is at `/`; the dashboard is at `/app` (direct `/guest` also opens the dashboard).

```bash
npm run check    # TypeScript, production build, and automated tests
npm run build
npm start        # production server: http://localhost:4173
```

The production Express server serves the built application and `/api/feed` on one origin. Set `PORT` to override 4173. Internet access and DNS are needed for live RSS fetching. No API keys or credentials are required.

## Cloudflare Workers + static assets

The [live application](https://frontpage-feed-reader.yehudaxt.workers.dev) is deployed to Cloudflare as a single Worker with Vite's `dist/` directory attached as static assets. The Worker implements the existing `/api/feed` contract, so the React frontend does not need a separate API URL, CORS configuration, database or external Node.js server. Static assets and SPA navigation are handled by Cloudflare; the feed API runs in the Worker.

```bash
npm ci
npm run cf:check   # build and validate the Wrangler deployment without publishing
npm run cf:dev     # local Worker + static assets (normally http://127.0.0.1:8787)
```

To publish, sign in to your Cloudflare account and deploy:

```bash
npx --yes wrangler@4 login
npm run cf:deploy
```

Wrangler prints the deployed URL. The Cloudflare commands download Wrangler 4 on first use and require npm registry access. The ordinary `npm run dev` and `npm start` commands continue using Express. For Git-connected Workers builds, select this repository, use the repository root, set the build command to `npm run build`, and the deploy command to `npx --yes wrangler@4 deploy`.

`wrangler.jsonc` configures the Worker entry point, SPA fallback, API routing, and two rate-limit bindings. If either numeric rate-limit namespace ID is already used elsewhere in your Cloudflare account, change it to an unused ID. No secrets or paid storage bindings are needed. `public/_headers` supplies static security headers and long-lived caching for hashed Vite assets.

The design targets the [Workers Free plan](https://developers.cloudflare.com/workers/platform/limits/): static asset requests are free, and Worker invocations are subject to the free request and CPU limits (currently 100,000 requests/day and 10 ms CPU per invocation). Large or complex feeds can exceed that CPU budget; verify representative feeds with the deployed Worker before relying on the free tier. The Worker defaults to processing at most 100 complete entries per upstream response; `FEED_MAX_ENTRIES` in Wrangler can be adjusted from 1 to 150. Express retains its existing 200-entry response cap. See [static asset routing](https://developers.cloudflare.com/workers/static-assets/routing/) for details.

## Alternative deployment: Docker

```bash
docker build -t frontpage .
docker run --rm -p 4173:4173 frontpage
```

For a public deployment, run the container behind an HTTPS reverse proxy or deploy the Node application to a host that permits outbound HTTP/HTTPS. A static-only host cannot serve the RSS endpoint. Place additional shared rate limiting at the edge for a high-traffic deployment.

## Product features

- 19 curated source subscriptions across five categories; real feeds fetched in the background
- Add validated RSS/Atom URLs, edit feed titles and categories, remove subscriptions with confirmation
- Browse by feed/category, reverse-chronological list, unread filter and pagination
- Mark read/unread, undo bulk read actions, bookmark articles and browse saved items
- In-app reader with sanitized full content where provided, original article links, previous/next navigation
- Search titles, descriptions and sources, with highlighting and filters by date/category/source
- OPML preview, duplicate detection and category-preserving export
- Manual and configurable automatic refresh, feed health, cached content, error states and retry
- Keyboard shortcuts, command palette, responsive mobile navigation
- Light, dark, system and high-contrast themes; adjustable reader typography and reduced motion

## Design decisions

The dashboard follows the provided Frontpage concept rather than copying a third-party feed reader. It uses the supplied color, typography, spacing, radius and layout tokens. A narrow header, 260px desktop category sidebar, compact metadata, unread dots and category tags keep the article titles prominent. Action buttons remain visible rather than relying on hover. Mobile navigation moves into a drawer and bottom navigation with larger touch targets.

### Content discovery and onboarding

The user gets a populated dashboard immediately instead of facing an empty subscription list. Discover contains category collections and individual sources; custom RSS URLs and OPML import serve experienced users. The supplied 19 subscriptions are pre-loaded. When remote content has not yet been retrieved, clearly marked **illustrative samples** fill the screen; these are not published articles and are replaced per feed after a successful fetch.

### Daily digest

A dedicated digest groups unread articles by category, prioritizing the newest four per category while showing the full count. The user can select the last 24 hours, three days or week and open any category for the complete feed. No algorithmic popularity or inferred importance is used. The new-items banner measures articles first discovered since the preceding dashboard visit (falling back to publication dates for older cached entries). Opening the dashboard records the current visit; dismissing the banner only acknowledges items in the current page session.

### Layout customization

Standard list, compact list and card grid are available directly in the toolbar and saved globally. The compact view hides excerpts and tags for rapid scanning, while cards show available article images without requiring every feed to provide one.

### Accessibility-first reading

The interface includes focus-visible indicators, skip links, semantic headings/landmarks, labeled fields, native dialogs, status text in addition to color, mobile tap targets, and reading preferences for font family, size, line height and width. A high-contrast theme and reduced-motion option support different reading needs.

## Technical decisions

The frontend-only path in the challenge specification was explicitly chosen: there is no account system, cloud database, or cross-device synchronization. All reading state and cached articles live in the current browser. Local storage is bounded by the browser quota; the app retains article metadata if the full-text cache exceeds capacity and reports storage failure if data cannot be persisted. Tabs on the same origin synchronize through storage events without echoing external writes. Mutations are applied to the latest persisted snapshot under a shared Web Lock on supported browsers (HTTPS or localhost); browsers without Web Locks use a best-effort read-before-write fallback rather than guaranteed concurrent-write serialization. The existing storage key and saved data are preserved. Storage access failures keep changes in memory when possible and display a warning.

The feed service runs server-side to avoid CORS. Express handles the local/Node HTTP API (`server/api.mjs`) and production static files and SPA routing (`server/app.mjs`). Outbound Node feed fetching (`server/feed.mjs`) intentionally keeps Node's HTTP/HTTPS clients for DNS address pinning and redirect validation. Both environments share `server/parser.mjs` and `server/feed-policy.mjs`. The lightweight streaming XML parser and HTML parser support RSS 2.0, RSS 1.0/RDF and Atom, normalize dates/entities/encoding, attempt recovery of complete entries in malformed XML, deduplicate items by stable IDs, and preserve cached articles on failures. jsdom is only used in the test environment.

The Node service applies a ten-second request deadline, bounded response/entry sizes, public IPv4 DNS validation and address pinning, redirect validation, a per-client limit, conditional ETag/Last-Modified requests, in-memory cache, in-flight request deduplication and retry backoff. The application does not trust forwarded IP headers by default; behind a reverse proxy, configure shared rate limiting at the edge.

The Cloudflare adapter (`worker/index.mjs`, `worker/feed.mjs`) uses native Web Fetch with manual redirect validation and public IPv4 DNS preflight. Unlike Node, Workers cannot pin a DNS address for Fetch; the deployment relies on Cloudflare's connection-time public-destination restrictions as well. It uses a ten-second deadline and bounded streaming downloads, visitor and upstream-host rate-limit bindings, and the Cache API with conditional revalidation. Public cache entries can retain validators for 24 hours, but expired content is not served as fresh. Private/no-store responses and other non-cacheable responses are not retained. Cloudflare's cache and rate-limit counters are location-local; rate limiting is approximate rather than a globally exact quota. Browser retry/backoff and the upstream rate-limit binding replace Node's process-local retry and request-coalescing state. The local Worker emulator is intended for localhost development, not as a public proxy. Feed content is untrusted in both environments: the reader renders only allowlisted HTML elements and safe links.

## Testing

Run `npm run check` to execute the full automated suite. Tests cover feed parsing (RSS/Atom/RDF, malformed XML, encodings, entities and missing fields), Express and Worker API responses, rate limiting and spoofed forwarding headers, DNS address pinning in Node, private DNS results and redirects, concurrent Node requests, timeout and response-size limits, conditional revalidation and Cache-Control, static asset/SPA routing, state merging and persistence, search/filtering, sanitization, provided OPML edge cases, dashboard navigation, layout toggles, pagination, bookmarking, read/undo, reader navigation, feed/category management, preferences, and automated accessibility structure. Regression tests cover stale-tab and serialized concurrent mutations, storage event synchronization without write echo, automatic refresh, keyboard selection stability, dashboard visit timestamps, article discovery times, and system theme changes. CI also runs `npm run cf:check` for Wrangler deployment validation.

### Manual browser verification checklist

After starting the app on a network-enabled machine:

- Test landing/dashboard, all layout modes, and reader at 320, 375, 768, 1024 and 1440px viewport widths.
- Verify there is no horizontal page overflow at 200% browser zoom.
- Navigate with Tab, Shift+Tab, Enter, Escape and the shortcut reference; confirm modal focus restoration and mobile drawer controls.
- Run axe or Lighthouse in Chrome (including rendered color contrast), light/dark/high-contrast modes, and a screen reader.
- Refresh the 19 sources, test a valid custom feed, a dead feed, a timeout, and import the supplied OPML.
- Check network/service failures preserve existing articles; validate persistence by reloading.

### Verification results

Last verified: December 28, 2026.

| Check                                                 | Result                                    |
| ----------------------------------------------------- | ----------------------------------------- |
| TypeScript and Vite production build                  | Passed                                    |
| Automated suite                                       | 93/93 tests passed across eight files     |
| Local Express RSS service                             | Passed                                    |
| Deployed Cloudflare Worker and static assets          | Passed                                    |
| Live curated subscriptions                            | 16 healthy, three stale, zero unavailable |
| Add, edit and remove a real Atom subscription         | Passed                                    |
| Private-network feed rejection and unknown API routes | Passed                                    |
| Layouts, search, reader, bookmarks and read/unread    | Passed                                    |
| Bookmark persistence on a fresh page load             | Passed                                    |
| Digest, discovery and all four themes                 | Passed                                    |
| Direct SPA routes and responsive layout               | Passed                                    |

Local browser testing also verified bulk read/undo, reader focus restoration, pagination, category management, OPML export and reimport, and mobile navigation. The local dashboard was tested at 320, 375, 768, 1024 and 1440px; the deployed site was checked at approximately 575 and 1280px. All 19 curated feeds were available on Cloudflare, including the updated Figma and Netlify endpoints. The three stale feeds had older content, not API failures.

### Known limitations

The automated suite uses feed fixtures and jsdom, exercises Express with in-memory HTTP requests, and simulates Cloudflare bindings. Live browser testing confirms the deployed Worker serves feeds, but Cloudflare CPU consumption, production caching headers and rate-limit thresholds have not been measured. Full manual screen-reader testing, comprehensive rendered contrast auditing, 200% browser zoom and live Lighthouse scores remain to be verified. Browser storage is device-local and high-volume subscriptions may require IndexedDB for full offline article caching; there is no PWA service worker. Some external feeds may change URLs, require authentication, or omit full text. The current egress policy only supports public IPv4 destinations; the Worker additionally rejects IP-literal feed URLs.

## Author

Coded by [Yehuda Hason](https://github.com/yehudahason).
