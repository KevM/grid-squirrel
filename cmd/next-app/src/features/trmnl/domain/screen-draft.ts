import { moveInRotation, numberScreens, screenLabel } from './screen-order';
import {
    DEFAULT_TRMNL_COMPONENT_CONFIG, MAX_TRMNL_COMPONENT_SCREENS,
    type TrmnlComponentConfig, type TrmnlComponentScreen,
} from './trmnl-component-config';

export interface ScreenDraft {
    screens: TrmnlComponentScreen[];
    selectedId: string | undefined;
}

export type ScreenAction =
    | { type: 'add' | 'delete' | 'select'; id: string }
    | { type: 'configure'; id: string; patch: Partial<TrmnlComponentConfig> }
    | { type: 'move'; fromId: string; toId: string; position: 'before' | 'after' };

/** Save confirmation depends on screen array identity. Selecting a card is not an edit. */
export function screenDraft(draft: ScreenDraft, action: ScreenAction): ScreenDraft {
    const { screens, selectedId } = draft;
    switch (action.type) {
        case 'add': {
            if (screens.length >= MAX_TRMNL_COMPONENT_SCREENS || screens.some(s => s.id === action.id)) return draft;
            const screen = {
                id: action.id,
                name: screenLabel(screens.length),
                componentConfig: { ...DEFAULT_TRMNL_COMPONENT_CONFIG },
            };
            return { screens: [...screens, screen], selectedId: action.id };
        }
        case 'delete': {
            if (screens.length <= 1) return draft;
            const remaining = screens.filter(s => s.id !== action.id);
            if (remaining.length === screens.length) return draft;
            return {
                screens: numberScreens(remaining),
                selectedId: selectedId === action.id ? remaining[0].id : selectedId,
            };
        }
        case 'select':
            return screens.some(s => s.id === action.id) ? { screens, selectedId: action.id } : draft;
        case 'configure':
            if (!screens.some(s => s.id === action.id)) return draft;
            return {
                selectedId,
                screens: screens.map(s => s.id === action.id
                    ? { ...s, componentConfig: { ...s.componentConfig, ...action.patch } }
                    : s),
            };
        case 'move':
            return { selectedId, screens: moveInRotation(screens, action.fromId, action.toId, action.position) };
    }
}
