import { describe, expect, it } from 'vitest';
import { GET } from './route';

describe('GET /.well-known/apple-app-site-association', () => {
  it.each(['beta.gridsquirrel.app', 'gridsquirrel.app'])('serves the webcredentials app id as JSON on %s', async host => {
    const response = await GET(new Request(`https://${host}/.well-known/apple-app-site-association`));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^application\/json/);
    expect(response.headers.get('cache-control')).toBe('public, max-age=3600');
    expect(await response.json()).toEqual({ webcredentials: { apps: ['6HQGHHRK87.fm.rodeo.pwusage'] } });
  });
});
