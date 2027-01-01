import { expect, it } from 'vitest';
import { moveInRotation } from './screen-order';
import { DEFAULT_TRMNL_COMPONENT_CONFIG } from './trmnl-component-config';

const screens = ['a', 'b', 'c'].map(id => ({ id, name: id, componentConfig: DEFAULT_TRMNL_COMPONENT_CONFIG }));

it.each([
    ['a', 'c', 'before', 'bac'],
    ['a', 'c', 'after', 'bca'],
    ['c', 'a', 'before', 'cab'],
    ['c', 'a', 'after', 'acb'],
] as const)('places %s relative to %s (%s) without changing the original', (from, to, edge, order) => {
    const result = moveInRotation(screens, from, to, edge);
    expect(result.map(screen => screen.id).join('')).toBe(order);
    expect(result.map(screen => screen.name)).toEqual(['Screen 1', 'Screen 2', 'Screen 3']);
    expect(screens.map(screen => screen.name)).toEqual(['a', 'b', 'c']);
});

it('keeps the saved snapshot for no-op and unknown drops', () => {
    expect(moveInRotation(screens, 'a', 'b', 'before')).toBe(screens);
    expect(moveInRotation(screens, 'b', 'b', 'after')).toBe(screens);
    expect(moveInRotation(screens, 'unknown', 'b', 'before')).toBe(screens);
});
