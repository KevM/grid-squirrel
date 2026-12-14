import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TRANSITION_COPY } from '@/lib/brand';
import { Footer } from './Footer';

describe('Footer', () => {
    it('shows the transition line', () => {
        expect(renderToStaticMarkup(<Footer />)).toContain(TRANSITION_COPY.footer);
    });
});
