import { escapeHtml } from "./security.js";
import { PROXY_VERSION, type StoredSystemInfo } from "./types.js";

function htmlResponse(
  html: string,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "X-Proxy-Version": PROXY_VERSION,
      ...extraHeaders,
    },
  });
}

const SHARED_STYLES = `
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: #0f172a;
    color: #f8fafc;
    margin: 0;
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 24px;
  }
  main {
    max-width: 560px;
    width: 100%;
    background: #1e293b;
    border: 1px solid #334155;
    border-radius: 14px;
    padding: 28px;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
  }
  h1 { margin: 0 0 10px; font-size: 22px; }
  h2 { margin: 18px 0 8px; font-size: 15px; color: #e2e8f0; }
  p { margin: 0 0 12px; color: #cbd5e1; line-height: 1.55; font-size: 14px; }
  code {
    background: #0f172a;
    padding: 2px 6px;
    border-radius: 6px;
    font-size: 13px;
    color: #e2e8f0;
    word-break: break-all;
  }
  .badge {
    display: inline-block;
    padding: 4px 10px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    margin-bottom: 14px;
  }
  .step {
    border: 1px solid #334155;
    border-radius: 10px;
    padding: 14px 16px;
    margin-bottom: 12px;
    background: #0f172a66;
  }
  .step-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 6px;
    font-weight: 600;
    font-size: 14px;
  }
  .pill-ok { color: #4ade80; font-size: 12px; }
  .pill-warn { color: #fbbf24; font-size: 12px; }
  .btn {
    display: inline-block;
    margin-top: 6px;
    padding: 9px 14px;
    border: none;
    border-radius: 8px;
    background: #2563eb;
    color: #ffffff;
    text-decoration: none;
    font-weight: 600;
    font-size: 14px;
    cursor: pointer;
  }
  .btn:hover { background: #1d4ed8; }
  input[type="password"] {
    width: 100%;
    box-sizing: border-box;
    margin: 6px 0 12px;
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid #475569;
    background: #0f172a;
    color: #f8fafc;
    font-size: 14px;
  }
  label { display: block; font-size: 13px; font-weight: 600; color: #e2e8f0; }
  .err {
    padding: 10px 12px;
    border-radius: 8px;
    background: #dc262622;
    border: 1px solid #dc262666;
    color: #fca5a5;
    font-size: 13px;
    margin-bottom: 12px;
  }
  ul { margin: 6px 0 8px; padding-left: 18px; color: #cbd5e1; font-size: 13px; line-height: 1.6; }
  .footer { margin-top: 16px; font-size: 12px; color: #94a3b8; }
`;

export interface SetupHomePageOptions {
  originUrl: string;
  secretsConfigured: boolean;
  authorized: boolean;
  systemIdConfigured: boolean;
}

/**
 * Secret-free, PII-free guided setup & status page served at `GET /`.
 * Never exposes system names, system IDs, or which specific secrets are missing.
 */
