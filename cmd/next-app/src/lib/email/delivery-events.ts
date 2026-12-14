import { logEvent } from '../observability';
import type { EmailCategory } from './send-email';

export const LOGGED_DELIVERY_TYPES = [
    'email.delivered',
    'email.delivery_delayed',
    'email.bounced',
    'email.complained',
    'email.failed',
    'email.suppressed',
] as const;

type LoggedType = (typeof LOGGED_DELIVERY_TYPES)[number];

const EVENT_LEVELS: Record<LoggedType, { level: 'info' | 'warn'; name: string }> = {
    'email.delivered': { level: 'info', name: 'email.delivery.delivered' },
    'email.delivery_delayed': { level: 'info', name: 'email.delivery.delayed' },
    'email.bounced': { level: 'warn', name: 'email.delivery.bounced' },
    'email.complained': { level: 'warn', name: 'email.delivery.complained' },
    'email.failed': { level: 'warn', name: 'email.delivery.failed' },
    'email.suppressed': { level: 'warn', name: 'email.delivery.suppressed' },
};

const KNOWN_CATEGORIES: readonly (EmailCategory | 'broadcast')[] = ['sign_in', 'email_change', 'test', 'broadcast'];

function str(value: unknown): string | undefined {
    return typeof value === 'string' && value ? value : undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}

/**
 * Logs one verified Resend event from an allowlist of fields. Never spreads `data`: it carries
 * the recipient, subject and sender, which must not reach the logs.
 * Returns false for types it ignores (opened, clicked, sent, received...).
 */
export function logDeliveryEvent(event: { type: string; created_at?: string; data?: Record<string, unknown> }): boolean {
    const mapping = EVENT_LEVELS[event.type as LoggedType];
    if (!mapping) return false;

    const data = event.data ?? {};
    const broadcastId = str(data.broadcast_id);
    const tag = str(record(data.tags)?.category);
    const category = tag
        ? (KNOWN_CATEGORIES as readonly string[]).includes(tag) ? tag : 'unknown'
        : broadcastId ? 'broadcast' : 'unknown';

    const fields: Record<string, string> = { category };
    const resendId = str(data.email_id);
    if (resendId) fields.resendId = resendId;
    if (broadcastId) fields.broadcastId = broadcastId;
    const bounce = record(data.bounce);
    const bounceType = str(bounce?.type);
    if (bounceType) fields.bounceType = bounceType;
    const bounceSubType = str(bounce?.subType);
    if (bounceSubType) fields.bounceSubType = bounceSubType;

    logEvent(mapping.level, mapping.name, fields);
    return true;
}
