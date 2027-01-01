import { expect, it } from 'vitest';
import { buildHouseholdPattern, toPlanningContextDTO } from './household-pattern';

it('keeps the original computation time and uses a supplied fallback only for invalid timestamps', () => {
    const now = new Date('2026-11-26T12:00:00Z');
    const empty = buildHouseholdPattern([], 'UTC', now);
    const computedAt = '2026-11-26T11:00:00.500Z';
    expect(toPlanningContextDTO({ pattern: empty, computedAt }, 'UTC', now)).toBeNull();
    const pattern = { ...empty, availability: 'available' as const };
    expect(toPlanningContextDTO({ pattern, computedAt }, 'UTC', now)?.asOf).toBe(now.getTime() / 1000 - 3600);
    expect(toPlanningContextDTO({ pattern, computedAt: '' }, 'UTC', now)?.asOf).toBe(now.getTime() / 1000);
});
