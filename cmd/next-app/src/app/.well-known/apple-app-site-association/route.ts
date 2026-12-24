// Keep beta compatible with older Debug builds that shared the Release ID.
// Only beta should authorize the new development app for passkeys.
const releaseApp = '6HQGHHRK87.fm.rodeo.pwusage';
const debugApp = '6HQGHHRK87.fm.rodeo.pwusage.debug';

export function GET(request: Request): Response {
  // Next can use its internal listening address in request.url.
  const host = request.headers.get('host')?.replace(/:\d+$/, '').toLowerCase() ?? new URL(request.url).hostname;
  const apps = host === 'beta.gridsquirrel.app' ? [releaseApp, debugApp] : [releaseApp];
  return Response.json({ webcredentials: { apps } }, { headers: { 'Cache-Control': 'public, max-age=3600' } });
}
