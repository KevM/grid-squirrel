'use client';

import { SectionCard } from '@/components/ui/SectionCard';
import type { SmartShiftChoiceID, SmartShiftVerdict } from '../presentation/presentation-model';
import { bankChartModel } from '../presentation/bank-chart-model';
import { BankChartPlot } from './BankChartPlot';

interface SmartShiftBankChartProps {
    verdict: SmartShiftVerdict;
    selectedChoice: SmartShiftChoiceID;
    tappedPeriodKey: string | null;
    usesSolar: boolean;
    solarAttribution: { label: string; url: string } | null;
    onSelectBar: (periodKey: string) => void;
    onSelectSlot: () => void;
}

export function SmartShiftBankChart({
    verdict,
    selectedChoice,
    tappedPeriodKey,
    usesSolar,
    solarAttribution,
    onSelectBar,
    onSelectSlot,
}: SmartShiftBankChartProps) {
    const model = bankChartModel(verdict, selectedChoice, tappedPeriodKey);
    const { columns, tappedExplanation } = model;

    return (
        <SectionCard>
            <div className="space-y-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div>
                        <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                            {verdict.chartTitle}
                        </h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400">{verdict.chartSubtitle}</p>
                    </div>
                    {verdict.slot && selectedChoice === 'now' ? (
                        <button tabIndex={0}
                            type="button"
                            onClick={onSelectSlot}
                            aria-label={verdict.slot.accessibilityLabel}
                            className="rounded-full border border-emerald-500/50 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-100 motion-reduce:transition-none dark:bg-emerald-950/40 dark:text-emerald-300"
                        >
                            {verdict.slot.label}
                        </button>
                    ) : null}
                </div>

                <div className="w-full overflow-x-auto">
                    <BankChartPlot
                        model={model}
                        label={`${verdict.chartTitle}. ${verdict.chartSubtitle}`}
                        onSelectBar={onSelectBar}
                        onSelectSlot={onSelectSlot}
                    />
                </div>

                {/* Keyboard-focusable period buttons */}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {columns.map(({ bar, state, isTapped: active }) => {
                        return (
                            <button tabIndex={0}
                                key={bar.periodKey}
                                type="button"
                                aria-pressed={active}
                                onClick={() => onSelectBar(bar.periodKey)}
                                className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition-colors motion-reduce:transition-none ${
                                    active
                                        ? 'border-blue-500 bg-blue-50/60 dark:border-blue-400 dark:bg-blue-950/30'
                                        : 'border-slate-200 bg-white hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/60'
                                }`}
                            >
                                <div>
                                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                                        {bar.name}
                                    </div>
                                    <div className="tabular-nums text-slate-500 dark:text-slate-400">
                                        {bar.rate}
                                    </div>
                                </div>
                                <div className="text-right">
                                    <div className="font-medium tabular-nums text-slate-800 dark:text-slate-200">
                                        {state.total}
                                    </div>
                                    {state.badgeLabel ? (
                                        <div
                                            className={`text-[11px] font-medium ${
                                                state.badge === 'cheapest'
                                                    ? 'text-emerald-700 dark:text-emerald-400'
                                                    : 'text-amber-700 dark:text-amber-400'
                                            }`}
                                        >
                                            {state.badgeLabel}
                                        </div>
                                    ) : null}
                                </div>
                            </button>
                        );
                    })}
                </div>

                {tappedExplanation ? (
                    <p
                        aria-live="polite"
                        className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700 dark:bg-slate-900/70 dark:text-slate-300"
                    >
                        {tappedExplanation}
                    </p>
                ) : null}

                {verdict.notes.length > 0 ? (
                    <ul className="space-y-1 text-xs text-slate-500 dark:text-slate-400">
                        {verdict.notes.map(note => (
                            <li key={note}>{note}</li>
                        ))}
                    </ul>
                ) : null}

                {usesSolar && solarAttribution ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                        <a tabIndex={0}
                            href={solarAttribution.url}
                            target="_blank"
                            rel="noreferrer"
                            className="underline hover:text-slate-700 dark:hover:text-slate-200"
                        >
                            {solarAttribution.label}
                        </a>
                    </p>
                ) : null}
            </div>
        </SectionCard>
    );
}
