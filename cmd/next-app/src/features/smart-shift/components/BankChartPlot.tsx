import { PLOT_LEFT, PLOT_RIGHT, SVG_WIDTH, type BankChartModel } from '../presentation/bank-chart-model';

interface Props {
    model: BankChartModel;
    label: string;
    onSelectBar: (periodKey: string) => void;
    onSelectSlot: () => void;
}

export function BankChartPlot({ model, label, onSelectBar, onSelectSlot }: Props) {
    const { columns, barWidth, zeroY, nameLabelY, svgHeight } = model;
    return (
        <svg
            viewBox={`0 0 ${SVG_WIDTH} ${svgHeight}`}
            role="img"
            aria-label={label}
            className="mx-auto block h-auto w-full max-w-[640px] select-none"
        >
            {/* Net zero dashed reference line at exact zeroY */}
            <text
                x={PLOT_LEFT - 8}
                y={zeroY + 4}
                textAnchor="end"
                className="fill-slate-500 text-[11px] font-medium dark:fill-slate-400"
            >
                Net zero
            </text>
            <line
                x1={PLOT_LEFT}
                x2={PLOT_RIGHT}
                y1={zeroY}
                y2={zeroY}
                stroke="currentColor"
                strokeOpacity={0.35}
                strokeDasharray="4 4"
                strokeWidth={1.25}
            />

            {columns.map(({ bar, state, isTapped, cx, barX, baseTop, blockTop, baseHeight, blockHeight, torn, slot, totalLabelY }) => {
                return (
                    <g
                        key={bar.periodKey}
                        className="cursor-pointer"
                        onClick={() => onSelectBar(bar.periodKey)}
                    >
                        {/* Baseline bank (torn stump + parallel diagonal stub, or continuous bar) */}
                        {torn ? (
                            <>
                                <path
                                    d={torn.stump}
                                    className={
                                        isTapped
                                            ? 'fill-slate-300 dark:fill-slate-600'
                                            : 'fill-slate-200 dark:fill-slate-700'
                                    }
                                />
                                {baseHeight > 0 ? (
                                    <path
                                        d={torn.stub}
                                        className={
                                            isTapped
                                                ? 'fill-slate-300 dark:fill-slate-600'
                                                : 'fill-slate-200 dark:fill-slate-700'
                                        }
                                    />
                                ) : null}
                            </>
                        ) : baseHeight > 0 ? (
                            <rect
                                x={barX}
                                y={baseTop}
                                width={barWidth}
                                height={baseHeight}
                                rx={4}
                                className={
                                    isTapped
                                        ? 'fill-slate-300 stroke-blue-500 stroke-2 dark:fill-slate-600'
                                        : 'fill-slate-200 dark:fill-slate-700'
                                }
                            />
                        ) : null}

                        {/* Stacked run block */}
                        {blockHeight > 0 ? (
                            <g>
                                <rect
                                    x={barX}
                                    y={blockTop}
                                    width={barWidth}
                                    height={blockHeight}
                                    rx={4}
                                    className={
                                        state.badge === 'priciest'
                                            ? 'fill-amber-500 dark:fill-amber-400'
                                            : 'fill-blue-600 dark:fill-blue-500'
                                    }
                                />
                                {state.runLabel && blockHeight >= 20 ? (
                                    <text
                                        x={cx}
                                        y={blockTop + blockHeight / 2 + 4}
                                        textAnchor="middle"
                                        className="fill-white text-[12px] font-semibold tabular-nums"
                                    >
                                        {state.runLabel}
                                    </text>
                                ) : null}
                            </g>
                        ) : null}

                        {/* Clickable Save $X slot when viewing Now */}
                        {slot ? (
                            <g
                                className="cursor-pointer"
                                onClick={e => {
                                    e.stopPropagation();
                                    onSelectSlot();
                                }}
                            >
                                <rect
                                    x={barX}
                                    y={slot.top}
                                    width={barWidth}
                                    height={slot.height}
                                    rx={4}
                                    className="fill-emerald-500/15 stroke-emerald-600 dark:fill-emerald-400/15 dark:stroke-emerald-400"
                                    strokeDasharray="4 3"
                                    strokeWidth={1.5}
                                />
                                <text
                                    x={cx}
                                    y={slot.labelY}
                                    textAnchor="middle"
                                    className="fill-emerald-700 text-[11px] font-semibold tabular-nums dark:fill-emerald-300"
                                >
                                    {slot.label}
                                </text>
                            </g>
                        ) : null}

                        {/* Total label above the bar */}
                        <text
                            x={cx}
                            y={totalLabelY}
                            textAnchor="middle"
                            className="fill-slate-600 text-[12px] font-medium tabular-nums dark:fill-slate-300"
                        >
                            {state.total}
                        </text>

                        {/* Period label cleanly below plot */}
                        <text
                            x={cx}
                            y={nameLabelY}
                            textAnchor="middle"
                            className="fill-slate-800 text-[12px] font-medium dark:fill-slate-200"
                        >
                            {bar.name}
                        </text>
                        <text
                            x={cx}
                            y={nameLabelY + 14}
                            textAnchor="middle"
                            className="fill-slate-500 text-[10px] tabular-nums dark:fill-slate-400"
                        >
                            {bar.rate}
                        </text>
                    </g>
                );
            })}
        </svg>
    );
}
