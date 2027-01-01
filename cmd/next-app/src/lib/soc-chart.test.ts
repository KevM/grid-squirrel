import { expect, it } from 'vitest';
import { smoothSoc } from './soc-chart';

it('distinguishes missing readings from zero and extends a single reading', () => {
    expect(smoothSoc([null, undefined], 'centered')).toEqual([]);
    expect(smoothSoc([null, 0, null], 'centered')).toEqual([0, 0, 0]);
});

it('interpolates gaps before applying each display’s smoothing policy', () => {
    const readings = Object.freeze([10, null, 70]);
    expect(smoothSoc(readings, 'left-to-right')).toEqual([40, 50, 160 / 3]);
    expect(smoothSoc(readings, 'centered')).toEqual([40, 40, 40]);
});
