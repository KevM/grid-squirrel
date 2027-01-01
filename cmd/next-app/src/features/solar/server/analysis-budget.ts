/** Decides whether another unit of work fits in this invocation. */
export interface WorkBudget {
    /** May work estimated to take `estimateMs` start now? */
    allows(estimateMs: number): boolean;
    /** Work must make progress: true once if nothing has been done for this phase yet and time is not short. */
    mustProgress(): boolean;
}

/**
 * New work starts only if its estimate ends within this many ms of the invocation's start.
 * `SOLAR_ANALYSIS_WORK_BUDGET_MS` overrides it (tests force checkpoints with it).
 */
function workBudgetMs(): number {
    const value = Number(process.env.SOLAR_ANALYSIS_WORK_BUDGET_MS);
    return Number.isFinite(value) && value > 0 ? value : 25_000;
}
/** A phase that has done nothing yet may still price one Savings cycle until this long after the budget. */
const FORCED_PROGRESS_GRACE_MS = 7_000;

/** The invocation's work budget; each phase gets its own forced-progress allowance. */
export class RefreshBudget {
    private worked = false;
    private readonly budgetMs = workBudgetMs();

    constructor(private readonly started: number) {}

    elapsed(): number {
        return performance.now() - this.started;
    }

    phase(): WorkBudget {
        let progressed = false;
        return {
            allows: (estimateMs: number) => {
                const ok = !this.worked || this.elapsed() + estimateMs <= this.budgetMs;
                if (ok) { this.worked = true; progressed = true; }
                return ok;
            },
            mustProgress: () => {
                if (progressed || this.elapsed() >= this.budgetMs + FORCED_PROGRESS_GRACE_MS) return false;
                this.worked = true;
                progressed = true;
                return true;
            },
        };
    }
}
