import Image from 'next/image';
import styles from './energy-flow.module.css';
import { describeDay, energyDirections, powerwallDay, type Scenario } from './powerwall-day';

interface SceneProps {
    scenario: Scenario;
    minute: number;
    playing?: boolean;
}

// Follow the service drop and mast in service.svg. Both paths stop at the meter rim.
const service = 'M1583 301Q1548 335 1508 331Q1496 330 1496 342V541';
const conduit = 'M1496 587V630Q1496 650 1476 650H1379';

function FlowPath({ battery, direction, playing }: { battery: boolean; direction: number; playing: boolean }) {
    if (!direction) return null;
    const path = battery ? conduit : service;
    const color = battery ? '#56efa9' : direction < 0 ? '#ffc455' : '#94deff';
    const angle = (battery ? 180 : 90) + (direction < 0 ? 180 : 0);
    return (
        <g fill="none" strokeLinecap="round" strokeLinejoin="round">
            <path d={path} stroke="#162746" strokeWidth="14" />
            <path d={path} stroke={color} strokeWidth="7" />
            <path
                className={styles.pulses}
                d={path}
                stroke="white"
                strokeWidth="9"
                style={{
                    animationDirection: direction < 0 ? 'reverse' : 'normal',
                    animationPlayState: playing ? 'running' : 'paused',
                }}
            />
            <g transform={`translate(${battery ? '1428 650' : '1496 399'}) rotate(${angle})`}>
                <path d="M-7 -12L6 0L-7 12" stroke="#162746" strokeWidth="15" />
                <path d="M-7 -12L6 0L-7 12" stroke={color} strokeWidth="8" />
            </g>
        </g>
    );
}

/** Layer the lights separately so the room and porch can switch off before dawn. */
export function EnergyFlow({ scenario, minute, playing = false }: SceneProps) {
    const flow = energyDirections(scenario, minute);
    const { daylight, awake, porch, lamp, charge } = powerwallDay(scenario, minute);
    const winter = scenario === 'winter';
    const asleep = winter ? 'winter' : 'asleep';
    const lit = winter ? 'winter-evening' : 'evening';
    const day = winter ? 'cloudy' : scenario === 'grid' ? 'no-battery' : 'sunny';

    function layer(name: string, opacity = 1, maskImage?: string, clipPath?: string) {
        return (
            <Image
                alt=""
                src={`/about/${name}.webp`}
                fill
                unoptimized
                style={{ opacity, maskImage, clipPath }}
            />
        );
    }

    return (
        <div role="img" aria-label={describeDay(scenario, minute)} className="relative aspect-video overflow-hidden rounded-xl">
            {layer(asleep)}
            {layer(
                lit,
                porch,
                'radial-gradient(ellipse 15% 41% at 37% 72%, black 61%, transparent)',
                'polygon(29.5% 0, 100% 0, 100% 100%, 0 100%, 0 72%, 29.5% 72%)',
            )}
            {layer(lit, lamp, 'radial-gradient(ellipse 17% 24% at 18% 60%, black 73%, transparent)')}
            {scenario === 'grid' && layer('no-battery-night', 1, 'radial-gradient(ellipse 12% 23% at 78% 67%, black 58%, transparent)')}
            {layer(day, daylight)}
            {layer(asleep, 1 - awake, 'radial-gradient(ellipse 6% 8% at 12% 6%, black 55%, transparent)')}
            <Image src="/about/service.svg" fill alt="" unoptimized style={{ filter: `brightness(${0.65 + daylight * 0.35})` }} />
            <svg className="absolute inset-0 w-full" viewBox="0 0 1672 941" aria-hidden="true">
                {charge !== null && (
                    <g fill="none" strokeLinecap="round">
                        <path d={conduit} stroke="#303048" strokeWidth="11" />
                        <path d={conduit} stroke="#a4a5b4" strokeWidth="7" />
                    </g>
                )}
                <FlowPath battery={false} direction={flow.grid} playing={playing} />
                <FlowPath battery direction={flow.battery} playing={playing} />
            </svg>
            {charge !== null && (
                <span
                    className="absolute top-[59.85%] h-[12.45%] w-[0.49%] overflow-hidden rounded-full bg-slate-600"
                    style={{ left: `${winter ? 81.23 : 81.26 + daylight * 0.17}%` }}
                >
                    <span className="absolute bottom-0 w-full rounded-full bg-emerald-400" style={{ height: `${charge}%` }} />
                </span>
            )}
        </div>
    );
}
