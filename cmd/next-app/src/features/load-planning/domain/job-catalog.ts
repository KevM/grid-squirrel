import metadata from '@/lib/job-metadata.generated.json';
import type { SmartShiftCarSettingsDTO } from '../contracts';
import type { JobKind, JobSize } from './jobs';

export interface JobSizePreset {
    size: JobSize;
    title: string;
    defaultEnergyKwh: number;
    energyStepKwh: number;
    defaultDurationHours: number;
}

export const JOB_SIZE_PRESETS = metadata.sizes as readonly JobSizePreset[];

export interface JobTemplate {
    id: string;
    title: string;
    subtitle: string;
    symbol: string;
    draft: {
        name: string;
        kind: JobKind;
        energyKwh: number;
        durationHours: number;
        carSettings: SmartShiftCarSettingsDTO | null;
        size: JobSize | null;
        symbol: string | null;
    };
}

// Keep Web's existing empty custom field and car label.
export const JOB_TEMPLATES: readonly JobTemplate[] = metadata.templates.map(({ draft, ...template }) => ({
    ...template,
    draft: {
        ...draft,
        name: template.id === 'custom' ? '' : template.id === 'ev' ? 'Charge the car' : draft.name,
        kind: draft.kind as JobKind,
        carSettings: (draft.carSettings ?? null) as SmartShiftCarSettingsDTO | null,
        size: (draft.size ?? null) as JobSize | null,
    },
}));

export interface StarterProfileSeed {
    id: string;
    name: string;
    kind: JobKind;
    energyKwh: number;
    durationHours: number;
    carSettings: SmartShiftCarSettingsDTO | null;
    size: JobSize | null;
    actionVerb: string | null;
    symbol: string | null;
    sortOrder: number;
    isSelected: boolean;
    isLastEv: boolean;
}

export const STARTER_LOAD_PROFILES: readonly StarterProfileSeed[] =
    ['car', 'washer-dryer-combo', 'dishwasher'].map((id, sortOrder) => {
        const profile = metadata.profiles.find(item => item.id === id)!;
        return {
            ...profile,
            kind: profile.kind as JobKind,
            carSettings: (profile.carSettings ?? null) as SmartShiftCarSettingsDTO | null,
            size: null, actionVerb: null, symbol: null, sortOrder,
            isSelected: sortOrder === 0, isLastEv: id === 'car',
        };
    });
