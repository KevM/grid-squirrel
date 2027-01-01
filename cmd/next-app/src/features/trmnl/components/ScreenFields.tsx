import { Checkbox, Label, Select } from '@/components/ui/Form';
import { SectionCard } from '@/components/ui/SectionCard';
import type { TrmnlComponentConfig } from '../domain/trmnl-component-config';

type Toggle = Exclude<keyof TrmnlComponentConfig, 'batterySocMode'>;

export function ScreenFields({ config, onChange }: {
    config: TrmnlComponentConfig;
    onChange: (patch: Partial<TrmnlComponentConfig>) => void;
}) {
    function toggle(field: Toggle, label: string) {
        return (
            <Label className="flex items-start gap-2 text-sm font-normal text-gray-700 dark:text-gray-200 cursor-pointer">
                <Checkbox className="mt-0.5" checked={config[field]}
                    onChange={event => onChange({ [field]: event.target.checked })} />
                <span className="leading-tight">{label}</span>
            </Label>
        );
    }

    return (
        <SectionCard density="compact" title="Components" description="Choose what renders on this screen."
            className="bg-gray-50/60 dark:bg-slate-800/60 min-w-0">
            <div className="space-y-4">
                <fieldset className="space-y-2">
                    <legend className="mb-2 block text-xs font-medium text-gray-500 dark:text-gray-400">Live stats</legend>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-2 2xl:grid-cols-3 gap-3">
                        {toggle('showLiveGrid', 'Grid')}
                        {toggle('showLiveSolar', 'Solar')}
                        {toggle('showLiveBattery', 'Battery')}
                    </div>
                </fieldset>
                <fieldset className="space-y-2">
                    <legend className="mb-2 block text-xs font-medium text-gray-500 dark:text-gray-400">Charts and Tables</legend>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-2 2xl:grid-cols-3 gap-x-3 gap-y-4">
                        {toggle('showEnergyChart', 'Energy Usage Chart')}
                        <div className="space-y-1.5">
                            {toggle('showBatterySoc', 'Battery Level')}
                            <div className="pl-6">
                                <Select aria-label="Battery level style" value={config.batterySocMode}
                                    onChange={event => onChange({ batterySocMode: event.target.value === 'chart' ? 'chart' : 'glyph' })}
                                    className="h-8 text-xs py-0">
                                    <option value="glyph">Glyph</option>
                                    <option value="chart">Chart</option>
                                </Select>
                            </div>
                        </div>
                        {toggle('showEstimatedBill', 'Estimated Monthly Bill')}
                        {toggle('showLoadTiming', 'Smart Shift')}
                    </div>
                </fieldset>
            </div>
        </SectionCard>
    );
}
