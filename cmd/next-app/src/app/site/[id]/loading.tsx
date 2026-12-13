import { PageShell } from '@/components/ui/PageShell';
import { Spinner } from '@/components/ui/Spinner';

export default function SiteLoading() {
    return (
        <PageShell maxWidth="7xl" padding="compact">
            <div className="mb-4 space-y-2 animate-pulse motion-reduce:animate-none">
                <div className="h-8 w-48 rounded-md bg-slate-200 dark:bg-slate-800" />
                <div className="h-4 w-72 rounded bg-slate-200/80 dark:bg-slate-800/80" />
            </div>
            <div className="flex justify-center py-16" role="status" aria-label="Loading site">
                <Spinner />
            </div>
        </PageShell>
    );
}
