import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TRANSITION_COPY } from '@/lib/brand';
import SupportPage from './page';

describe('/support', () => {
    it('answers why the address says pwusage', () => {
        const html = renderToStaticMarkup(<SupportPage />);
        expect(html).toContain(TRANSITION_COPY.supportQuestion);
        expect(html).toContain(TRANSITION_COPY.supportAnswer);
    });
});
