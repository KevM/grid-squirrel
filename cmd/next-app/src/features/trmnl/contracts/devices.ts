import type { TrmnlComponentConfig } from '../domain/trmnl-component-config';

/** The screen a device is showing, out of the screens it rotates through. */
export interface TrmnlDeviceScreen {
    name: string;
    /** Zero-based position in the rotation. */
    index: number;
    count: number;
    componentConfig: TrmnlComponentConfig;
}

/** A Trmnl device that finished connecting to a site. Safe to send to clients: no tokens. */
export interface TrmnlDevice {
    id: number;
    uuid: string;
    pluginSettingId: number;
    /** ISO timestamp, or null when the stored value is not a date. */
    connectedAt: string | null;
    screen: TrmnlDeviceScreen;
}
