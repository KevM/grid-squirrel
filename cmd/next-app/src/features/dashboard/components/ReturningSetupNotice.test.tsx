// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ReturningSetupNotice } from './ReturningSetupNotice';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

it('explains missing history and links to setup for this system only', () => {
    const view = render(<ReturningSetupNotice siteId="setup-one" />);
    expect(screen.getByText(/Earlier readings, bills and rate plans/)).toBeTruthy();
    expect(screen.getByText('billing cycle and rate plan').getAttribute('href')).toBe('/site/setup-one?view=settings&section=billing');
    expect(screen.getByText('pair it again').getAttribute('href')).toBe('/site/setup-one?view=settings&section=connections');
    fireEvent.click(screen.getByText('Dismiss'));
    view.unmount();
    render(<ReturningSetupNotice siteId="setup-one" />);
    expect(screen.queryByText('Dismiss')).toBeNull();
    render(<ReturningSetupNotice siteId="setup-two" />);
    expect(screen.getByText('Dismiss')).toBeTruthy();
});

it('can still be dismissed with storage disabled', () => {
    vi.stubGlobal('localStorage', undefined);
    render(<ReturningSetupNotice siteId="setup-one" />);
    fireEvent.click(screen.getByText('Dismiss'));
    expect(screen.queryByText('Dismiss')).toBeNull();
});

it('scopes an in-memory dismissal to the current site when storage is blocked', () => {
    vi.stubGlobal('localStorage', undefined);
    const view = render(<ReturningSetupNotice siteId="setup-one" />);
    fireEvent.click(screen.getByText('Dismiss'));
    view.rerender(<ReturningSetupNotice siteId="setup-two" />);
    expect(screen.getByText('Dismiss')).toBeTruthy();
});
