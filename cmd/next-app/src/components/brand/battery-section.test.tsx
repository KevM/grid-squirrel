import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BatterySection } from './battery-section';

describe('BatterySection', () => {
    it('uses the full card for the peak rates explanation', () => {
        const html = renderToStaticMarkup(<BatterySection />);
        expect(html).toContain('Fill your Powerwall');
        expect(html).not.toMatch(/<picture|<img|grid-cols-2/);
    });
});
