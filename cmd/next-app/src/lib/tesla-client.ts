import { calendarRequest, energyHistory, soeHistory } from './tesla-calendar-history';
export type { EnergyHistoryEntry, SoeHistoryEntry } from './tesla-calendar-history';
import { TeslaFleetTransport, type TeslaClientConfig } from './tesla-fleet-transport';
export {
    TeslaApiError, TeslaAuthError, TeslaRateLimitError, TeslaRegionError,
    isTeslaAuthError, RATE_LIMIT_FALLBACK_WAIT_MS,
    type StoredTeslaCredentials, type TeslaClientConfig,
} from './tesla-fleet-transport';

export interface FleetProduct {
    energy_site_id?: number;
    resource_type: string;
    site_name: string;
    id: string;
    gateway_id: string;
    asset_site_id: string;
    warp_site_number: string;
    percentage_charged: number;
    battery_type: string;
    backup_capable: boolean;
    battery_power: number;
    storm_mode_enabled: boolean;
    sync_grid_alert_enabled: boolean;
    breaker_alert_enabled: boolean;
    id_s?: string;
    vehicle_id?: number;
    vin?: string;
    display_name?: string;
    color?: string;
    option_codes?: string;
    state?: string;
    components: {
        battery: boolean;
        battery_type: string;
        solar: boolean;
        solar_type: string;
        grid: boolean;
        load_meter: boolean;
        market_type: string;
    };
}

export interface EnergySiteInfo {
    id: string;
    // Tesla can omit these for products still being commissioned or non-Powerwall
    // products lacking full metadata; upsertSite defaults them (see site-repo.ts).
    site_name?: string;
    backup_reserve_percent: number;
    default_real_mode: string;
    installation_date: string;
    user_settings: {
        storm_mode_enabled: boolean;
        sync_grid_alert_enabled: boolean;
        breaker_alert_enabled: boolean;
    };
    components: {
        solar: boolean;
        battery: boolean;
        grid: boolean;
        backup: boolean;
        gateway: string;
        load_meter: boolean;
        tou_capable: boolean;
        storm_mode_capable: boolean;
        battery_type: string;
        configurable: boolean;
        grid_services_enabled: boolean;
    };
    version: string;
    battery_count: number;
    nameplate_power: number;
    nameplate_energy: number;
    installation_time_zone?: string;
    tariff_content_v2: TariffV2;
}

export interface TariffV2 {
    code: string;
    name: string;
    utility: string;
    currency?: string;
    energy_charges: Record<string, EnergyChargeRates>;
    seasons: Record<string, Season>;
    sell_tariff: {
        name: string;
        utility: string;
        energy_charges: Record<string, EnergyChargeRates>;
        seasons: Record<string, Season>;
    };
}

export interface EnergyChargeRates {
    rates: Record<string, number>;
}

export interface Season {
    fromDay: number;
    toDay: number;
    fromMonth: number;
    toMonth: number;
    tou_periods: Record<string, SeasonPeriods>;
}

export interface SeasonPeriods {
    periods: SeasonPeriod[];
}

export interface SeasonPeriod {
    fromDayOfWeek: number;
    fromHour: number;
    fromMinute: number;
    toDayOfWeek: number;
    toHour: number;
    toMinute: number;
}

export class TeslaClient {
    private readonly transport: TeslaFleetTransport;

    constructor(config: TeslaClientConfig | string) {
        this.transport = new TeslaFleetTransport(config);
    }

    getBaseUrl() {
        return this.transport.getBaseUrl();
    }

    resolveRegion() {
        return this.transport.resolveRegion();
    }

    private async siteCommand(siteId: string, endpoint: string, payload: object): Promise<EnergyCommandResponse> {
        const result = await this.transport.fetchSite<{ response: EnergyCommandResponse }>(
            siteId, endpoint, { method: 'POST', body: JSON.stringify(payload) },
        );
        return result.response;
    }

    async getProducts(): Promise<FleetProduct[]> {
        const result = await this.transport.fetch<{ response: FleetProduct[], count: number }>("/api/1/products");
        // Return ALL products, but we might want to distinguish them
        return result.response;
    }

    async getEnergySiteInfo(siteId: string): Promise<EnergySiteInfo> {
        const result = await this.transport.fetchSite<{ response: EnergySiteInfo }>(siteId, 'site_info');
        return result.response;
    }

