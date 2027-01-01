import type { CreateJobInput, UpdateJobInput } from '@/features/load-planning/domain/jobs';
import type { SmartShiftScreenPresentation } from '../presentation/presentation-model';
import type { SmartShiftViewModel } from '../view-model';

export interface PricingSnapshot {
    model: SmartShiftViewModel;
    presentation: SmartShiftScreenPresentation;
}

export function requestPricing(siteId: string, jobId?: string | null, signal?: AbortSignal, fetcher = fetch) {
    const query = jobId ? `?jobId=${encodeURIComponent(jobId)}` : '';
    return fetcher(`/api/site/${encodeURIComponent(siteId)}/smart-shift${query}`, {
        cache: 'no-store',
        ...(signal && { signal }),
    });
}

export type JobWrite =
    | { kind: 'create'; input: CreateJobInput }
    | { kind: 'duplicate'; id: string }
    | { kind: 'reorder'; orderedIds: string[] }
    | { kind: 'update'; id: string; patch: UpdateJobInput }
    | { kind: 'delete'; id: string };

function jobsPath(siteId: string, id?: string) {
    const path = `/api/site/${encodeURIComponent(siteId)}/jobs`;
    return id === undefined ? path : `${path}/${encodeURIComponent(id)}`;
}

async function write(url: string, method: 'POST' | 'PATCH' | 'DELETE', body?: object, options?: { signal: AbortSignal; fallback: string }) {
    const response = await fetch(url, {
        method,
        ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
        ...(options && { signal: options.signal }),
    });
    if (!response.ok) {
        const payload: { error?: string } | null = await response.json().catch(() => null);
        throw new Error(payload?.error || options?.fallback || 'Request failed.');
    }
    return response;
}

export function saveJob(siteId: string, change: JobWrite) {
    const collection = jobsPath(siteId);
    switch (change.kind) {
        case 'create': return write(collection, 'POST', change.input);
        case 'duplicate': return write(collection, 'POST', { duplicateFromId: change.id });
        case 'reorder': return write(collection, 'PATCH', { orderedIds: change.orderedIds });
        case 'update': return write(jobsPath(siteId, change.id), 'PATCH', change.patch);
        case 'delete': return write(jobsPath(siteId, change.id), 'DELETE');
    }
}

export async function quickEditCharge(
    siteId: string,
    jobId: string,
    quickEditCarCharge: NonNullable<UpdateJobInput['quickEditCarCharge']>,
    signal: AbortSignal,
): Promise<Partial<PricingSnapshot>> {
    const url = `${jobsPath(siteId, jobId)}?includeSmartShift=1`;
    const response = await write(url, 'PATCH', { quickEditCarCharge }, {
        signal, fallback: 'Could not update car charge.',
    });
    return response.json();
}
