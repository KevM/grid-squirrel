// Apple fetches this file to let the iOS app use passkeys for this site. The app id is the team id
// plus the bundle id (`cmd/ios-app/project.yml`); it must match exactly.
const ASSOCIATION = { webcredentials: { apps: ['6HQGHHRK87.fm.rodeo.pwusage'] } };

export const dynamic = 'force-static';

export function GET(): Response {
    return Response.json(ASSOCIATION, { status: 200, headers: { 'Cache-Control': 'public, max-age=3600' } });
}
