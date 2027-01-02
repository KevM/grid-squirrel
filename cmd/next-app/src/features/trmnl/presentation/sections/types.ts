import type { ComponentToggle } from '../../domain/trmnl-component-config';
import type { RenderContext } from '../types';
import type { LayoutState } from '../layout-engine';

export interface TrmnlSection {
    id: string;
    label: string;
    configKey: ComponentToggle | null;
    isEnabled(layout: LayoutState): boolean;
    render(ctx: RenderContext, layout: LayoutState): string;
}
