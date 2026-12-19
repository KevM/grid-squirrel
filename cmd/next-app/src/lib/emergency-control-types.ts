export const controls = {
    starts_paused: ['Battery Saver starts', 'Existing sessions can still stop and restore your backup reserve.'],
    tariff_paused: ['Sync rate plans to Tesla', 'Local edits, previews and billing stay available.'],
    registration_paused: ['New accounts', 'Existing users can still sign in and reconnect Tesla.'],
    ai_paused: ['AI apps', 'Pause MCP access, new connections and token refresh. Users can still revoke access.'],
    billing_paused: ['Billing integrations', 'Pause integration token creation and bill reads. Users can still revoke tokens.'],
    trmnl_paused: ['TRMNL', 'Pause setup, display updates and management. Uninstall remains available.'],
    calendars_paused: ['EV calendar sync', 'Stop new calendar syncs. Saved trips and calendar removal stay available.'],
} as const;

export type Control = keyof typeof controls;
export function isControl(key: unknown): key is Control {
    return typeof key === 'string' && Object.hasOwn(controls, key);
}
export interface ControlSnapshot {
    state: Record<Control, boolean> & { revision: number };
    history: { actor: string; control: Control; paused: boolean; changed_at: string }[];
}
