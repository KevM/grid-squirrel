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

export interface EnergyHistoryEntry {
    timestamp: string;
    solar_energy_exported: number;
    generator_energy_exported: number;
    grid_energy_imported: number;
    grid_services_energy_imported: number;
    grid_services_energy_exported: number;
    grid_energy_exported_from_solar: number;
    grid_energy_exported_from_generator: number;
    grid_energy_exported_from_battery: number;
    battery_energy_exported: number;
    battery_energy_imported_from_grid: number;
    battery_energy_imported_from_solar: number;
    battery_energy_imported_from_generator: number;
    consumer_energy_imported_from_grid: number;
    consumer_energy_imported_from_solar: number;
    consumer_energy_imported_from_battery: number;
    consumer_energy_imported_from_generator: number;
    total_home_usage: number;
    total_solar_generation: number;
    total_battery_charge: number;
    total_battery_discharge: number;
    total_grid_energy_exported: number;
}

export interface SoeHistoryEntry {
    timestamp: string;
    percentage_charged: number;
}
