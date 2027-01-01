import { chartClock } from '../domain/power-chart';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { TooltipContent } from './HistoryChartLabels';

it('reads Home by field when Solar is the first visible trace', () => {
    const row = { timestamp: new Date(0), powerWatts: 1500, solarWatts: 2900 };
    const payload = [{ value: row.solarWatts, payload: row }];
    const themeColors = { load: 'red', solar: 'gold', grid: '', gridLines: '', battery: '', soc: '', cursor: '', axis: '', text: '' };
    const markup = renderToStaticMarkup(<TooltipContent clock={chartClock()} active label={0} payload={payload} themeColors={themeColors} />);
    expect(markup).toMatch(/Home<.*1\.50 kW.*Solar<.*2\.90 kW/);
    expect(markup).not.toContain('Battery');
});
