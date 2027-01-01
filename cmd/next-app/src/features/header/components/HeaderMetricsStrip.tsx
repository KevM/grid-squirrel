import type { SiteLiveView } from '@/features/site-state/contracts/live-header';
import { MiniSparkline } from '@/components/ui/MiniSparkline';
import { BatteryStatusGlyph } from '@/components/ui/BatteryStatusGlyph';
import { LoadHeadroomGlyph } from '@/components/ui/LoadHeadroomGlyph';
import type { HeaderMetricsModel } from '../presentation/header-metrics';
import { SolarIcon, GridIcon, LoadIcon, BatteryActivityGlyph } from './PowerIcons';

export function LiveStateIndicator({
    tone,
    label,
    isExpanded
}: {
    tone: 'live' | 'loading' | 'error';
    label: string;
    isExpanded?: boolean;
}) {
    const toneClass =
        tone === 'live'
            ? 'bg-green-500 dark:bg-green-400'
            : tone === 'loading'
                ? 'bg-blue-500 dark:bg-blue-400'
                : 'bg-red-500 dark:bg-red-400';

    return (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-white/70 px-0.5 py-0.5 @min-[19rem]/live:px-2 text-[11px] font-medium uppercase tracking-wide text-gray-600 dark:bg-slate-800/80 dark:text-gray-300 shrink-0">
            <span className={`h-1.5 w-1.5 rounded-full ${toneClass}`} aria-hidden="true" />
            <span className={isExpanded ? 'inline' : 'hidden @min-[26rem]/live:inline'}>{label}</span>
        </span>
    );
}

const channels = [
    { key: 'solar', label: 'Solar', Icon: SolarIcon, icon: 'text-amber-500 dark:text-amber-400',
        value: 'text-amber-800 dark:text-amber-300', stroke: 'text-amber-600 dark:text-amber-300' },
    { key: 'load', label: 'Home', Icon: LoadIcon, icon: 'text-blue-500 dark:text-blue-400',
        value: 'text-blue-700 dark:text-blue-300', stroke: 'text-blue-600 dark:text-blue-300' },
    { key: 'grid', label: 'Grid', Icon: GridIcon, icon: 'text-gray-600 dark:text-gray-400',
        value: 'text-gray-900 dark:text-gray-100 flex items-center', stroke: 'text-gray-900 dark:text-gray-100' },
] as const;

export function HeaderMetricsStrip({ model, sparklines, sparklineScales, loadHeadroom, isExpanded }:
    Pick<SiteLiveView, 'sparklines' | 'sparklineScales' | 'loadHeadroom'> & {
        model: HeaderMetricsModel;
        isExpanded: boolean;
    }) {
    const batteryPercentage = model.batteryPercentage;
    const batteryValueClassName = batteryPercentage === null ? 'text-gray-700 dark:text-gray-300'
        : batteryPercentage >= 80 ? 'text-green-800 dark:text-green-300'
        : batteryPercentage >= 40 ? 'text-green-800 dark:text-green-400'
        : 'text-green-900 dark:text-green-500';

    return (
        <div className={`flex flex-wrap justify-center ${isExpanded ? 'lg:justify-start gap-y-1.5 gap-x-2 md:gap-x-3 text-sm' : 'text-xs @min-[17rem]/live:text-sm gap-x-0.5 @min-[15rem]/live:gap-x-1 gap-y-1 @min-[19rem]/live:gap-x-2 @min-[26rem]/live:gap-x-3'} items-center flex-1 min-w-0 group`}>
            <LiveStateIndicator tone="live" label="Live" isExpanded={isExpanded} />

            {/* Battery - hidden below sm, percentage hidden below md */}
            <div className={`${isExpanded ? 'inline-flex' : 'hidden @min-[26rem]/live:inline-flex'} items-center gap-1 shrink-0`}>
                <span className="inline-flex items-center gap-0.5 leading-none">
                    {batteryPercentage !== null ? (
                        <BatteryStatusGlyph
                            percentage={batteryPercentage}
                            className="block h-3.5 w-[1.55rem]"
                        />
                    ) : null}
                    {model.batteryActivity !== 'idle' ? (
                        <BatteryActivityGlyph status={model.batteryActivity} />
                    ) : null}
                </span>
                <span className={`text-xs font-semibold tabular-nums ${batteryValueClassName}`}>
                    {batteryPercentage !== null ? `${Math.round(batteryPercentage)}%` : (
                        <>
                            <span aria-hidden="true">--%</span>
                            <span className="sr-only">Battery charge unknown</span>
                        </>
                    )}
                </span>
            </div>

            {channels.map(({ key, label, Icon, icon, value, stroke }) => (
                <div key={key} className="flex items-center gap-0.5 md:gap-1 shrink-0">
                    <span className={`${icon} shrink-0`}><Icon /></span>
                    <span className={`${isExpanded ? 'inline' : 'hidden @min-[36rem]/live:inline'} text-[10px] font-semibold uppercase tracking-wider text-gray-600 dark:text-gray-400 mr-0.5`}>
                        {label}
                    </span>
                    <span className={`font-semibold tabular-nums ${value}`}>
                        {model[`${key}Formatted`]}
                        {key === 'grid' && model.gridDirection !== 'none' && (
                            <span className="ml-0.5 font-sans font-bold text-xs" role="img" aria-label={model.gridDirection === 'import' ? 'Grid Import' : 'Grid Export'}>
                                <span aria-hidden="true">{model.gridDirection === 'import' ? '↓' : '↑'}</span>
                            </span>
                        )}
                    </span>
                    <span className={`${isExpanded ? 'inline-flex' : 'hidden @min-[44rem]/live:inline-flex'} items-center ml-1 shrink-0`}>
                        <MiniSparkline
                            series={sparklines[key]}
                            yMin={sparklineScales[key].minWatts}
                            yMax={sparklineScales[key].maxWatts}
                            className="h-3 w-8 shrink-0"
                            strokeClassName={stroke}
                            includeZero={key === 'grid'}
                            positiveStrokeClassName={key === 'grid' ? stroke : undefined}
                            negativeStrokeClassName={key === 'grid' ? 'text-gray-400 dark:text-gray-500' : undefined}
                        />
                    </span>
                </div>
            ))}

            {/* Shared unit */}
            <span className="text-[11px] font-medium text-gray-600 dark:text-gray-400 shrink-0 select-none">
                kW
            </span>

            <LoadHeadroomGlyph headroom={loadHeadroom} />

            {/* View detail link affordance */}
            <span className={`items-center gap-1 text-[11px] font-semibold text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/40 rounded-full border hover:bg-blue-100 dark:hover:bg-blue-900/70 hover:text-blue-700 dark:hover:text-blue-300 shrink-0 min-w-0 whitespace-nowrap transition-all duration-300 ease-in-out view-details-pill ${
                isExpanded
                    ? 'inline-flex w-24 px-2 border-blue-100 dark:border-blue-900/50 ml-1.5'
                    : 'opacity-0 w-0 px-0 border-transparent ml-0 overflow-hidden hidden @min-[51rem]/live:inline-flex lg:group-hover:opacity-100 lg:group-hover:w-24 lg:group-hover:px-2 lg:group-hover:border-blue-100 dark:lg:group-hover:border-blue-900/50 lg:group-hover:ml-1.5'
            }`}>
                <span>View details</span>
                <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor" className="w-3 h-3">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                </svg>
            </span>
        </div>
    );
}
