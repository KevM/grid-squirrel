// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SupportDiagnostics } from './support-diagnostics';

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

it('reads only on request, discards on cancel and copies only the visible allowlist', () => {
    const writeText = vi.fn();
    const readAgent = vi.fn()
        .mockReturnValueOnce('Unknown')
        .mockReturnValue('Firefox/123 synthetic-password https://example.invalid/calendar 40.12,-71.12 Sample Home site-123');
    vi.stubGlobal('navigator', { get userAgent() { return readAgent(); }, onLine: false, clipboard: { writeText } });
    render(<SupportDiagnostics />);
    expect(readAgent.mock.calls.length).toBe(0);
    fireEvent.click(screen.getByText('Preview diagnostics'));
    expect(screen.getByRole('button', { name: 'Copy diagnostics' })).toBeTruthy();
    fireEvent.click(screen.getByText('Cancel'));
    expect(document.querySelector('pre')).toBeNull();
    expect(screen.queryByText('Copy diagnostics')).toBeNull();
    fireEvent.click(screen.getByText('Preview diagnostics'));
    const expected = 'Grid Squirrel web\nBrowser: Firefox\nBrowser reports: Offline';
    const matches = document.querySelector('pre')?.textContent === expected;
    expect(matches).toBe(true);
    expect(writeText.mock.calls.length).toBe(0);
    fireEvent.click(screen.getByText('Copy diagnostics'));
    const copiedPreview = writeText.mock.calls.length === 1 && writeText.mock.calls[0][0] === expected;
    expect(copiedPreview).toBe(true);
});
