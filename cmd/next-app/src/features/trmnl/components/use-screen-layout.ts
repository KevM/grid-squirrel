import { useEffect, useRef, useState } from 'react';
import type { TrmnlComponentScreen } from '../domain/trmnl-component-config';

/** Align the form with the selected card as the previews finish loading independently. */
export function useScreenLayout(selectedId: string | undefined, componentScreens: TrmnlComponentScreen[], previewScale: number) {
    const [formOffsetPx, setFormOffsetPx] = useState(0);

    const rightRailRef = useRef<HTMLDivElement | null>(null);
    const formCardRef = useRef<HTMLDivElement | null>(null);
    const screenCardRefs = useRef<Record<string, HTMLDivElement | null>>({});

    useEffect(() => {
        const updateFormOffset = () => {
            if (typeof window !== 'undefined' && window.innerWidth < 1280) {
                setFormOffsetPx(0);
                return;
            }

            const rail = rightRailRef.current;
            const form = formCardRef.current;
            const selectedCard = selectedId ? screenCardRefs.current[selectedId] : null;
            if (!rail || !form || !selectedCard) {
                setFormOffsetPx(0);
                return;
            }

            const railRect = rail.getBoundingClientRect();
            const cardRect = selectedCard.getBoundingClientRect();
            const desired = Math.max(0, cardRect.top - railRect.top);
            const maxOffset = Math.max(0, rail.clientHeight - form.offsetHeight);
            setFormOffsetPx(Math.min(desired, maxOffset));
        };

        updateFormOffset();
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateFormOffset);
        for (const element of [rightRailRef.current, formCardRef.current, ...Object.values(screenCardRefs.current)]) {
            if (element) observer?.observe(element);
        }
        window.addEventListener('resize', updateFormOffset);
        return () => {
            observer?.disconnect();
            window.removeEventListener('resize', updateFormOffset);
        };
    }, [selectedId, componentScreens, previewScale]);

    return { formOffsetPx, rightRailRef, formCardRef, screenCardRefs };
}
