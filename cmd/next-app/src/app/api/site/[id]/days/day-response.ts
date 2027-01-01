import { NextResponse } from 'next/server';
import { setRequestMetrics } from '@/lib/observability';

/** Count the actual UTF-8 body once, including error responses. */
export function dayResponse(cacheControl: string) {
    return function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
        const text = JSON.stringify(body);
        setRequestMetrics({ responseBytes: Buffer.byteLength(text) });
        return new NextResponse(text, {
            status, headers: { 'Content-Type': 'application/json', 'Cache-Control': cacheControl, ...headers },
        });
    };
}
