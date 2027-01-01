import { useId } from 'react';
import { Button } from '@/components/ui/Button';
import { CAR_CHARGE_STEP, MAXIMUM_CAR_CAPACITY_KWH, type CarChargingLevel } from '@/features/load-planning/domain/jobs';
import { JOB_SIZE_PRESETS } from '@/features/load-planning/domain/job-catalog';
import {
  CROSSOVER_MI_PER_KWH,
  formatEfficiency,
  EFFICIENCY_PRESETS,
  EFFICIENCY_UNITS,
  toMiPerKwh,
} from '@/features/load-planning/domain/efficiency-units';
import { displayEfficiency, type JobDraft } from '../domain/job-draft';

export function JobFields({ draft, change, focusEfficiency }: {
    draft: JobDraft;
    change: (patch: Partial<JobDraft>) => void;
    focusEfficiency: boolean;
}) {
    const fieldId = useId();
    const {
        kind, name, energyKwh, durationHours, size, capacityKwh, initialSoc, targetSoc, chargingLevel,
        efficiencyUnit, canonicalEfficiency, efficiencyInput, chargingEfficiencyPct, calendarTagsInput,
        isDefaultCalendarCar, comfortFloorPct, dailyBaselineMiles,
    } = draft;
    return (
        <>
            <div>
                <label htmlFor={`${fieldId}-name`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Job name
                </label>
                <input
                    id={`${fieldId}-name`}
                    type="text"
                    required
                    maxLength={120}
                    value={name}
                    onChange={e => change({ name: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
            </div>

            {kind === 'car' ? (
                <div className="space-y-3">
                    <div>
                        <label htmlFor={`${fieldId}-capacity`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                            Battery size (kWh)
                        </label>
                        <input
                            id={`${fieldId}-capacity`}
                            type="number"
                            required
                            min={1}
                            max={MAXIMUM_CAR_CAPACITY_KWH}
                            step="any"
                            value={capacityKwh}
                            onChange={e => change({ capacityKwh: e.target.value })}
                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                        />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label htmlFor={`${fieldId}-initial-soc`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                Charge now (%)
                            </label>
                            <input
                                id={`${fieldId}-initial-soc`}
                                type="number"
                                required
                                min={0}
                                max={100}
                                step={5}
                                value={initialSoc}
                                onChange={e => change({ initialSoc: e.target.value })}
                                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                            />
                        </div>
                        <div>
                            <label htmlFor={`${fieldId}-target-soc`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                Target charge (%)
                            </label>
                            <input
                                id={`${fieldId}-target-soc`}
                                type="number"
                                required
                                min={0}
                                max={100}
                                step={5}
                                value={targetSoc}
                                onChange={e => change({ targetSoc: e.target.value })}
                                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                            />
                        </div>
                    </div>
                    <div>
                        <label htmlFor={`${fieldId}-charging-level`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                            Charging level
                        </label>
                        <select
                            id={`${fieldId}-charging-level`}
                            value={chargingLevel}
                            onChange={e => change({ chargingLevel: e.target.value as CarChargingLevel })}
                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                        >
                            <option value="level1">Level 1 (120V)</option>
                            <option value="level2">Level 2 (240V)</option>
                        </select>
                    </div>

                    <div className="space-y-3 border-t border-slate-200 pt-3 dark:border-slate-800">
                        <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                            Calendar Driving Forecast
                        </p>

                        <div className="space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <label htmlFor={`${fieldId}-efficiency`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                    Driving efficiency
                                </label>
                                <div className="flex flex-wrap gap-1" role="group" aria-label="Efficiency unit">
                                    {EFFICIENCY_UNITS.map(u => (
                                        <Button
                                            key={u.unit}
                                            type="button"
                                            size="sm"
                                            variant={efficiencyUnit === u.unit ? 'primary' : 'outline'}
                                            aria-pressed={efficiencyUnit === u.unit}
                                            onClick={() => change(displayEfficiency(canonicalEfficiency, u.unit, efficiencyInput))}
                                        >
                                            {u.shortLabel}
                                        </Button>
                                    ))}
                                </div>
                            </div>
                            <input
                                id={`${fieldId}-efficiency`}
                                type="number"
                                min={0.1}
                                step="any"
                                autoFocus={focusEfficiency}
                                placeholder={`Estimated ${formatEfficiency(CROSSOVER_MI_PER_KWH, efficiencyUnit)}`}
                                value={efficiencyInput}
                                onChange={e => change({
                                    efficiencyInput: e.target.value,
                                    canonicalEfficiency: toMiPerKwh(Number(e.target.value), efficiencyUnit),
                                })}
                                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                            />
                            <div className="flex flex-wrap gap-1.5">
                                {EFFICIENCY_PRESETS.map(preset => (
                                    <Button
                                        key={preset.id}
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        onClick={() => change(displayEfficiency(preset.efficiencyMiPerKwh, efficiencyUnit, efficiencyInput))}
                                    >
                                        {preset.label} (~{formatEfficiency(preset.efficiencyMiPerKwh, efficiencyUnit)})
                                    </Button>
                                ))}
                            </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2">
                            <div>
                                <label htmlFor={`${fieldId}-charge-eff`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                    Charging eff. (%)
                                </label>
                                <input
                                    id={`${fieldId}-charge-eff`}
                                    type="number"
                                    min={50}
                                    max={100}
                                    step="any"
                                    value={chargingEfficiencyPct}
                                    onChange={e => change({ chargingEfficiencyPct: e.target.value })}
                                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                                />
                            </div>
                            <div>
                                <label htmlFor={`${fieldId}-comfort-floor`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                    Comfort floor (%)
                                </label>
                                <select
                                    id={`${fieldId}-comfort-floor`}
                                    value={comfortFloorPct}
                                    onChange={e => change({ comfortFloorPct: e.target.value })}
                                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                                >
                                    {Array.from({ length: 19 }, (_, idx) => idx * CAR_CHARGE_STEP).map(pct => (
                                        <option key={pct} value={String(pct)}>{pct}%</option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label htmlFor={`${fieldId}-baseline-miles`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                    Miles per day
                                </label>
                                <input
                                    id={`${fieldId}-baseline-miles`}
                                    type="number"
                                    min={0}
                                    max={500}
                                    step={1}
                                    value={dailyBaselineMiles}
                                    onChange={e => change({ dailyBaselineMiles: e.target.value })}
                                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                                />
                            </div>
                        </div>

                        <div>
                            <label htmlFor={`${fieldId}-tags`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                Calendar #tags
                            </label>
                            <input
                                id={`${fieldId}-tags`}
                                type="text"
                                placeholder="#ioniq5, #commute"
                                value={calendarTagsInput}
                                onChange={e => change({ calendarTagsInput: e.target.value })}
                                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                            />
                        </div>

                        <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                            <input
                                tabIndex={0}
                                type="checkbox"
                                checked={isDefaultCalendarCar}
                                onChange={e => change({ isDefaultCalendarCar: e.target.checked })}
                                className="h-4 w-4 rounded border-slate-300 accent-blue-600"
                            />
                            Default car for untagged calendar events
                        </label>
                    </div>
                </div>
            ) : (
                <div className="space-y-3">
                    {kind === 'custom' ? (
                        <div>
                            <span id={`${fieldId}-size`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                Job size
                            </span>
                            <div role="group" aria-labelledby={`${fieldId}-size`} className="mt-1.5 flex flex-wrap gap-2">
                                {JOB_SIZE_PRESETS.map(preset => (
                                    <Button
                                        key={preset.size}
                                        type="button"
                                        size="sm"
                                        variant={size === preset.size ? 'primary' : 'outline'}
                                        aria-pressed={size === preset.size}
                                        onClick={() => change({
                                            size: preset.size,
                                            energyKwh: String(preset.defaultEnergyKwh),
                                            durationHours: String(preset.defaultDurationHours),
                                        })}
                                    >
                                        {preset.title}
                                    </Button>
                                ))}
                                <Button
                                    type="button"
                                    size="sm"
                                    variant={size === null ? 'primary' : 'outline'}
                                    aria-pressed={size === null}
                                    onClick={() => change({ size: null })}
                                >
                                    Exact
                                </Button>
                            </div>
                        </div>
                    ) : null}

                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label htmlFor={`${fieldId}-energy`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                Energy (kWh)
                            </label>
                            <input
                                id={`${fieldId}-energy`}
                                type="number"
                                required
                                min={0.1}
                                step="any"
                                value={energyKwh}
                                onChange={e => change({ energyKwh: e.target.value })}
                                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                            />
                        </div>
                        <div>
                            <label htmlFor={`${fieldId}-duration`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                Duration (hours)
                            </label>
                            <input
                                id={`${fieldId}-duration`}
                                type="number"
                                required
                                min={0.1}
                                step="any"
                                value={durationHours}
                                onChange={e => change({ durationHours: e.target.value })}
                                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                            />
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}