    private async calendarHistory(kind: 'energy' | 'soe', siteId: string, start: Date, end: Date, period: string, timeZone: string) {
        const { path, from, until } = calendarRequest(kind, start, end, period, timeZone);
        if (kind === 'energy') {
            console.log(`[TeslaClient] Fetching ${siteId} history: kind=energy, period=${period}, time_zone=${timeZone}`);
            console.log(`[TeslaClient] Params: start_date=${from}, end_date=${until}`);
        }
        const started = Date.now();
        const result = await this.transport.fetchSite<unknown>(siteId, path);
        if (kind === 'energy') console.log(`[TeslaClient] History fetch duration: ${Date.now() - started}ms`);
        return result;
    }

    async getEnergyHistory(siteId: string, start: Date, end: Date, period = 'day', timeZone: string) {
        return energyHistory(await this.calendarHistory('energy', siteId, start, end, period, timeZone));
    }

    async getSoeHistory(siteId: string, start: Date, end: Date, period = 'day', timeZone: string) {
        return (await this.inspectSoeHistory(siteId, start, end, period, timeZone)).rows;
    }

    /** The diagnostic probe compares the decoded samples to the very same Fleet response. */
    async inspectSoeHistory(siteId: string, start: Date, end: Date, period: string, timeZone: string) {
        const raw = await this.calendarHistory('soe', siteId, start, end, period, timeZone);
        return { rows: soeHistory(raw), response: (raw as { response: unknown }).response };
    }

    async getLiveStatus(siteId: string): Promise<EnergySiteLiveStatus> {
        const teslaStart = Date.now();
        const result = await this.transport.fetchSite<{ response: EnergySiteLiveStatus }>(siteId, 'live_status');
        console.log(`[TeslaClient] Live Status fetch duration: ${Date.now() - teslaStart}ms`);
        return result.response;
    }

    async getUserInfo(): Promise<TeslaUserInfo> {
        const result = await this.transport.fetch<{ response: TeslaUserInfo }>("/api/1/users/me");
        return result.response;
    }

    /**
     * Set the site's backup reserve percentage.
     *
     * POST /api/1/energy_sites/{site_id}/backup with `{ backup_reserve_percent }`.
     * This is a *write* command against a live Powerwall — it changes how much
     * battery the site holds in reserve for grid outages.
     *
     * @param siteId Energy site id.
     * @param backupReservePercent Integer 0-100.
     * @returns Tesla command response. Observed live: `{ Code: 200, Message: 'Backup reserve updated' }`.
     *   Note: the new reserve is applied asynchronously — `site_info` can lag the
     *   command by minutes (its `backup_reserve_percent` is cached).
     */
    async setBackupReserve(siteId: string, backupReservePercent: number): Promise<EnergyCommandResponse> {
        if (!Number.isInteger(backupReservePercent) || backupReservePercent < 0 || backupReservePercent > 100) {
            throw new Error(
                `Invalid backup_reserve_percent: ${backupReservePercent}. Must be an integer between 0 and 100.`
            );
        }

        return this.siteCommand(siteId, 'backup', { backup_reserve_percent: backupReservePercent });
    }

    /**
     * Replace the site's time-of-use tariff.
     *
     * POST /api/1/energy_sites/{site_id}/time_of_use_settings with
     * `{ tou_settings: { tariff_content_v2 } }`. This is a *write* command against a live
     * Powerwall: it changes the rates and schedule Tesla itself uses. Nothing in the app
     * calls it yet; scripts/probe-tesla-tou-write.ts exercises it for research.
     */
    async setTimeOfUseSettings(siteId: string, tariff: TariffV2): Promise<EnergyCommandResponse> {
        return this.siteCommand(siteId, 'time_of_use_settings', { tou_settings: { tariff_content_v2: tariff } });
    }
}

/**
 * Tesla Fleet API command acknowledgement returned by energy site write
 * endpoints (e.g. `/backup`).
 *
 * Note the PascalCase keys: the live `/backup` endpoint returns
 * `{ "Code": 200, "Message": "Backup reserve updated" }`, which differs from the
 * lowercase `{ code, message }` shown in some Tesla docs. Fields are optional so
 * callers can tolerate the inconsistency across endpoints/regions.
 */
export interface EnergyCommandResponse {
    Code?: number;
    Message?: string;
}

export interface TeslaUserInfo {
    email: string;
    full_name?: string;
    profile_image_url?: string;
    vault_uuid?: string;
    sub?: string;
    id?: string;
}

export interface EnergySiteLiveStatus {
    solar_power: number;
    percentage_charged: number;
    backup_capable: boolean;
    battery_power: number;
    load_power: number;
    grid_status: string;
    grid_services_active: boolean;
    grid_power: number;
    grid_services_power: number;
    generator_power: number;
    island_status: string;
    storm_mode_active: boolean;
    timestamp: string;
}
