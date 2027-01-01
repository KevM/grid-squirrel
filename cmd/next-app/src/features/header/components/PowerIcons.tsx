import type { BatteryActivity } from '../presentation/live-indicators';

export function SolarIcon({ className = "w-3.5 h-3.5" }: { className?: string }) {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={2}
            stroke="currentColor"
            className={className}
            aria-hidden="true"
        >
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 3v2.25m0 13.5V21M4.22 4.22l1.59 1.59m12.38 12.38l1.59 1.59M3 12h2.25m13.5 0H21M4.22 19.78l1.59-1.59m12.38-12.38l1.59-1.59M12 7.5a4.5 4.5 0 110 9 4.5 4.5 0 010-9z"
            />
        </svg>
    );
}

export function GridIcon({ className = "w-3.5 h-3.5" }: { className?: string }) {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={2}
            stroke="currentColor"
            className={className}
            aria-hidden="true"
        >
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M3.75 13.5l10.5-11.25L12 10.5h8.25L9.75 21.75 12 13.5H3.75z"
            />
        </svg>
    );
}

export function LoadIcon({ className = "w-3.5 h-3.5" }: { className?: string }) {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={2}
            stroke="currentColor"
            className={className}
            aria-hidden="true"
        >
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M2.25 12l8.954-8.955c.44-.439 1.152-.439 1.591 0L21.75 12M4.5 9.75v10.125c0 .621.504 1.125 1.125 1.125H9.75v-4.875c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125V21h4.125c.621 0 1.125-.504 1.125-1.125V9.75M8.25 21h8.25"
            />
        </svg>
    );
}

export function BatteryActivityGlyph({ status }: { status: Exclude<BatteryActivity, 'idle'> }) {
    if (status === 'charging') {
        return (
            <svg
                viewBox="0 0 24 24"
                className="h-3.5 w-3.5 text-gray-700 dark:text-gray-300"
                aria-hidden="true"
                fill="currentColor"
            >
                <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" transform="rotate(-90 12 12)" />
            </svg>
        );
    }

    return (
        <svg
            viewBox="0 0 24 24"
            className="h-3.5 w-3.5 text-gray-700 dark:text-gray-300"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <path d="M12 2v10M3 12h18M7 16h10M10 20h4" transform="rotate(-90 12 12)" />
        </svg>
    );
}