export function renderSetupHomePage(opts: SetupHomePageOptions): Response {
  const connected = opts.authorized && opts.systemIdConfigured;
  const fullyReady = opts.secretsConfigured && connected;

  const accent = fullyReady ? "#16a34a" : "#f59e0b";
  const badgeText = fullyReady ? "Ready for Grid Squirrel" : "Setup In Progress";

  const step1Body = opts.secretsConfigured
    ? "<p>All required Cloudflare Worker secrets are configured.</p>"
    : "<p>One or more required Cloudflare Worker secrets are missing. Set all 5 secrets via <code>wrangler secret put</code> or Cloudflare Dashboard, or inspect <code>/v1/diagnostics</code> with your bearer token.</p>";

  const step2Body = connected
    ? `<p>Your Enphase account is connected and ready.</p>
       <a class="btn" href="/oauth/login">Reconnect Enphase Account</a>`
    : opts.secretsConfigured
      ? `<p>Verify your <code>PROXY_AUTH_TOKEN</code> and sign in once with your Enphase Enlighten account to store OAuth tokens privately in Cloudflare KV.</p>
         <a class="btn" href="/oauth/login">Connect Enphase Account</a>`
      : "<p>Finish Step 1 first so Enphase OAuth credentials are configured.</p>";

  const step3Body = `<p>Use these connection details in Grid Squirrel (or test directly against <code>/v1/telemetry</code>):</p>
    <ul>
      <li><strong>Proxy URL:</strong> <code>${escapeHtml(opts.originUrl)}</code></li>
      <li><strong>Proxy Auth Token:</strong> the <code>PROXY_AUTH_TOKEN</code> secret you created</li>
    </ul>`;

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Enphase Grid Squirrel Proxy</title>
  <style>${SHARED_STYLES}</style>
</head>
<body>
  <main>
    <div class="badge" style="background:${accent}22;color:${accent};border:1px solid ${accent}66;">
      ${escapeHtml(badgeText)}
    </div>
    <h1>Enphase Grid Squirrel Proxy</h1>
    <p>This personal Cloudflare Worker connects your Enphase solar system to Grid Squirrel without sharing your Enphase credentials.</p>

    <div class="step">
      <div class="step-header">
        <span>1. Cloudflare Secrets</span>
        <span class="${opts.secretsConfigured ? "pill-ok" : "pill-warn"}">${opts.secretsConfigured ? "Complete" : "Action needed"}</span>
      </div>
      ${step1Body}
    </div>

    <div class="step">
      <div class="step-header">
        <span>2. Enphase Account</span>
        <span class="${connected ? "pill-ok" : "pill-warn"}">${connected ? "Connected" : "Not connected"}</span>
      </div>
      ${step2Body}
    </div>

    <div class="step">
      <div class="step-header">
        <span>3. Link in Grid Squirrel</span>
        <span class="${fullyReady ? "pill-ok" : "pill-warn"}">${fullyReady ? "Ready" : "Waiting on steps 1–2"}</span>
      </div>
      ${step3Body}
    </div>

    <div class="footer">
      Proxy v${escapeHtml(PROXY_VERSION)} · Status endpoint: <code>/health</code>
    </div>
  </main>
</body>
</html>`;

  return htmlResponse(html, 200);
}

export interface OAuthLoginPageOptions {
  alreadyAuthorized: boolean;
  errorMessage?: string;
}

/**
 * Renders the owner-authentication form for `GET /oauth/login` so only the owner
 * who holds `PROXY_AUTH_TOKEN` can initiate Enphase OAuth or write state keys to KV.
 */
export function renderOAuthLoginPage(opts: OAuthLoginPageOptions, status = 200): Response {
  const title = opts.alreadyAuthorized
    ? "Reconnect Enphase Account"
    : "Connect Enphase Account";
  const errorBanner = opts.errorMessage
    ? `<div class="err">${escapeHtml(opts.errorMessage)}</div>`
    : "";

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — Enphase Grid Squirrel Proxy</title>
  <style>${SHARED_STYLES}</style>
</head>
<body>
  <main>
    <div class="badge" style="background:#2563eb22;color:#60a5fa;border:1px solid #2563eb66;">
      Owner Verification
    </div>
    <h1>${escapeHtml(title)}</h1>
    <p>Enter your <code>PROXY_AUTH_TOKEN</code> to start Enphase OAuth authorization. This prevents anyone else who discovers your Worker URL from replacing your Enphase connection.</p>
    ${errorBanner}
    <form method="POST" action="/oauth/login">
      <label for="token">Proxy Auth Token</label>
      <input id="token" name="token" type="password" autocomplete="off" required />
      <button class="btn" type="submit">Continue to Enphase</button>
    </form>
  </main>
</body>
</html>`;

  return htmlResponse(html, status);
}

export interface OAuthResultPageOptions {
  title: string;
  message: string;
  success: boolean;
  systemInfo?: StoredSystemInfo;
  extraHeaders?: Record<string, string>;
}

export function renderOAuthResultPage(opts: OAuthResultPageOptions): Response {
  const accent = opts.success ? "#16a34a" : "#dc2626";
  const badge = opts.success ? "Connected" : "Authorization Failed";

  let systemDetailsHtml = "";
  if (opts.success && opts.systemInfo) {
    const connectedLabel = opts.systemInfo.name
      ? `Connected to <strong>${escapeHtml(opts.systemInfo.name)}</strong> (System ID <code>${escapeHtml(opts.systemInfo.systemId)}</code>).`
      : `Connected to Enphase System ID <code>${escapeHtml(opts.systemInfo.systemId)}</code>.`;
    systemDetailsHtml += `<p>${connectedLabel}</p>`;

    const allSystems = opts.systemInfo.availableSystems ?? [];
    if (allSystems.length > 1) {
      const items = allSystems
        .map((s) => {
          const isSelected = s.systemId === opts.systemInfo?.systemId;
          const label = s.name ? `${escapeHtml(s.name)} — ` : "";
          const tag = isSelected ? " <strong>(selected)</strong>" : "";
          return `<li>${label}<code>${escapeHtml(s.systemId)}</code>${s.status ? ` · ${escapeHtml(s.status)}` : ""}${tag}</li>`;
        })
        .join("");
      systemDetailsHtml += `<h2>Multiple Enphase Systems Found</h2>
        <p>The primary system was selected automatically. To use a different one, set <code>ENPHASE_SYSTEM_ID</code> in <code>wrangler.toml</code> and redeploy:</p>
        <ul>${items}</ul>`;
    }
  }

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(opts.title)} — Enphase Grid Squirrel Proxy</title>
  <style>${SHARED_STYLES}</style>
</head>
<body>
  <main>
    <div class="badge" style="background:${accent}22;color:${accent};border:1px solid ${accent}66;">
      ${escapeHtml(badge)}
    </div>
    <h1>${escapeHtml(opts.title)}</h1>
    <p>${escapeHtml(opts.message)}</p>
    ${systemDetailsHtml}
    ${
      opts.success
        ? '<p>Your Enphase OAuth tokens are stored privately in your Cloudflare KV namespace. You can close this tab or return to the <a href="/" style="color:#60a5fa;">setup checklist</a>.</p>'
        : '<p>Check your Worker secrets and Enphase Developer Portal redirect URI, then try <a href="/oauth/login" style="color:#60a5fa;">/oauth/login</a> again.</p>'
    }
  </main>
</body>
</html>`;

  return htmlResponse(html, opts.success ? 200 : 400, opts.extraHeaders);
}
