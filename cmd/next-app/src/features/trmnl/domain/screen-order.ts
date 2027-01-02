import type { TrmnlComponentScreen } from './trmnl-component-config';

import { screenLabel } from './trmnl-component-config';
export { screenLabel } from './trmnl-component-config';

export function numberScreens(screens: TrmnlComponentScreen[]) {
    return screens.map((screen, index) => ({ ...screen, name: screenLabel(index) }));
}

/** Resolve both keyboard moves and pointer drops against stable screen IDs. */
export function moveInRotation(
    screens: TrmnlComponentScreen[], fromId: string, toId: string, position: 'before' | 'after',
) {
    const from = screens.findIndex(screen => screen.id === fromId);
    const to = screens.findIndex(screen => screen.id === toId);
    if (from < 0 || to < 0 || from === to) return screens;
    const target = to + (position === 'after' ? 1 : 0) - (from < to ? 1 : 0);
    if (target === from) return screens;
    const next = [...screens];
    const [moved] = next.splice(from, 1);
    next.splice(target, 0, moved);
    return numberScreens(next);
}
