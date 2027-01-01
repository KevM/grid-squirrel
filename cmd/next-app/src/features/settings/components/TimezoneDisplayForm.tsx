'use client';

import { updateTimezoneDisplayMode } from '@/features/settings/actions/site-preferences';
import { Label, Radio } from '@/components/ui/Form';
import { useDisplayPreference } from '../use-display-preference';

interface TimezoneDisplayFormProps {
    siteId: string;
    initialMode: 'SITE' | 'BROWSER';
}

export function TimezoneDisplayForm({ siteId, initialMode }: TimezoneDisplayFormProps) {
    const [currentMode, isPending, handleSubmit] = useDisplayPreference(
        siteId, initialMode, 'displayMode', updateTimezoneDisplayMode,
    );

    return (
        <form className="space-y-4">
            <fieldset className="flex flex-col gap-3" aria-busy={isPending}>
                <legend className="mb-3 text-sm font-medium leading-none text-gray-700 dark:text-gray-300">Timezone Display Mode</legend>
                <div className="flex flex-col gap-3 sm:flex-row sm:gap-6">
                    <Label className="inline-flex items-center cursor-pointer font-normal">
                        <Radio
                            value="SITE"
                            checked={currentMode === 'SITE'}
                            onChange={() => handleSubmit('SITE')}
                        />
                        <span className="ml-2">Site Timezone</span>
                    </Label>
                    <Label className="inline-flex items-center cursor-pointer font-normal">
                        <Radio
                            value="BROWSER"
                            checked={currentMode === 'BROWSER'}
                            onChange={() => handleSubmit('BROWSER')}
                        />
                        <span className="ml-2">My Local Timezone (Browser)</span>
                    </Label>
                </div>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                    Choose whether to display charts and data in the site&apos;s physical timezone or your current local timezone.
                </p>
            </fieldset>
        </form>
    );
}
