import { teslaAppForHost, teslaPublicKeyPem } from '@/lib/tesla-public-keys';

// Tesla fetches each app's public key from its own domain; serve the key that matches the request host.
export async function GET(request: Request): Promise<Response> {
    const app = teslaAppForHost(request.headers.get('host'));
    const pem = app ? teslaPublicKeyPem(app) : undefined;
    if (!pem) return new Response('Not found', { status: 404 });
    return new Response(pem, {
        status: 200,
        headers: { 'Content-Type': 'application/x-pem-file', 'Cache-Control': 'public, max-age=3600', Vary: 'Host' },
    });
}
