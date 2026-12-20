// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SupportAccess } from './support-access';

const grant = { grantId: 'example', adminId: 'helper', expiresAt: new Date(Date.now() + 3600000).toISOString() };
const url = '/api/site/lake/support-access';

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

function mount() {
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    request.mockResolvedValueOnce(Response.json([]));
    render(<SupportAccess home="Lake home" siteId="lake" />);
    return request;
}

function review() {
    fireEvent.change(screen.getByLabelText(/ID provided/), { target: { value: ' helper ' } });
    fireEvent.change(screen.getByLabelText(/Reason for access/), { target: { value: ' Missing day ' } });
    fireEvent.click(screen.getByText('Review access'));
}

it('requires a separate confirmation, allows cancellation and refreshes after granting and revoking', async () => {
    const request = mount();
    await screen.findByText('No active access.');
    expect(request).toHaveBeenCalledWith(url, { cache: 'no-store' });
    review();
    expect(screen.getByText(/latest day/)).toBeTruthy();
    expect(screen.getByText(/verified address/)).toBeTruthy();
    expect(screen.getByText(/Reason — Missing day/)).toBeTruthy();
    fireEvent.click(screen.getByText('Cancel'));
    expect(request).toHaveBeenCalledTimes(1);
    review();
    request.mockResolvedValueOnce(Response.json({}, { status: 201 })).mockResolvedValueOnce(Response.json([grant]));
    fireEvent.click(screen.getByText(/Grant read-only access for 24 hours/));
    await screen.findByText(/accepted for delivery/);
    expect(request).toHaveBeenNthCalledWith(2, url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adminId: 'helper', reason: 'Missing day', category: 'history_status' }),
    });
    const revoke = await screen.findByRole('button', { name: /Revoke access for helper at Lake home/ });
    expect(document.querySelector('time')?.dateTime).toBe(grant.expiresAt);
    request.mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(Response.json([]));
    fireEvent.click(revoke);
    await screen.findByText('Access revoked.');
    await screen.findByText('No active access.');
    expect(request).toHaveBeenNthCalledWith(4, url, expect.objectContaining({
        method: 'DELETE', body: JSON.stringify({ grantId: grant.grantId }),
    }));
});

it('requires fresh consent after an uncertain start and blocks grants until refresh succeeds', async () => {
    const request = mount();
    await screen.findByText('No active access.');
    review();
    request.mockResolvedValueOnce(new Response(null, { status: 503 })).mockRejectedValueOnce(new Error());
    fireEvent.click(screen.getByText(/Grant read-only/));
    await screen.findByText(/even if you got an email/);
    await screen.findByText(/couldn’t check access/);
    expect(screen.queryByText(/Grant read-only/)).toBeNull();
    expect(screen.getByText('Review access').getAttribute('aria-disabled')).toBe('true');
    request.mockResolvedValueOnce(Response.json([]));
    fireEvent.click(screen.getByText('Refresh access'));
    await screen.findByText('No active access.');
    expect(request).toHaveBeenCalledTimes(4);
});

it('rechecks membership grants after an interrupted revocation without repeating the write', async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json([grant]))
        .mockRejectedValueOnce(new Error()).mockResolvedValueOnce(Response.json([]));
    vi.stubGlobal('fetch', request);
    render(<SupportAccess home="Lake home" siteId="lake" />);
    fireEvent.click(await screen.findByText('Revoke access'));
    await screen.findByText(/couldn’t confirm revocation/);
    await waitFor(() => expect(screen.getByText('No active access.')).toBeTruthy());
    expect(request).toHaveBeenLastCalledWith(url, { cache: 'no-store' });
});

it('rechecks the server at expiry without issuing a write', async () => {
    vi.useFakeTimers();
    const request = vi.fn().mockResolvedValueOnce(Response.json([{
        ...grant, expiresAt: new Date(Date.now() + 60000).toISOString(),
    }])).mockResolvedValueOnce(Response.json([]));
    vi.stubGlobal('fetch', request);
    await act(async () => { render(<SupportAccess home="Lake home" siteId="lake" />); });
    expect(screen.getByText('Revoke access')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(screen.getByText('No active access.')).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenLastCalledWith(url, { cache: 'no-store' });
});

it('keeps multiline consent within the 300-character limit after form serialization', async () => {
    const request = mount();
    await screen.findByText('No active access.');
    const reason = 'x'.repeat(298) + '\ny';
    const original = FormData.prototype.get;
    const get = vi.spyOn(FormData.prototype, 'get').mockImplementation(function (this: FormData, name) {
        return name === 'reason' ? reason.replace('\n', '\r\n') : original.call(this, name);
    });
    try {
        review();
    } finally {
        get.mockRestore();
    }
    request.mockResolvedValueOnce(Response.json({}, { status: 201 })).mockResolvedValueOnce(Response.json([]));
    fireEvent.click(screen.getByText(/Grant read-only access for 24 hours/));
    await screen.findByText(/accepted for delivery/);
    expect(JSON.parse(request.mock.calls[1][1].body).reason.length).toBe(300);
});
