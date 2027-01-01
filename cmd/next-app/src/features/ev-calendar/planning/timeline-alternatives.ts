import { createHash, createHmac } from 'node:crypto';
import type { PlannedChargeSessionDTO } from '../contracts/forecast';
import { getAuthSecret } from '@/lib/auth-secret';

export type Edit = { kind: 'skip'; sessionKey: string } | { kind: 'move'; sessionKey: string; gapKey: string };
export interface PreviewRequest {
    vehicleJobId: string;
    revision: string;
    token: string;
    sessionKey: string;
    edits: Edit[];
}

export function parseRequest(value: unknown): PreviewRequest | null {
    if (!value || typeof value !== 'object' || Object.keys(value).length !== 5) return null;
    const v = value as PreviewRequest;
    const key = (k: unknown) => typeof k === 'string' && /^charge-\d{1,2}$/.test(k);
    if (
        typeof v.vehicleJobId !== 'string' ||
        !v.vehicleJobId.trim() ||
        v.vehicleJobId.length > 128 ||
        typeof v.revision !== 'string' ||
        !/^[a-f0-9]{64}$/.test(v.revision) ||
        typeof v.token !== 'string' ||
        !/^\d{1,14}\.[a-f0-9]{64}$/.test(v.token) ||
        !key(v.sessionKey) ||
        !Array.isArray(v.edits) ||
        v.edits.length > 12
    )
        return null;
    const seen = new Set<string>();
    for (const e of v.edits) {
        if (!e || !key(e.sessionKey) || seen.has(e.sessionKey)) return null;
        if (
            e.kind === 'skip'
                ? Object.keys(e).length !== 2
                : e.kind !== 'move' ||
                  Object.keys(e).length !== 3 ||
                  typeof e.gapKey !== 'string' ||
                  !/^[a-f0-9]{24}$/.test(e.gapKey)
        )
            return null;
        seen.add(e.sessionKey);
    }
    return v;
}

export function ticket(revision: string, ms: number) {
    return (
        ms +
        '.' +
        createHmac('sha256', getAuthSecret())
            .update('ev-preview:' + revision + ':' + ms)
            .digest('hex')
    );
}

export function gaps(start: number, end: number, blocked: { startSec: number; endSec: number }[]) {
    const result: [number, number][] = [];
    let cursor = start;
    for (const interval of [...blocked].sort((a, b) => a.startSec - b.startSec)) {
        if (interval.startSec >= end) break;
        if (interval.startSec >= cursor + 300) result.push([cursor, interval.startSec]);
        cursor = Math.max(cursor, interval.endSec);
    }
    if (end >= cursor + 300) result.push([cursor, end]);
    return result;
}

export interface Scenario {
    sessions: { key: string; charge: PlannedChargeSessionDTO; gain: number }[];
    edits: Edit[];
    revision: string;
    cutoff: number;
    rateChanges: number[];
}

export function optionsFor(
    scenario: Scenario,
    index: number,
    now: number,
    blocked: { startSec: number; endSec: number }[],
) {
    const { key, charge } = scenario.sessions[index];
    const previous = scenario.sessions[index - 1]?.charge;
    const earliest = Math.max(now + 300, previous ? Date.parse(previous.endAt) / 1000 : 0);
    const deadline = Math.min(scenario.cutoff, Date.parse(charge.deadlineAt) / 1000);
    const home = gaps(earliest, deadline, blocked);
    // Keep the whole gap for charges spanning rates, plus each individual rate window.
    const periods = home.flatMap(([start, end]) => {
        const changes = scenario.rateChanges.filter((time) => time > start && time < end);
        if (!changes.length) return [];
        const bounds = [start, ...changes, end];
        return bounds.slice(1).flatMap((to, i) => (to - bounds[i] >= 300 ? [[bounds[i], to]] : []));
    });
    return [...home, ...periods].slice(0, 12).map(([start, end]) => ({
        start,
        end,
        gapKey: createHash('sha256').update([scenario.revision, key, start, end].join(':')).digest('hex').slice(0, 24),
    }));
}

export class Conflict extends Error {}
