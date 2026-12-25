import Image from 'next/image';
import { describeDay, powerwallDay, type Scenario } from './powerwall-day';

interface SceneProps {
    scenario: Scenario;
    minute: number;
}

/** Layer the lights separately so the room and porch can switch off before dawn. */
export function EnergyFlow({ scenario, minute }: SceneProps) {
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
