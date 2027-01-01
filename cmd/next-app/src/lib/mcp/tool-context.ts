import type { OAuthAccessContext, OAuthScope } from '@/lib/oauth/types';
import type { z } from 'zod';

export interface McpToolResult {
    [key: string]: unknown;
    content: Array<{ type: 'text'; text: string }>;
    isError?: boolean;
}

/**
 * A successful tool result, parsed through the tool's output schema: fields the
 * schema does not declare are dropped (clients reject them, as the published
 * schema forbids extra properties), and a wrong type throws instead of shipping.
 * Sent as `structuredContent` and as JSON text for clients that only read `content`.
 */
export function structuredResult<S extends z.ZodObject>(schema: S, data: z.input<S>): McpToolResult {
    const parsed = schema.parse(data);
    return {
        content: [{ type: 'text', text: JSON.stringify(parsed) }],
        structuredContent: parsed,
    };
}

export function errorResult(message: string): McpToolResult {
    return {
        content: [{ type: 'text', text: message }],
        isError: true,
    };
}

export function hasScope(ctx: OAuthAccessContext, scope: OAuthScope): boolean {
    return ctx.scopes.includes(scope);
}

export function resolveTargetSiteId(
    ctx: OAuthAccessContext,
    requestedSiteId?: string,
): { ok: true; siteId: string } | { ok: false; error: string } {
    if (requestedSiteId) {
        if (ctx.authorizedSiteIds.includes(requestedSiteId)) {
            return { ok: true, siteId: requestedSiteId };
        }
        return {
            ok: false,
            error: `site_not_authorized: ${requestedSiteId} is not authorized for this connection.`,
        };
    }
    if (ctx.authorizedSiteIds.length === 1) {
        return { ok: true, siteId: ctx.authorizedSiteIds[0] };
    }
    if (ctx.authorizedSiteIds.length === 0) {
        return { ok: false, error: 'No authorized homes available for this connection.' };
    }
    return {
        ok: false,
        error: 'Multiple homes are authorized. Call list_homes first and pass site_id.',
    };
}

export function resolveToolSite(ctx: OAuthAccessContext, requested: string | undefined, scope: OAuthScope) {
    if (!hasScope(ctx, scope)) return { ok: false as const, error: `insufficient_scope: requires ${scope}` };
    return resolveTargetSiteId(ctx, requested);
}
