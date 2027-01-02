import { PlanCard, ReferenceRow } from './RatePlanDetails';
import { Fragment } from 'react';
import type { SiteTariffsTimelineResponse, TariffPeriodDTO } from '@/features/rate-plans/contracts/tariff-contract';
import { timelineGaps, type TimelineGap } from '@/features/rate-plans/domain/rate-plan-dates';
import { FIXED_COMPARISON_FOOTER, RESTORE_ACTION_TITLE, canRestoreTesla, rangeLabel } from '@/features/rate-plans/presentation/rate-plan-presentation';
import { Button } from '@/components/ui/Button';
import { type RatePlanEditorIntent } from './RatePlanChangeDialog';

function GapRow({ gap, text, onFill }: { gap: TimelineGap; text: string; onFill: () => void }) {
  const range = gap.from ? rangeLabel(gap.from, gap.to) : null;
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-dashed border-gray-300 dark:border-slate-700 bg-gray-50/70 dark:bg-slate-900/40 px-4 py-2 text-xs text-gray-700 dark:text-gray-300 sm:flex-row sm:items-center sm:justify-between">
      <span>{range ? `${range} · ${text}` : text}</span>
      <Button size="sm" variant="outline" onClick={onFill} aria-label={range ? `Fill gap, ${range}` : 'Fill gap'}>
        Fill Gap
      </Button>
    </div>
  );
}

interface RatePlanPeriodsProps {
  timeline: SiteTariffsTimelineResponse | null;
  today: string;
  currency: string;
  openEditor: (intent: RatePlanEditorIntent) => void;
}

export function RatePlanPeriods({ timeline, today, currency, openEditor }: RatePlanPeriodsProps) {
  const periods = timeline?.periods ?? [];
  const referencePeriods = timeline?.referencePeriods ?? [];

  function renderPeriods(scope: 'actual' | 'reference', rows: TariffPeriodDTO[]) {
    const gaps = timelineGaps(rows, today);
    const reference = scope === 'reference';
    function renderGap(key: number | null) {
      const gap = gaps.get(key);
      if (!gap) return null;
      const text = reference ? 'No fixed comparison yet'
        : key === null ? 'No plan of its own · Uses nearest prior plan' : 'Uses nearest prior plan';
      const control = <GapRow gap={gap} text={text} onFill={() => openEditor({ kind: 'fill_gap', scope, gap })} />;
      return reference && rows.length > 0 ? <li>{control}</li> : control;
    }

    return (
      <>
        {renderGap(null)}
        {rows.map(period => (
          <Fragment key={period.periodId}>
            {reference ? <ReferenceRow period={period} currency={currency} /> : (
              <PlanCard
                period={period}
                currency={currency}
                action={timeline && canRestoreTesla(period, timeline) ? (
                  <Button size="sm" variant="outline" onClick={() => openEditor({ kind: 'restore', period })} aria-label={`${RESTORE_ACTION_TITLE} for ${period.name}`}>
                    {RESTORE_ACTION_TITLE}
                  </Button>
                ) : undefined}
              />
            )}
            {renderGap(period.periodId)}
          </Fragment>
        ))}
      </>
    );
  }

  return (
    <>
      <section aria-labelledby="your-rate-plan-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="your-rate-plan-heading" className="text-base font-semibold text-gray-900 dark:text-white">Your rate plan</h3>
          {timeline && (
            <Button size="sm" onClick={() => openEditor({ kind: 'change', scope: 'actual' })} aria-label="Change Plan for your rate plan">
              Change Plan
            </Button>
          )}
        </div>
        {periods.length === 0 ? (
          <p className="text-gray-500 dark:text-gray-400">
            No rate plan found for this site yet. Check Tesla, or choose Change Plan to add one.
          </p>
        ) : (
          <div className="space-y-6">{renderPeriods('actual', periods)}</div>
        )}
      </section>

      {timeline && (
        <section aria-labelledby="fixed-comparison-heading" className="space-y-3 border-t border-gray-100 pt-6 dark:border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id="fixed-comparison-heading" className="text-base font-semibold text-gray-900 dark:text-white">Fixed comparison plan</h3>
            <Button size="sm" variant="outline" onClick={() => openEditor({ kind: 'change', scope: 'reference' })} aria-label="Change Plan for the fixed comparison plan">
              Change Plan
            </Button>
          </div>
          <p className="text-xs text-gray-700 dark:text-gray-300">{FIXED_COMPARISON_FOOTER}</p>
          {referencePeriods.length === 0
            ? renderPeriods('reference', referencePeriods)
            : <ul className="space-y-3">{renderPeriods('reference', referencePeriods)}</ul>}
        </section>
      )}
    </>
  );
}
