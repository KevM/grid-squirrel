export type TrmnlBatterySocMode = 'glyph' | 'chart';

const legacyKeys = {
    showLiveGrid: 'show_live_grid',
    showLiveSolar: 'show_live_solar',
    showLiveBattery: 'show_live_battery',
    showEnergyChart: 'show_energy_chart',
    showBatterySoc: 'show_battery_soc',
    showEstimatedBill: 'show_estimated_bill',
    showLoadTiming: 'show_load_timing',
};

export type ComponentToggle = keyof typeof legacyKeys;
export type TrmnlComponentConfig = Record<ComponentToggle, boolean> & { batterySocMode: TrmnlBatterySocMode };

export interface TrmnlComponentScreen {
    id: string;
    name: string;
    componentConfig: TrmnlComponentConfig;
}

export const MAX_TRMNL_COMPONENT_SCREENS = 3;

export function coercePositiveInt(value: unknown): number | null {
    if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
        return value;
    }
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
        const parsed = Number.parseInt(value.trim(), 10);
        if (Number.isInteger(parsed) && parsed > 0) {
            return parsed;
        }
    }
    return null;
}

export const DEFAULT_TRMNL_COMPONENT_CONFIG: TrmnlComponentConfig = {
    showLiveGrid: true,
    showLiveSolar: true,
    showLiveBattery: true,
    showEnergyChart: true,
    showBatterySoc: true,
    showEstimatedBill: false,
    showLoadTiming: false,
    batterySocMode: 'chart'
};

function asRecord(value: unknown): Record<string, unknown> | null {
    if (typeof value === 'string') {
        try {
            const parsed = JSON.parse(value);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed as Record<string, unknown>;
            }
        } catch {
            return null;
        }
    }

    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return null;
    }
    return value as Record<string, unknown>;
}

export function screenLabel(index: number) {
    return `Screen ${index + 1}`;
}

function nonBlank(value: unknown, fallback: string): string {
    return typeof value === 'string' && value.trim() || fallback;
}

export function createScreen(index: number, id = `screen-${index + 1}`, config = DEFAULT_TRMNL_COMPONENT_CONFIG): TrmnlComponentScreen {
    return { id, name: screenLabel(index), componentConfig: { ...config } };
}

export function normalizeTrmnlComponentConfig(value: unknown): TrmnlComponentConfig {
    const config = { ...DEFAULT_TRMNL_COMPONENT_CONFIG };
    const raw = asRecord(value);
    if (!raw) return config;
    const record = asRecord(raw.component_config) ?? raw;
    // A present modern field wins even when invalid. Invalid values use the default.
    for (const key of Object.keys(legacyKeys) as ComponentToggle[]) {
        const flag = key in record ? record[key] : record[legacyKeys[key]];
        if (typeof flag === 'boolean') config[key] = flag;
    }
    const mode = 'batterySocMode' in record ? record.batterySocMode : record.battery_soc_mode;
    if (mode === 'glyph' || mode === 'chart') config.batterySocMode = mode;
    return config;
}

export const BILL_AND_TIMING_CONFIG: TrmnlComponentConfig = {
    ...DEFAULT_TRMNL_COMPONENT_CONFIG,
    showEnergyChart: false,
    showBatterySoc: false,
    showEstimatedBill: true,
    showLoadTiming: true,
};

export function buildDefaultTrmnlComponentScreens(): TrmnlComponentScreen[] {
    return [createScreen(0), createScreen(1, undefined, BILL_AND_TIMING_CONFIG)];
}

export function normalizeTrmnlComponentScreens(value: unknown): TrmnlComponentScreen[] {
    const rawRecord = asRecord(value);
    const rawScreens = Array.isArray(rawRecord?.component_screens)
        ? rawRecord.component_screens
        : (Array.isArray(value) ? value : null);

    if (rawScreens && rawScreens.length > 0) {
        const seenIds = new Set<string>();
        const normalized: TrmnlComponentScreen[] = [];
        for (let i = 0; i < rawScreens.length && normalized.length < MAX_TRMNL_COMPONENT_SCREENS; i++) {
            const raw = asRecord(rawScreens[i]);
            if (!raw) continue;
            const id = nonBlank(raw.id, `screen-${normalized.length + 1}`);
            if (seenIds.has(id)) continue;
            seenIds.add(id);
            normalized.push({
                id,
                name: nonBlank(raw.name, screenLabel(normalized.length)),
                componentConfig: normalizeTrmnlComponentConfig(raw.componentConfig ?? raw.component_config)
            });
        }
        if (normalized.length > 0) return normalized;
    }

    // Legacy / reset fallback: single screen using current normalized config.
    const fallbackConfig = normalizeTrmnlComponentConfig(rawRecord?.component_config ?? rawRecord);
    return [createScreen(0, undefined, fallbackConfig)];
}

export function extractTrmnlComponentScreens(installationJson: unknown): TrmnlComponentScreen[] {
    return normalizeTrmnlComponentScreens(installationJson);
}

export function extractTrmnlCarouselIndex(installationJson: unknown, screenCount: number): number {
    if (screenCount <= 0) return 0;
    const record = asRecord(installationJson);
    const raw = record?.carousel_index;
    if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) {
        return raw % screenCount;
    }
    return 0;
}

export function mergeTrmnlComponentScreensIntoInstallationJson(
    installationJson: unknown,
    screens: TrmnlComponentScreen[],
    carouselIndex = 0
): Record<string, unknown> {
    const record = asRecord(installationJson) ?? {};
    const normalizedScreens = normalizeTrmnlComponentScreens(screens);
    const safeIndex = normalizedScreens.length > 0
        ? Math.max(0, Math.min(carouselIndex, normalizedScreens.length - 1))
        : 0;

    return {
        ...record,
        component_screens: normalizedScreens.map((screen) => ({
            id: screen.id,
            name: screen.name,
            component_config: screen.componentConfig
        })),
        carousel_index: safeIndex
    };
}


