import { AsyncLocalStorage } from 'node:async_hooks';
import type { SiteWithTariffs } from './db';

export interface RequestContext {
    siteCache: Map<string, SiteWithTariffs>;
    memoized?: Map<symbol, unknown>;
}

const requestContextStorage = new AsyncLocalStorage<RequestContext>();

/**
 * Returns the current request's context. If called outside of `withRequestContext`,
 * returns a throwaway context with a fresh Map (writes are not persisted).
 */
export function getRequestContext(): RequestContext {
    const ctx = requestContextStorage.getStore();
    if (ctx) return ctx;
    return { siteCache: new Map() };
}

/**
 * Memoizes an async loader for the lifetime of the active `RequestContext`.
 * Outside a request context (for example in unit tests that mutate mocks between
 * calls), executes `loader` directly without caching.
 */
export function memoizeInRequestContext<T>(key: symbol, loader: () => Promise<T>): Promise<T> {
    const ctx = requestContextStorage.getStore();
    if (!ctx) return loader();
    let memo = ctx.memoized;
    if (!memo) {
        memo = new Map();
        ctx.memoized = memo;
    }
    if (memo.has(key)) {
        return memo.get(key) as Promise<T>;
    }
    const promise = loader().catch(error => {
        if (memo.get(key) === promise) memo.delete(key);
        throw error;
    });
    memo.set(key, promise);
    return promise;
}

/**
 * Runs `fn` inside a fresh request context. Any nested `getRequestContext()`
 * calls (including across awaits) will see the same `siteCache` map.
 */
export async function withRequestContext<T>(fn: () => Promise<T>): Promise<T> {
    const ctx: RequestContext = { siteCache: new Map() };
    return requestContextStorage.run(ctx, fn);
}

/**
 * Runs `fn` inside the active request context if one exists, otherwise creates
 * a fresh one. Used by route wrappers so nested `withRequestContext` callers
 * and `observeRoute` share a single per-request cache.
 */
export async function ensureRequestContext<T>(fn: () => Promise<T>): Promise<T> {
    if (requestContextStorage.getStore()) return fn();
    return withRequestContext(fn);
}
