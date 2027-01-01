'use client';

import { useRouter } from 'next/navigation';
import Link from 'next/link';
import React, { useId, useRef, useState } from 'react';
import { DateNavigator, DateNavigatorButton, DateNavigatorContent, DateNavigatorLabel } from '@/components/ui/DateNavigator';
import { Button } from '@/components/ui/Button';
import { DateField } from '@/components/ui/DateField';
import { todayDateStrInTimeZone } from '@/lib/format-utils';
import { Label } from '@/components/ui/Form';
import { useDeferredCommit } from '@/lib/use-deferred-commit';

interface BillDateNavProps {
    siteId: string;
    timeZone: string;
    billingDay: number;
    prevDateStr: string;
    nextDateStr: string;
    isCurrentPeriod: boolean;
    dateRangeLabel: string;
    currentMonthVal: string;
    fullBillDateStr: string;
    isCustomRange?: boolean;
    customStart?: string;
    customEnd?: string;
}

export function BillDateNav({
    siteId,
    timeZone,
    billingDay,
    prevDateStr,
    nextDateStr,
    isCurrentPeriod,
    dateRangeLabel,
    currentMonthVal,
    fullBillDateStr,
    isCustomRange = false,
    customStart = '',
    customEnd = ''
}: BillDateNavProps) {
    const router = useRouter();
    const [showCustomPicker, setShowCustomPicker] = useState(false);
    const [startDate, setStartDate] = useState(customStart);
    const [endDate, setEndDate] = useState(customEnd);
    const id = useId();
    const pickerId = `${id}-picker`;
    const anchorName = `--bill-date-${id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const pickerRef = useRef<HTMLDialogElement>(null);

    const closePicker = () => {
        const picker = pickerRef.current;
        if (picker && typeof picker.hidePopover === 'function') {
            try {
                if (picker.matches(':popover-open')) picker.hidePopover();
            } catch {
                // Ignore if already closed or unsupported in test DOM.
            }
        }
        setShowCustomPicker(false);
    };

    const togglePicker = () => {
        const picker = pickerRef.current;
        if (picker && typeof picker.togglePopover === 'function') {
            picker.togglePopover();
        } else {
            setShowCustomPicker((prev) => !prev);
        }
    };

    // Sync state with props if they change (e.g. navigation).
    // Uses the React-documented render-phase pattern instead of useEffect:
    // https://react.dev/reference/react/useState#storing-information-from-previous-renders
    const [syncedProps, setSyncedProps] = useState({ start: customStart, end: customEnd, range: isCustomRange });
    if (
        syncedProps.start !== customStart ||
        syncedProps.end !== customEnd ||
        syncedProps.range !== isCustomRange
    ) {
        setSyncedProps({ start: customStart, end: customEnd, range: isCustomRange });
        if (isCustomRange) {
            setStartDate(customStart);
            setEndDate(customEnd);
        }
    }

    const monthField = useDeferredCommit(currentMonthVal, (value) => {
        // value is YYYY-MM; the cycle starts on the billing day.
        const [year, month] = value.split('-');
        const targetDate = `${year}-${month}-${String(billingDay).padStart(2, '0')}`;
        router.push(`/site/${siteId}/usage?date=${targetDate}`);
    });

    const year = todayDateStrInTimeZone(timeZone).slice(0, 4);
    const canApply = !!startDate && !!endDate && startDate <= endDate;
    const applyCustomRange = (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (canApply) {
            router.push(`/site/${siteId}/usage?start=${startDate}&end=${endDate}`);
            closePicker();
        }
    };

    const clearCustomRange = () => {
        // Go to default view (no params)
        router.push(`/site/${siteId}/usage`);
        closePicker();
    };

    // Calculate current month value for the input (YYYY-MM based on start date)
    // const currentMonthVal = ... (Passed in prop now)

    const now = new Date();

    return (
        <div className="relative flex min-w-0 items-center gap-1 sm:gap-2">
            {/* Centered Date Navigation Pill */}
            <DateNavigator isCustom={isCustomRange} className="min-w-0 max-sm:shrink">
                {!isCustomRange && (
                    <DateNavigatorButton href={`/site/${siteId}/usage?date=${prevDateStr}`} direction="prev" />
                )}

                <DateNavigatorContent className="max-sm:min-w-0">
                    <DateNavigatorLabel
                        // In month view the select over this label is the control.
                        onClick={isCustomRange || showCustomPicker ? togglePicker : undefined}
                        isCustom={isCustomRange}
                    >
                        {dateRangeLabel}
                    </DateNavigatorLabel>

                    {/* Month Picker Overlay (Standard Mode Only) */}
                    {!isCustomRange && !showCustomPicker && (
                        <select
                            aria-label="Billing month"
                            className="absolute inset-0 w-full h-full cursor-pointer z-10 appearance-none rounded bg-bg-base text-center text-sm text-foreground opacity-0 focus-visible:opacity-100"
                            title="Press Enter to load the month"
                            aria-describedby={`${id}-month-hint`}
                            {...monthField}
                        >
                            {Array.from({ length: 24 }).map((_, i) => {
                                const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
                                const val = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
                                return (
                                    <option key={val} value={val}>
                                        {d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
                                    </option>
                                );
                            })}
                        </select>
                    )}
                    <span id={`${id}-month-hint`} className="sr-only">Press Enter to load the month</span>
                </DateNavigatorContent>

                {!isCustomRange && (
                    <DateNavigatorButton
                        href={isCurrentPeriod ? undefined : `/site/${siteId}/usage?date=${nextDateStr}`}
                        direction="next"
                        disabled={isCurrentPeriod}
                    />
                )}
            </DateNavigator>

            {/* Separator */}
            <div className="w-px h-8 bg-slate-200 dark:bg-slate-800 mx-1 hidden shrink-0 sm:block"></div>

            {/* Action Buttons */}
            <div className='shrink-0 flex items-center'>
                <Button
                    type="button"
                    popoverTarget={pickerId}
                    aria-label="Custom Date Range"
                    aria-expanded={showCustomPicker}
                    aria-controls={pickerId}
                    appearance="glyph"
                    size="md"
                    style={{ anchorName } as React.CSSProperties}
                    className={isCustomRange ? 'text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/30' : ''}
                    title="Custom Date Range"
                >
                    <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                        <line x1="16" y1="2" x2="16" y2="6" />
                        <line x1="8" y1="2" x2="8" y2="6" />
                        <line x1="3" y1="10" x2="21" y2="10" />
                    </svg>
                </Button>

                {/* Custom Picker Popover (native top-layer <dialog popover="auto">) */}
                <dialog
                    id={pickerId}
                    ref={pickerRef}
                    popover="auto"
                    aria-labelledby={`${id}-title`}
                    style={{ positionAnchor: anchorName } as React.CSSProperties}
                    onToggle={(event) => {
                        const isOpen = (event.nativeEvent as ToggleEvent).newState === 'open';
                        setShowCustomPicker(isOpen);
                        if (isOpen) pickerRef.current?.querySelector<HTMLInputElement>('input:enabled')?.focus();
                    }}
                    className="bill-date-popover p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg shadow-xl w-[300px] text-left text-foreground"
                >
                    <h4 id={`${id}-title`} className="font-semibold mb-3 text-sm text-slate-900 dark:text-slate-100">Select Date Range</h4>
                    <p className="mb-2 text-xs text-gray-700 dark:text-gray-300">MM/DD uses {year}. You can also enter a two- or four-digit year.</p>
                    <form className="space-y-3" onSubmit={applyCustomRange}>
                        <div>
                            <Label htmlFor={`${id}-start`} className="block text-xs text-slate-500 dark:text-gray-400 mb-1">Start Date</Label>
                            <DateField
                                id={`${id}-start`}
                                label="Choose start date"
                                required
                                year={year}
                                value={startDate}
                                onCommit={setStartDate}
                            />
                        </div>
                        {/* Keep Apply under the pointer when a corrected start clears the range error on blur. */}
                        <div className="min-h-[5.25rem]">
                            <Label htmlFor={`${id}-end`} className="block text-xs text-slate-500 dark:text-gray-400 mb-1">End Date</Label>
                            <DateField
                                id={`${id}-end`}
                                label="Choose end date"
                                required
                                year={year}
                                min={startDate || undefined}
                                value={endDate}
                                onCommit={setEndDate}
                            />
                        </div>
                        <div className="flex gap-2 pt-2">
                            <Button
                                type="submit"
                                className="flex-1"
                            >
                                Apply
                            </Button>
                            {isCustomRange && (
                                <Button
                                    type="button"
                                    onClick={clearCustomRange}
                                    variant="secondary"
                                    className="flex-1"
                                >
                                    Reset
                                </Button>
                            )}
                            {!isCustomRange && (
                                <Button
                                    type="button"
                                    onClick={closePicker}
                                    variant="outline"
                                    className="flex-1"
                                >
                                    Cancel
                                </Button>
                            )}
                        </div>
                    </form>
                </dialog>

                <Link
                    tabIndex={0}
                    href={`/site/${siteId}/usage?date=${fullBillDateStr}`}
                    title="View Full Bill (Current Cycle)"
                    aria-label="View Full Bill (Current Cycle)"
                >
                    <Button appearance="glyph" size="md" renderAs="span">
                        <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z" />
                            <path d="M16 8h-6" />
                            <path d="M16 12h-6" />
                            <path d="M10 16h-6" />
                        </svg>
                    </Button>
                </Link>

            </div>
        </div>
    );
}
