'use client';

import { useState, useEffect } from 'react';
import type { SystemAnnouncement } from '../contracts/announcement';
import { Markdown } from '@/components/ui/Markdown';
import { Button } from '@/components/ui/Button';
import { SectionCard } from '@/components/ui/SectionCard';
import { AnnouncementEditor } from './AnnouncementEditor';
import { deleteAnnouncement, listAnnouncements } from './announcement-client';

interface Draft {
    revision: number;
    item?: SystemAnnouncement;
}

export function SystemAnnouncementsManager() {
    const [announcements, setAnnouncements] = useState<SystemAnnouncement[]>([]);
    const [refreshKey, setRefreshKey] = useState(0);
    const [draft, setDraft] = useState<Draft>({ revision: 0 });

    useEffect(() => {
        const controller = new AbortController();
        listAnnouncements(controller.signal).then(items => {
            if (!controller.signal.aborted) setAnnouncements(items);
        }).catch(() => {
            if (!controller.signal.aborted) alert('Failed to load announcements');
        });
        return () => controller.abort();
    }, [refreshKey]);

    useEffect(() => {
        if (!draft.item) return;
        window.scrollTo({ top: 0, behavior: 'smooth' });
        document.getElementById('announcement-title')?.focus({ preventScroll: true });
    }, [draft]);

    function handleEdit(item: SystemAnnouncement) {
        setDraft(current => ({ revision: current.revision + 1, item }));
    }

    function resetDraft() {
        // Completion of an earlier save must not clear a newly selected draft.
        setDraft(current => current === draft ? { revision: current.revision + 1 } : current);
    }

    async function handleDelete(id: string) {
        if (!confirm('Are you sure you want to delete this announcement?')) return;
        try {
            await deleteAnnouncement(id);
            setRefreshKey(prev => prev + 1);
            setDraft(current => current.item?.id === id ? { revision: current.revision + 1 } : current);
        } catch {
            alert('Failed to delete announcement');
        }
    }

    return (
        <div className="space-y-6">
            <h2 className="text-xl font-semibold text-gray-900 dark:text-white">System Announcements</h2>

            <AnnouncementEditor
                key={draft.revision}
                item={draft.item}
                onCancel={resetDraft}
                onSaved={() => {
                    resetDraft();
                    setRefreshKey(prev => prev + 1);
                }}
            />

            {/* List */}
            <SectionCard title="Published Announcements" bodyClassName="p-0">
                <ul className="divide-y divide-gray-200 dark:divide-gray-700">
                    {announcements.map((item) => (
                        <AnnouncementListItem
                            key={item.id}
                            item={item}
                            onEdit={handleEdit}
                            onDelete={handleDelete}
                        />
                    ))}
                    {announcements.length === 0 && (
                        <li className="p-4 text-center text-gray-500 dark:text-gray-400 text-sm italic">
                            No announcements found.
                        </li>
                    )}
                </ul>
            </SectionCard>
        </div>
    );
}

function AnnouncementListItem({
    item,
    onEdit,
    onDelete
}: {
    item: SystemAnnouncement;
    onEdit: (item: SystemAnnouncement) => void;
    onDelete: (id: string) => void;
}) {
    return (
        <li className="p-4 hover:bg-gray-50 dark:hover:bg-slate-800/50">
            <div className="flex justify-between items-start">
                <div className="flex-1 mr-4">
                    <h3 className="text-sm font-bold text-gray-900 dark:text-white">{item.title}</h3>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                        Posted on {new Date(item.created_at).toLocaleString()}
                        {item.updated_at && new Date(item.updated_at).getTime() > new Date(item.created_at).getTime() + 1000 && (
                            <> • Edited on {new Date(item.updated_at).toLocaleString()}</>
                        )}
                    </p>
                    <div className="text-sm text-gray-600 dark:text-gray-300 mt-2 prose prose-sm dark:prose-invert max-w-none">
                        <Markdown>{item.content}</Markdown>
                    </div>
                </div>
                <div className="flex space-x-3 shrink-0">
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => onEdit(item)}
                        aria-label={`Edit ${item.title}`}
                    >
                        Edit
                    </Button>
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => onDelete(item.id)}
                        aria-label={`Delete ${item.title}`}
                        className="border-red-200 text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950/30"
                    >
                        Delete
                    </Button>
                </div>
            </div>
        </li>
    );
}
