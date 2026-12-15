// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { BRAND_NAME } from '@/lib/brand';
import NotFound from './not-found';

it('identifies a missing page without the illustration and offers a keyboard-accessible way home', () => {
    document.body.innerHTML = renderToStaticMarkup(<NotFound />);
    expect(document.querySelector('h1')?.textContent).toMatch(/404.*page not found/i);
    const home = document.querySelector('a[href="/"]');
    expect(home?.textContent).toBe(`Back to ${BRAND_NAME}`);
    expect(home?.getAttribute('tabindex')).toBe('0');
    expect(home?.querySelector('button')).toBeNull();
});
