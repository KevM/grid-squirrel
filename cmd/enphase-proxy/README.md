# Enphase Grid Squirrel Proxy (`enphase-grid-squirrel-proxy`)

A standalone, open-source, self-hosted Cloudflare Worker proxy written in TypeScript that lets a **single solar system owner** connect their own [Enphase Developer Portal API v4](https://developer-v4.enphase.com/) application to a Grid Squirrel instance — **without sharing Enphase credentials with any third-party server**.

## Architecture & Security Guarantees

- **Strict Single-Tenant Isolation:** Your `ENPHASE_API_KEY`, `ENPHASE_CLIENT_ID`, `ENPHASE_CLIENT_SECRET`, and `ENPHASE_REDIRECT_URI` live exclusively in your own Cloudflare Worker Secrets. Nothing is hardcoded, there is zero telemetry/analytics, and outbound `fetch` calls are strictly allowlisted to `https://api.enphaseenergy.com`.
- **Inbound Auth Lockdown:** All data and diagnostics endpoints (`/v1/telemetry`, `/v1/diagnostics`) and OAuth initiation (`POST /oauth/login`) require `PROXY_AUTH_TOKEN` verified with a constant-time SHA-256 comparison. OAuth `state` is also bound to an `HttpOnly; SameSite=Lax` browser cookie (`enphase_oauth_nonce`) to prevent OAuth Login CSRF and unauthorized account replacement.
- **Strict CORS (Deny by Default):** Cross-origin browser requests are denied (`403`) unless you explicitly list origins in `ALLOWED_ORIGINS`. Server-to-server requests from Grid Squirrel do not send an `Origin` header and work out of the box.
- **Automatic OAuth 2.0 Token Rotation:** OAuth tokens and your `system_id` live in your private Cloudflare KV namespace (`ENPHASE_KV`). Whenever `access_token` is within 5 minutes of expiry, the Worker refreshes it using in-isolate deduplication and a KV lease lock, persisting Enphase's rotating `refresh_token` atomically in a single KV write.
- **Free "Watt" Tier Quota Protection (1,000 hits/month, 10 hits/minute):**
  - Enforces a KV-backed minimum cache TTL (`CACHE_TTL_SECONDS`, default `1800` / 30 minutes).
  - Tracks outbound calls to `api.enphaseenergy.com` in KV by UTC month (`YYYY-MM`) and refuses upstream calls once hits reach `MONTHLY_HIT_CAP` (default `900`, leaving a 100-hit safety buffer), serving stale cached telemetry with a warning instead.
  - Gates `?force=true` refreshes with a per-hour rate limit (`FORCE_REFRESH_LIMIT_PER_HOUR`, default `4`).
  - Gracefully handles systems without consumption CTs (`consumptionWatts: null`) and caches the no-CT result for 24 hours so it does not burn quota on repeated 404/422 responses.

---

## Step-by-Step Setup

### 1. Create a Free "Watt" Tier App on the Enphase Developer Portal

1. Sign in to [developer-v4.enphase.com](https://developer-v4.enphase.com/) with your Enphase Enlighten account.
2. Subscribe to the free **Watt** plan (1,000 API calls/month, 10 calls/minute).
3. Create a new Application:
   - **Name:** e.g. `My Grid Squirrel Proxy`
   - **Redirect URI:** `https://enphase-grid-squirrel-proxy.<your-subdomain>.workers.dev/oauth/callback`
     *(You can update this in the Enphase portal after your first `wrangler deploy` if you don't know your exact `workers.dev` URL yet.)*
4. Copy the following values from your app dashboard (you will store them as Cloudflare Secrets in Step 2):
   - **API Key** (`ENPHASE_API_KEY`)
   - **Client ID** (`ENPHASE_CLIENT_ID`)
   - **Client Secret** (`ENPHASE_CLIENT_SECRET`)

---

### 2. Deploy the Cloudflare Worker & Set Secrets

#### Option A: Deploy with `wrangler` CLI (Recommended)

```bash
cd cmd/enphase-proxy
npm install

# 1. Authenticate with Cloudflare
npx wrangler login

# 2. Create your private KV namespace
npx wrangler kv namespace create ENPHASE_KV
```

Copy the returned `id` into [`wrangler.toml`](./wrangler.toml) under `[[kv_namespaces]]`:

```toml
[[kv_namespaces]]
binding = "ENPHASE_KV"
id = "<YOUR_KV_NAMESPACE_ID>"
```

Generate a strong random bearer token for Grid Squirrel to authenticate against your proxy:

```bash
openssl rand -hex 32
```

Set all 5 required secrets (never commit these to `wrangler.toml`):

```bash
npx wrangler secret put ENPHASE_API_KEY
npx wrangler secret put ENPHASE_CLIENT_ID
npx wrangler secret put ENPHASE_CLIENT_SECRET
npx wrangler secret put ENPHASE_REDIRECT_URI   # https://<your-worker>.workers.dev/oauth/callback
npx wrangler secret put PROXY_AUTH_TOKEN       # paste the random hex token from above
```

Deploy the Worker:

```bash
npm run deploy
```

#### Option B: One-Click "Deploy to Cloudflare Workers"

[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/gridsquirrel/grid-squirrel/tree/main/cmd/enphase-proxy)

After deploying via the button, open the Worker in the Cloudflare Dashboard:
1. Under **Settings → Bindings**, create and bind a KV namespace named `ENPHASE_KV`.
2. Under **Settings → Variables and Secrets**, add the 5 encrypted secrets (`ENPHASE_API_KEY`, `ENPHASE_CLIENT_ID`, `ENPHASE_CLIENT_SECRET`, `ENPHASE_REDIRECT_URI`, `PROXY_AUTH_TOKEN`).

---

### 3. Complete the One-Time `/oauth/login` Flow

1. Make sure the **Redirect URI** in your Enphase Developer Portal app **exactly** matches your `ENPHASE_REDIRECT_URI` secret (e.g. `https://enphase-grid-squirrel-proxy.<your-subdomain>.workers.dev/oauth/callback`).
2. Open your Worker's login URL in a browser:
   ```text
   https://enphase-grid-squirrel-proxy.<your-subdomain>.workers.dev/oauth/login
   ```
3. Enter your `PROXY_AUTH_TOKEN` on the owner verification form and click **Continue to Enphase** (this sets a short-lived `HttpOnly` session cookie and redirects you to Enphase).
4. Sign in to Enphase Enlighten and approve access for your own solar system.
5. Enphase redirects back to `/oauth/callback`, which:
   - Verifies the `enphase_oauth_nonce` session cookie and consumes the one-time CSRF `state` token from KV.
   - Exchanges the authorization code for OAuth tokens using HTTP Basic Auth.
   - Fetches your primary `system_id` (unless you pinned `ENPHASE_SYSTEM_ID` in `wrangler.toml`) and commits tokens + system info together once discovery succeeds.
   - Displays a confirmation page.
6. Verify your proxy is ready (unauthenticated):
   ```bash
   curl https://enphase-grid-squirrel-proxy.<your-subdomain>.workers.dev/health
   # {"status":"ok","version":"1.0.0","authorized":true,"systemIdConfigured":true}
   ```

---

### 4. Connect the Proxy to Grid Squirrel

Test `/v1/telemetry` from your terminal first:

```bash
curl -i \
  -H "Authorization: Bearer <YOUR_PROXY_AUTH_TOKEN>" \
  https://enphase-grid-squirrel-proxy.<your-subdomain>.workers.dev/v1/telemetry
```

Configure Grid Squirrel with:
- **Enphase Proxy Base URL:** `https://enphase-grid-squirrel-proxy.<your-subdomain>.workers.dev`
- **Proxy Auth Token:** `<YOUR_PROXY_AUTH_TOKEN>`

> **Important License Notice:**
> You deploy and operate this proxy solely on your own Cloudflare account using your own Enphase Developer Portal API v4 application credentials. By doing so, you are responsible for complying with the [Enphase API License Agreement v4](https://enphase.com/api-license-agreement-v4) (including its non-sharing and rate-limit terms). Never share your Enphase API key, client secret, or OAuth tokens with third parties.

---

## API Reference

### `GET /`
Guided, secret-free HTML setup checklist showing whether required Cloudflare secrets are set, a one-click **Connect Enphase Account** button, and the Proxy URL to paste into Grid Squirrel.

### `GET /health`
Unauthenticated status check. Never exposes tokens, secrets, or your `system_id`. Includes the `X-Proxy-Version` response header.

```json
{
  "status": "ok",
  "version": "1.0.0",
  "authorized": true,
  "systemIdConfigured": true
}
```

### `GET /v1/diagnostics`
Requires `Authorization: Bearer <PROXY_AUTH_TOKEN>`. Returns a secret-free health snapshot for Grid Squirrel's connection settings and support troubleshooting:
- `version` and `configCheck` (booleans for required secrets + CORS mode)
- `oauth` (`authorized`, `tokenExpiresAt`, `needsRefresh`, `lastRefreshedAt`, `lastRefreshError`)
- `system` (`systemIdConfigured`, `systemName`, `availableSystemsCount`, `hasConsumptionCt`)
- `quota` (`monthBucket`, `hitsUsedMonth`, `monthlyHitCap`, `forceRefreshesUsedThisHour`, `activeCooldownUntil`)
- `cache` (`hasCachedTelemetry`, `cacheAgeSeconds`, `cacheTtlSeconds`)
- `lastUpstream` (persisted last Enphase call: timestamp, path, status, rate-limit headers, error summary)

### `GET /oauth/login` & `POST /oauth/login`
`GET /oauth/login` renders an owner-verification form (no KV writes). Submitting `PROXY_AUTH_TOKEN` via `POST /oauth/login` (form body or `Authorization: Bearer`) stores a 10-minute session-bound CSRF `state` in KV, sets an `HttpOnly; SameSite=Lax` nonce cookie, and redirects (`303`) to Enphase's OAuth 2.0 authorization URL.

### `GET /oauth/callback`
Validates the session cookie and one-time `state`, exchanges `code` for tokens via HTTP Basic Auth (`client_id:client_secret`), verifies system discovery before committing to KV, and renders a confirmation page.

### `GET /v1/telemetry`
Requires `Authorization: Bearer <PROXY_AUTH_TOKEN>`.

Query parameters:
- `force=true` (optional): Bypasses the KV cache TTL, subject to `FORCE_REFRESH_LIMIT_PER_HOUR` (default `4`/hour; returns `429 Too Many Requests` with `Retry-After` if exceeded).

Response headers:
- `X-Cache`: `HIT` | `MISS` | `STALE`
- `X-Upstream-Hits-Month`: Total upstream Enphase calls recorded for the current UTC `YYYY-MM`
- `X-Upstream-Hit-Cap`: Configured `MONTHLY_HIT_CAP`

Response body:

```json
{
  "timestamp": "2026-12-28T15:30:00.000Z",
  "cached": false,
  "cacheAgeSeconds": 0,
  "productionWatts": 4250,
  "consumptionWatts": 1820,
  "energyTodayWh": 18450,
  "lifetimeWh": 12450320
}
```

When `MONTHLY_HIT_CAP` is reached and cached data exists, the Worker refuses upstream calls and returns `200 OK` with `X-Cache: STALE`, `"cached": true`, `"stale": true`, and a `"warning"` message.

---

## Configuration Variables (`wrangler.toml`)

| Variable | Default | Description |
| --- | --- | --- |
| `CACHE_TTL_SECONDS` | `1800` | Minimum KV cache TTL in seconds (30 minutes). |
| `MONTHLY_HIT_CAP` | `900` | Hard UTC-monthly cap on calls to `api.enphaseenergy.com`. Set to `0` to disable the local cap and rely on reactive `429` cooldown backoff. |
| `RATE_LIMIT_COOLDOWN_SECONDS` | `3600` | Fallback cooldown in seconds after an upstream HTTP `429` when Enphase omits `Retry-After`. |
| `FORCE_REFRESH_LIMIT_PER_HOUR` | `4` | Max `?force=true` refreshes allowed per UTC hour. |
| `ALLOWED_ORIGINS` | `""` | Optional comma-separated list of allowed browser CORS origins. Empty denies all cross-origin browser requests. |
| `ENPHASE_SYSTEM_ID` | *(unset)* | Optional explicit Enphase `system_id` override if your account has multiple systems. |

---

## Observing Real Enphase Rate-Limit Headers (Cloudflare Workers Logs)

`wrangler.toml` enables `[observability.logs]` (`enabled = true`, `invocation_logs = false`) so our sanitized structured JSON logs are captured without persisting raw OAuth callback query strings (`?code=...&state=...`). The Worker emits secret-free structured JSON logs for:
- `enphase_upstream_response`: redacted endpoint path (`/api/v4/systems/{system_id}/...`, never `?key=...`), HTTP status, local `hitsUsedMonth`, and explicitly allowlisted rate-limit headers (`Retry-After`, `RateLimit-*`, `X-RateLimit-*`, `X-Rate-Limit-*`)
- `oauth_code_exchange`, `oauth_callback`, and `oauth_token_refresh` (including lock contention and failures)
- `inbound_auth_rejected` and `cors_rejected`

> **Note on Cloudflare KV & Single-Tenant Concurrency:** This Worker is designed to run on Cloudflare’s free tier with a single KV namespace (`ENPHASE_KV`) and no Durable Objects. Concurrent refreshes and cold-cache telemetry fetches are coalesced within an isolate, and KV writes are batched to at most one write per key per telemetry refresh to respect KV’s 1 write/second per-key limit. Cross-region KV eventual consistency is acceptable for a single-tenant 30-minute poller.

To watch live responses or inspect Enphase's actual `429` headers:

```bash
cd cmd/enphase-proxy
npx wrangler tail
```

Or open **Workers & Pages → enphase-grid-squirrel-proxy → Logs** in the Cloudflare Dashboard. If you want to test whether Enphase enforces a strict 1,000/month cutoff, set `MONTHLY_HIT_CAP = "0"` in `wrangler.toml`; the Worker will continue serving through `CACHE_TTL_SECONDS` and automatically enter a KV-backed cooldown (`X-Cache: STALE`) whenever Enphase returns `429`.

---

## Local Development & Testing

```bash
cd cmd/enphase-proxy
npm install
npm run typecheck
npm test

# Run locally with Wrangler (copy .dev.vars.example to .dev.vars first)
cp .dev.vars.example .dev.vars
npm run dev
```
