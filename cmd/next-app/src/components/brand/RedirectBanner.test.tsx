// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TRANSITION_COPY } from '@/lib/brand';
import { RedirectBanner } from './RedirectBanner';

const KEY = 'gridsquirrel:redirect-banner-dismissed';

describe('RedirectBanner', () => {
    beforeEach(() => {
        window.localStorage.clear();
        window.history.replaceState(null, '', '/?via=gridsquirrel');
    });
    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
    });

    it('shows the banner when via=gridsquirrel is present', () => {
        render(<RedirectBanner />);
        expect(screen.getByText(TRANSITION_COPY.redirectBanner)).toBeTruthy();
    });

    // It mounts after hydration; in the page flow it would push everything down (CLS).
    it('floats over the page instead of taking layout space', () => {
        render(<RedirectBanner />);
        expect(screen.getByRole('status').className).toMatch(/\bfixed\b/);
    });

    // Clears the iPhone home indicator when the page draws edge to edge (viewport-fit=cover).
    it('keeps at least the safe-area inset below the toast', () => {
        render(<RedirectBanner />);
        expect(screen.getByRole('status').className).toContain('pb-[max(1rem,env(safe-area-inset-bottom))]');
    });

    it('strips via but keeps other params and the hash', () => {
        window.history.replaceState(null, '', '/?via=gridsquirrel&utm=x#faq');
        render(<RedirectBanner />);
        expect(window.location.pathname + window.location.search + window.location.hash).toBe('/?utm=x#faq');
    });

    it('stays hidden once dismissed', () => {
        render(<RedirectBanner />);
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect(screen.queryByText(TRANSITION_COPY.redirectBanner)).toBeNull();
        expect(window.localStorage.getItem(KEY)).toBeTruthy();
        cleanup();
        window.history.replaceState(null, '', '/?via=gridsquirrel');
        render(<RedirectBanner />);
        expect(screen.queryByText(TRANSITION_COPY.redirectBanner)).toBeNull();
    });

    it('still closes when localStorage throws', () => {
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
            throw new Error('denied');
        });
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new Error('denied');
        });
        render(<RedirectBanner />);
        expect(screen.getByText(TRANSITION_COPY.redirectBanner)).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect(screen.queryByText(TRANSITION_COPY.redirectBanner)).toBeNull();
    });

    it('ignores other via values', () => {
        window.history.replaceState(null, '', '/?via=other');
        render(<RedirectBanner />);
        expect(screen.queryByText(TRANSITION_COPY.redirectBanner)).toBeNull();
        expect(window.location.search).toBe('?via=other');
    });
});
