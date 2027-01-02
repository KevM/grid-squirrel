import { expect, it } from 'vitest';
import { screenDraft } from './screen-draft';

const one = screenDraft({ screens: [], selectedId: undefined }, { type: 'add', id: 'a' });
const two = screenDraft(one, { type: 'add', id: 'b' });

it('tracks selection by id through edits, renumbering and deletion', () => {
    expect(two.selectedId).toBe('b');
    const moved = screenDraft(two, { type: 'move', fromId: 'b', toId: 'a', position: 'before' });
    expect(moved.selectedId).toBe('b');
    const showLiveGrid = !two.screens[1].componentConfig.showLiveGrid;
    const edited = screenDraft(moved, { type: 'configure', id: 'b', patch: { showLiveGrid } });
    expect(edited.screens[0]).toMatchObject({ id: 'b', name: 'Screen 1', componentConfig: { showLiveGrid } });
    expect(moved.screens[0].componentConfig.showLiveGrid).toBe(!showLiveGrid);
    expect(screenDraft(edited, { type: 'delete', id: 'b' })).toEqual(one);
    expect(screenDraft(edited, { type: 'delete', id: 'a' }).selectedId).toBe('b');
});

it('preserves the saved snapshot on selection, stale actions and rotation limits', () => {
    expect(screenDraft(two, { type: 'select', id: 'a' }).screens).toBe(two.screens);
    expect(screenDraft(two, { type: 'add', id: 'a' })).toBe(two);
    expect(screenDraft(two, { type: 'delete', id: 'unknown' })).toBe(two);
    expect(screenDraft(one, { type: 'delete', id: 'a' })).toBe(one);
    const full = screenDraft(two, { type: 'add', id: 'c' });
    expect(screenDraft(full, { type: 'add', id: 'd' })).toBe(full);
});
