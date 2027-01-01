import { getCurrentUser } from '@/lib/auth-checks';
import { syncEvCalendarAfterJobChange } from '@/features/ev-calendar/server/job-sync-hook';
import { logEvent } from '@/lib/observability';

type Changes = Omit<Parameters<typeof syncEvCalendarAfterJobChange>[0], 'siteId' | 'memberId'>;

// A failed refresh must not invite a duplicate write after the job mutation committed.
export async function refreshCalendar(siteId: string, changes: Changes) {
    try {
        await syncEvCalendarAfterJobChange({ ...changes, siteId, memberId: (await getCurrentUser())?.id });
    } catch {
        logEvent('warn', 'calendar.job_refresh_failed', { siteId });
    }
}
