import { Card, CardBody } from '@/components/ui/Card';
import { PowerwallSample } from './powerwall-sample';

export function ArbitrageScenarios() {
    return (
        <div className="space-y-8">
            <PowerwallSample />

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
