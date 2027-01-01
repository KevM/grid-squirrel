import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { EMPTY_SITE_LIVE_VIEW } from '@/features/site-state/presentation/site-live-view';
import { buildHeaderMetricsModel } from '../presentation/header-metrics';
import { HeaderMetricsStrip } from './HeaderMetricsStrip';

it.each([
    { gridPower: -1200, direction: 'Grid Export' },
    { gridPower: 1200, direction: 'Grid Import' },
    { gridPower: 100, direction: null },
])('pairs labels with power and shows grid direction for $gridPower W', ({ gridPower, direction }) => {
    const model = buildHeaderMetricsModel({
        solarPower: 2500, loadPower: 1300, batteryPower: 0, stateOfCharge: null, gridPower,
    });
    const html = renderToStaticMarkup(<HeaderMetricsStrip
        model={model} isExpanded sparklines={EMPTY_SITE_LIVE_VIEW.sparklines}
        sparklineScales={EMPTY_SITE_LIVE_VIEW.sparklineScales} loadHeadroom={null}
    />);
    const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('Battery charge unknown');
    expect(text).toContain('Solar 2.5 Home 1.3 Grid ' + model.gridFormatted);
    if (direction) expect(html).toContain(`aria-label="${direction}"`);
    else expect(html).not.toMatch(/aria-label="Grid (Import|Export)"/);
});
