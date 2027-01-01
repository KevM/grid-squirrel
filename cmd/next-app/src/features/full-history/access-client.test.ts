import { describe, expect, it, vi } from 'vitest';
import { requestFullHistoryOptIn } from './access-client';

describe('requestFullHistoryOptIn', () => {
  it('posts the opt-in for the site and reports success', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ version: 1, access: null }), { status: 200 }));
    await expect(requestFullHistoryOptIn('site-1', fetchMock)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith('/api/site/site-1/history/opt-in', { method: 'POST', credentials: 'include' });
  });

  it('reports failure when the server refuses', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 500 }));
    await expect(requestFullHistoryOptIn('site-1', fetchMock)).resolves.toBe(false);
  });
});
