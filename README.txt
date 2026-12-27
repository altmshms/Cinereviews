CINEREVIEWS — CLOUDFLARE WORKERS MIGRATION

This package migrates the uploaded Netlify frontend + TMDB functions to Cloudflare Workers
with Static Assets. It keeps the existing index.html UI and replaces these frontend routes:
  /.netlify/functions/catalog -> /api/catalog
  /.netlify/functions/tmdb    -> /api/tmdb

The Worker implements:
- GET /api/health
- GET /api/catalog?type=movie&year=2026
- GET /api/catalog?type=series&year=2026
- GET /api/tmdb?type=movie&title=...&year=...&region=IN
- GET /api/tmdb?type=series&title=...&year=...&region=IN
- Secure TMDB key read from env.TMDB_API_KEY (not exposed in browser code).

DEPLOY (from this folder, on a computer with Node.js):
1. Install dependencies:
     npm install
2. Add your TMDB key as a Cloudflare secret:
     npx wrangler secret put TMDB_API_KEY
   Paste your TMDB API key when prompted. Do not put the key in index.html or commit it.
3. Deploy:
     npx wrangler deploy

The worker name is set to "long-mode-2512" to target the workers.dev name shown in your
Cloudflare screenshot. If Cloudflare says the name is already in use by a different Worker,
change "name" in wrangler.jsonc to the Worker service name you want.

TEST:
- Open https://long-mode-2512.eusmeny.workers.dev/api/health
  It should return JSON with "ok": true and "tmdbConfigured": true.
- Open https://long-mode-2512.eusmeny.workers.dev/api/catalog?type=movie&year=2026
  It should return JSON with a "results" array.
- Then open the root URL to test CineReviews.

IMPORTANT SCOPE:
- This ZIP is based on the exact uploaded CineReviews_Detail_UI_Fix(3).zip.
- The uploaded ZIP contains the frontend and two Netlify functions (catalog.js and tmdb.js).
  It does not contain a trailer-reactions function or shared HYPE/CHILL/Views backend.
  Those shared counters are not migrated in this package. They need a separate Cloudflare
  storage implementation (e.g. Durable Objects or D1) after the catalog is working.
- Any TMDB outage or invalid key will still be reported by the API; this migration removes
  the Netlify dependency, not TMDB's own availability limits.
Cloudflare first build trigger
Cloudflare build trigger
Trigger build via main
Trigger build via main
