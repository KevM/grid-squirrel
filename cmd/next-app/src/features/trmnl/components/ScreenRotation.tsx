import { useState, type Dispatch } from 'react';
import { ScreenCard } from './ScreenCard';
import { ScreenPreview } from './ScreenPreview';
import { screenLabel } from '../domain/screen-order';
import type { ScreenAction, ScreenDraft } from '../domain/screen-draft';
import type { useScreenLayout } from './use-screen-layout';

interface DropIndicator {
    screenId: string;
    position: 'before' | 'after';
}

type Props = Pick<ReturnType<typeof useScreenLayout>, 'screenCardRefs' | 'formCardRef'> & {
    draft: ScreenDraft;
    dispatch: Dispatch<ScreenAction>;
    selectedSite: string;
    previewScale: number;
};

export function ScreenRotation({ draft, dispatch, selectedSite, previewScale, screenCardRefs, formCardRef }: Props) {
    const { screens: componentScreens, selectedId } = draft;
    const [reorderStatus, setReorderStatus] = useState('');
    const [draggingScreenId, setDraggingScreenId] = useState<string | null>(null);
    const [dropIndicator, setDropIndicator] = useState<DropIndicator | null>(null);

    function endDrag() {
        setDraggingScreenId(null);
        setDropIndicator(null);
    }

    const handleDeleteScreen = (screenId: string) => {
        if (componentScreens.length <= 1) return;
        const screen = componentScreens.find((s) => s.id === screenId);
        if (!screen) return;
        const ok = window.confirm(`Delete ${screen.name}? This cannot be undone.`);
        if (!ok) return;

        dispatch({ type: 'delete', id: screenId });
    };

    function reorderScreens(fromId: string, toId: string, position: DropIndicator['position']) {
        dispatch({ type: 'move', fromId, toId, position });
    }

    // Reordering must work without a pointer, and keep the focus on the screen that moved.
    const moveScreen = (screenId: string, offset: -1 | 1) => {
        const from = componentScreens.findIndex((s) => s.id === screenId);
        const target = componentScreens[from + offset];
        if (!target) return;
        reorderScreens(screenId, target.id, offset < 0 ? 'before' : 'after');
        setReorderStatus(`Screen moved to position ${from + offset + 1} of ${componentScreens.length}`);
        requestAnimationFrame(() => {
            const card = screenCardRefs.current[screenId];
            const same = card?.querySelector<HTMLButtonElement>(`[data-move="${offset}"]:not([aria-disabled])`);
            (same ?? card?.querySelector<HTMLButtonElement>(`[data-move="${-offset}"]`))?.focus();
        });
    };

    return (
        <>
            <p role="status" className="sr-only">{reorderStatus}</p>

            <div className="space-y-4">
                {componentScreens.map((screen, index) => {
                    const isEditing = selectedId === screen.id;
                    const isDragging = draggingScreenId === screen.id;
                    const isDropBefore = dropIndicator?.screenId === screen.id && dropIndicator.position === 'before' && !isDragging;
                    const isDropAfter = dropIndicator?.screenId === screen.id && dropIndicator.position === 'after' && !isDragging;
                    return (
                        <div
                            key={screen.id}
                            ref={(el) => {
                                screenCardRefs.current[screen.id] = el;
                            }}
                            className="min-w-0"
                        >
                            {isDropBefore && (
                                <div className="h-1.5 rounded bg-blue-500/80 mb-2 animate-pulse" />
                            )}
                            <ScreenCard
                                label={screenLabel(index)}
                                isEditing={isEditing}
                                isDragging={isDragging}
                                canDelete={componentScreens.length > 1}
                                canMoveUp={index > 0}
                                canMoveDown={index < componentScreens.length - 1}
                                onSelect={() => dispatch({ type: 'select', id: screen.id })}
                                onEdit={() => {
                                    dispatch({ type: 'select', id: screen.id });
                                    // The settings are far down the tab order from here.
                                    formCardRef.current?.focus({ preventScroll: true });
                                    formCardRef.current?.scrollIntoView({ block: 'nearest' });
                                }}
                                onDelete={() => handleDeleteScreen(screen.id)}
                                onMove={(offset) => moveScreen(screen.id, offset)}
                                onDragStart={(e) => {
                                    e.stopPropagation();
                                    e.dataTransfer.effectAllowed = 'move';
                                    e.dataTransfer.setData('text/plain', screen.id);
                                    setDraggingScreenId(screen.id);
                                }}
                                onDragEnd={endDrag}
                                onDragOver={(e) => {
                                    e.preventDefault();
                                    const rect = e.currentTarget.getBoundingClientRect();
                                    const midpoint = rect.top + rect.height / 2;
                                    setDropIndicator({
                                        screenId: screen.id,
                                        position: e.clientY < midpoint ? 'before' : 'after'
                                    });
                                }}
                                onDrop={(e) => {
                                    e.preventDefault();
                                    const fromId = e.dataTransfer.getData('text/plain') || draggingScreenId;
                                    const position = dropIndicator?.screenId === screen.id ? dropIndicator.position : 'before';
                                    if (fromId) reorderScreens(fromId, screen.id, position);
                                    endDrag();
                                }}
                            >
                                <ScreenPreview siteId={selectedSite} componentConfig={screen.componentConfig} scale={previewScale} />
                            </ScreenCard>
                            {isDropAfter && (
                                <div className="h-1.5 rounded bg-blue-500/80 mt-2 animate-pulse" />
                            )}
                        </div>
                    );
                })}
            </div>
        </>
    );
}
