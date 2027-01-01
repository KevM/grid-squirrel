import { afterEach, expect, it, vi } from 'vitest';
import { RefreshBudget } from './analysis-budget';

afterEach(() => vi.unstubAllEnvs());

function budgetAt(elapsed: number) {
    vi.stubEnv('SOLAR_ANALYSIS_WORK_BUDGET_MS', '1000');
    const budget = new RefreshBudget(0);
    vi.spyOn(budget, 'elapsed').mockReturnValue(elapsed);
    return budget;
}

it('shares the first unconditional start across health and savings', () => {
    const budget = budgetAt(900);
    expect(budget.phase().allows(15000)).toBe(true);
    const savings = budget.phase();
    expect(savings.allows(101)).toBe(false);
    expect(savings.allows(100)).toBe(true);
    expect(savings.mustProgress()).toBe(false);
});

it('allows one forced start for a phase that has not progressed', () => {
    const budget = budgetAt(7999);
    const health = budget.phase();
    expect(health.allows(15000)).toBe(true);
    expect(health.mustProgress()).toBe(false);
    const savings = budget.phase();
    expect(savings.mustProgress()).toBe(true);
    expect(savings.mustProgress()).toBe(false);
});

it('stops forced work at the grace deadline', () => {
    expect(budgetAt(8000).phase().mustProgress()).toBe(false);
});
