import { buildSmartShiftPresentation } from '@/features/smart-shift/presentation/build-presentation';
import type { SmartShiftChoiceID, SmartShiftScreenPresentation } from '@/features/smart-shift/presentation/presentation-model';
import type { SmartShiftViewModel } from '../view-model';

export function defaultJobId(model: SmartShiftViewModel | null) {
    return model?.selectedJobId ?? model?.jobs[0]?.id ?? null;
}

export function reconcileRefreshedSmartShift(params: {
    nextModel: SmartShiftViewModel | null;
    nextPresentation: SmartShiftScreenPresentation | null;
    currentSelectedJobId: string | null;
    currentChoice: SmartShiftChoiceID;
    previousModelState: SmartShiftViewModel['state'] | null;
}): {
    model: SmartShiftViewModel | null;
    presentation: SmartShiftScreenPresentation | null;
    selectedJobId: string | null;
    selectedChoice: SmartShiftChoiceID;
} {
    const { nextModel, nextPresentation, currentSelectedJobId, currentChoice, previousModelState } = params;
    const preservedJobId =
        currentSelectedJobId && nextModel?.jobs.some(j => j.id === currentSelectedJobId)
            ? currentSelectedJobId
            : defaultJobId(nextModel);

    const presentation =
        nextModel && preservedJobId
            ? buildSmartShiftPresentation(nextModel, { jobId: preservedJobId })
            : nextPresentation;

    let selectedChoice = currentChoice;
    if (presentation?.kind === 'verdict') {
        if (presentation.verdict.isNow) {
            selectedChoice = 'now';
        } else if (previousModelState !== 'ready') {
            selectedChoice = 'recommended';
        }
    }

    return {
        model: nextModel,
        presentation,
        selectedJobId: preservedJobId,
        selectedChoice,
    };
}

/**
 * Which job (and presentation) to show after a server update for `requestedJobId`.
 * The user may have selected another job while the request was in flight (the
 * selector stays enabled during a car edit); that newer selection wins when the
 * job still exists, with its presentation rebuilt from the fresh model.
 */
export function resolveServerUpdate(
    nextModel: SmartShiftViewModel,
    nextPresentation: SmartShiftScreenPresentation,
    requestedJobId: string | null | undefined,
    currentSelectedJobId: string | null,
): { selectedJobId: string | null; presentation: SmartShiftScreenPresentation } {
    const exists = (jobId: string | null) => Boolean(jobId && nextModel.jobs.some(j => j.id === jobId));
    if (requestedJobId && currentSelectedJobId && currentSelectedJobId !== requestedJobId && exists(currentSelectedJobId)) {
        return {
            selectedJobId: currentSelectedJobId,
            presentation: buildSmartShiftPresentation(nextModel, { jobId: currentSelectedJobId }),
        };
    }
    // No request, or the requested job is gone (deleted): follow the server's own pick.
    if (!requestedJobId || !exists(requestedJobId)) {
        return {
            selectedJobId: defaultJobId(nextModel),
            presentation: nextPresentation,
        };
    }
    return { selectedJobId: requestedJobId, presentation: nextPresentation };
}
