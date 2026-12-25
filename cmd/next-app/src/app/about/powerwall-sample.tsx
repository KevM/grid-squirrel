'use client';

import { useEffect, useRef, useState } from 'react';
import { EnergyFlow } from '@/components/brand/energy-flow';
import { describeDay, powerwallDay, scenarios, type Scenario } from '@/components/brand/powerwall-day';
import { Button } from '@/components/ui/Button';

const explanations: Record<Scenario, string> = {
    sunny: 'Your utility offers 5.5¢ per kWh for extra solar at noon. Store it in your Powerwall and you can use it at dinner, when grid power costs 31¢ per kWh.',
    winter: 'On a cloudy day, solar alone may fall short. Charging from the grid at the cheaper Off-Peak rate before dawn lets you use that power when Peak rates start at 7 AM.',
    grid: 'Without storage, extra solar goes to the grid. You earn 5.5¢ for 1 kWh at noon. Buying that much power at dinner costs 31¢, leaving you 25.5¢ to pay.',
};

function clock(minute: number) {
    const hour = Math.floor(minute / 60);
    return `${hour % 12 || 12}:${String(minute % 60).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

export function PowerwallSample() {
    const [scenario, setScenario] = useState<Scenario>('sunny');
    const [minute, setMinute] = useState(12 * 60);
    const [playing, setPlaying] = useState(false);
    const container = useRef<HTMLElement>(null);
    const { peak, charge } = powerwallDay(scenario, minute);
    const winter = scenario === 'winter';

    useEffect(() => {
        const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
        const update = () => setPlaying(!motion.matches);
        update();
        motion.addEventListener('change', update);
        return () => motion.removeEventListener('change', update);
    }, []);

    useEffect(() => {
        if (!playing || !container.current) return;
        let timer: number | undefined;
        const observer = new IntersectionObserver(([entry]) => {
            window.clearInterval(timer);
            if (entry.isIntersecting) {
                timer = window.setInterval(() => setMinute(value => (value + 3) % 1440), 60);
            }
        });
        observer.observe(container.current);
        return () => {
            observer.disconnect();
            window.clearInterval(timer);
        };
    }, [playing]);

    return (
        <section ref={container} aria-label="A sample day at home" className="space-y-3">
            <div className="flex flex-wrap gap-2">
                {(Object.keys(scenarios) as Scenario[]).map(key => (
                    <Button
                        key={key}
                        type="button"
                        size="sm"
                        variant={scenario === key ? 'primary' : 'outline'}
                        aria-pressed={scenario === key}
                        onClick={() => {
                            setScenario(key);
                            setMinute(key === 'winter' ? 3 * 60 : 12 * 60);
                        }}
                    >
                        {scenarios[key]}
                    </Button>
                ))}
            </div>
            <p aria-live="polite">{explanations[scenario]}</p>
            <EnergyFlow scenario={scenario} minute={minute} playing={playing} />
            <div className="flex flex-wrap items-center justify-between gap-1 font-semibold text-gray-900 tabular-nums dark:text-gray-100">
                <h3>{clock(minute)} · {peak ? 'Peak' : 'Off-Peak'}</h3>
                <span className="text-sm">{charge === null ? 'No battery' : `Powerwall ${charge}%`}</span>
            </div>
            <p className="min-h-[4.5em] sm:min-h-[3em]">{describeDay(scenario, minute)}</p>
            <div className="flex items-center gap-3">
                <Button type="button" variant="outline" size="sm" className="w-20" onClick={() => setPlaying(!playing)}>
                    {playing ? 'Pause' : 'Play'}
                </Button>
                <input
                    type="range"
                    tabIndex={0}
                    className="h-9 min-w-0 flex-1 accent-primary"
                    aria-label="Time of day"
                    aria-valuetext={clock(minute)}
                    min={0}
                    max={1437}
                    step={3}
                    value={minute}
                    onChange={event => {
                        setPlaying(false);
                        setMinute(event.currentTarget.valueAsNumber);
                    }}
                />
            </div>
            <p className="text-sm">
                {winter
                    ? 'This example assumes grid charging is enabled and Peak rates run from 7 AM to 8 PM.'
                    : 'In this example, Peak rates run from 6 PM to 10 PM.'}
            </p>
        </section>
    );
}
