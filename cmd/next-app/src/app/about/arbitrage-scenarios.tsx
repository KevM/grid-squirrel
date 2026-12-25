import { EnergyFlow, type EnergyFrame } from '@/components/brand/energy-flow';
import { Card, CardBody } from '@/components/ui/Card';

interface Scenario {
    title: string;
    frames: [EnergyFrame, EnergyFrame];
    body: React.ReactNode;
}

const SCENARIOS: Scenario[] = [
    {
        title: 'Without a battery',
        frames: ['grid-midday', 'grid-evening'],
        body: (
            <>
                At midday your solar covers the house and the extra goes to the grid for a small credit. In the evening
                you buy power back at the Peak rate.
            </>
        ),
    },
    {
        title: 'With a Powerwall',
        frames: ['battery-midday', 'battery-evening'],
        body: (
            <>
                The extra solar fills your Powerwall instead. In the evening the battery runs the house, and you skip
                the Peak rate.
            </>
        ),
    },
];

/** Two side-by-side scenarios (selling solar vs storing it) and the worked example. */
export function ArbitrageScenarios() {
    return (
        <div className="space-y-8">
            {SCENARIOS.map((scenario) => (
                <section key={scenario.title} className="space-y-3">
                    <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">{scenario.title}</h3>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {scenario.frames.map((frame) => (
                            <EnergyFlow key={frame} frame={frame} />
                        ))}
                    </div>
                    <p>{scenario.body}</p>
                </section>
            ))}

            <Card className="bg-gray-100 dark:bg-gray-800 border-gray-200 dark:border-gray-700">
                <CardBody>
                    <h3 className="mb-2 text-lg font-semibold text-gray-900 dark:text-gray-100">
                        Example: 500 kWh of extra solar a month
                    </h3>
                    <ul className="list-disc space-y-2 pl-6">
                        <li>
                            Sell it at midday for 5.5¢ per kWh:{' '}
                            <strong className="text-green-800 dark:text-green-400">$27.50</strong>
                        </li>
                        <li>
                            Buy it back in the evening at Peak, 31¢ per kWh:{' '}
                            <strong className="text-red-700 dark:text-red-400">$155.00</strong>
                        </li>
                    </ul>
                    <p className="mt-4 font-semibold text-gray-900 dark:text-gray-100">
                        That’s a <span className="text-red-700 dark:text-red-400">$127.50</span> difference
                        before battery losses. Your savings depend on your rates and how much energy you can store and use.
                    </p>
                </CardBody>
            </Card>
        </div>
    );
}
