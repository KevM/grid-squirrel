import { describe, expect, it } from 'vitest';
import { GET } from './route';

describe('GET /.well-known/apple-app-site-association', () => {
  const release = '6HQGHHRK87.fm.rodeo.pwusage';
  it.each([
    { host: 'beta.gridsquirrel.app', apps: [release, '6HQGHHRK87.fm.rodeo.pwusage.debug'] },
    { host: 'gridsquirrel.app', apps: [release] },
    { host: 'other.gridsquirrel.app', apps: [release] },
  ])('serves the webcredentials app IDs for $host', async ({ host, apps }) => {
    const response = GET(new Request('http://localhost/.well-known/apple-app-site-association', {
      headers: { host },
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^application\/json/);
    expect(response.headers.get('cache-control')).toBe('public, max-age=3600');
    expect(await response.json()).toEqual({ webcredentials: { apps } });
  });
});
