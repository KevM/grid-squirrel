import { getImageProps } from 'next/image';
import artwork from '@/assets/brand/energy-flow.svg';

const { src } = getImageProps({ src: artwork, alt: '', width: 340, height: 190, unoptimized: true }).props;

const descriptions = {
    'grid-midday': 'Midday: solar powers the house and extra solar goes to the grid.',
    'grid-evening': 'Evening: the grid powers the house.',
    'battery-midday': 'Midday: solar powers the house and extra solar charges the Powerwall.',
    'battery-evening': 'Evening: the Powerwall powers the house while the grid sits idle.',
};

export type EnergyFrame = keyof typeof descriptions;

// Each fragment selects one composition from the shared SVG.
export function EnergyFlow({ frame }: { frame: EnergyFrame }) {
    return (
        <picture className="block">
            <source media="(prefers-color-scheme: dark)" srcSet={`${src}#${frame}-dark`} />
            <img
                src={`${src}#${frame}`}
                alt={descriptions[frame]}
                width={340}
                height={190}
                className="block h-auto w-full rounded-xl"
            />
        </picture>
    );
}
