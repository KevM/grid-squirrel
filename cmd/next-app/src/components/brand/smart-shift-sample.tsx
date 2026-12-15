'use client';

import Image from 'next/image';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { SectionCard } from '@/components/ui/SectionCard';
import solarAcorn from '@/assets/brand/solar-acorn.svg';

interface SampleJob {
    label: string;
    start: string;
    saving: string;
    math: string;
}

/** Illustrative figures from the brand kit: 30¢ per kWh now against 10¢ from 10 PM. */
const JOBS: readonly SampleJob[] = [
    {
        label: 'Dishwasher',
        start: 'Start at 10 PM',
        saving: 'Save about $0.30',
        math: '1.5 kWh costs 45¢ now or 15¢ later.',
    },
    {
        label: 'EV charging',
        start: 'Plug in at 10 PM',
        saving: 'Save about $4.80',
        math: '24 kWh costs $7.20 now or $2.40 later.',
    },
];

const DEFAULT_JOB = 1;

/** The "Now or later?" Smart Shift sample on the About page. A fixed example, not live data. */
export function SmartShiftSample() {
    const [selected, setSelected] = useState(DEFAULT_JOB);
    const job = JOBS[selected];
    return (
        <SectionCard bodyClassName="grid items-center gap-6 sm:grid-cols-2">
            <div className="space-y-3">
                <p className="font-mono text-xs font-medium tracking-[0.08em] text-violet-800 uppercase dark:text-cyan-300">
                    Smart Shift · Sample day
                </p>
                <h2 className="text-3xl font-bold tracking-tight text-gray-900 dark:text-gray-100">Now or later?</h2>
                <p className="text-gray-700 dark:text-gray-300">
                    Compare starting now at 30¢ per kWh with waiting until 10 PM, when the rate drops to 10¢.
                </p>
            </div>
            <div className="rounded-2xl bg-bg-muted/40 p-5 dark:bg-slate-800/60">
                <div className="mb-4 flex flex-wrap gap-2">
                    {JOBS.map((option, index) => (
                        <Button
                            key={option.label}
                            type="button"
                            size="sm"
                            variant={index === selected ? 'primary' : 'outline'}
                            aria-pressed={index === selected}
                            onClick={() => setSelected(index)}
                        >
                            {option.label}
                        </Button>
                    ))}
                </div>
                <div className="flex items-center gap-4">
                    <Image src={solarAcorn} alt="" width={54} height={55} unoptimized className="h-auto w-14 shrink-0" />
                    <div aria-live="polite">
                        <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">{job.start}</h3>
                        <strong className="mt-1 block text-lg text-violet-800 dark:text-cyan-300">{job.saving}</strong>
                    </div>
                </div>
                <p className="mt-4 text-sm text-gray-700 dark:text-gray-300">{job.math}</p>
            </div>
        </SectionCard>
    );
}
