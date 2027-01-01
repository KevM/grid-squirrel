import { Markdown } from '@/components/ui/Markdown';
import type { SystemAnnouncement } from '../contracts/announcement';

interface LoginAnnouncementProps {
    announcement: SystemAnnouncement | null;
}

export function LoginAnnouncement({ announcement }: LoginAnnouncementProps) {
    if (!announcement) return null;

    return (
        <details className="mt-2 w-full text-sm text-slate-700 dark:text-slate-300">
            <summary tabIndex={0} className="cursor-pointer py-3 text-center hover:underline">
                Latest update · {announcement.title}
            </summary>
            <div className="rounded-xl bg-white p-5 dark:bg-slate-900">
                <p className="mb-3 text-xs">{new Date(announcement.created_at).toLocaleDateString('en-US')}</p>
                <div className="prose prose-sm dark:prose-invert wrap-anywhere">
                    <Markdown>{announcement.content}</Markdown>
                </div>
            </div>
        </details>
    );
}
