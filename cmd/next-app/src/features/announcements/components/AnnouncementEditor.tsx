'use client';

import { useState, useRef } from 'react';
import type { SystemAnnouncement } from '../contracts/announcement';
import { Markdown } from '@/components/ui/Markdown';
import { Button } from '@/components/ui/Button';
import { Input, Label, Textarea } from '@/components/ui/Form';
import { SectionCard } from '@/components/ui/SectionCard';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/Tabs';

import { saveAnnouncement, uploadImage } from './announcement-client';

function localDate(value: Date) {
    const date = new Date(value);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function AnnouncementEditor({ item, onSaved, onCancel }: {
    item?: SystemAnnouncement;
    onSaved: () => void;
    onCancel: () => void;
}) {
    const editingId = item?.id;
    const [title, setTitle] = useState(item?.title ?? '');
    const [content, setContent] = useState(item?.content ?? '');
    const [createdAt, setCreatedAt] = useState(() => item ? localDate(item.created_at) : '');
    const [loading, setLoading] = useState(false);
    const [previewMode, setPreviewMode] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const [uploading, setUploading] = useState(false);


    async function handleSubmit(e: React.FormEvent) {
        e.preventDefault();
        if (loading || uploading) return;
        setLoading(true);
        try {
            await saveAnnouncement(editingId, title, content, createdAt);
            onSaved();
        } catch {
            alert(`Failed to ${editingId ? 'update' : 'post'} announcement`);
        } finally {
            setLoading(false);
        }
    }

    async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0];
        if (!file) return;
        setUploading(true);
        try {
            const result = await uploadImage(file);
            if (!fileInputRef.current) return;
            if (result.error) return alert(result.error);
            const field = textareaRef.current;
            if (!field) {
                setContent(current => current + '\n' + result.markdown + '\n');
                return;
            }

            // The user may have typed or moved the cursor during the request.
            const before = field.value.slice(0, field.selectionStart);
            const after = field.value.slice(field.selectionEnd);
            const prefix = before && !before.endsWith('\n') ? '\n' : '';
            const suffix = after && !after.startsWith('\n') ? '\n' : '';
            const inserted = prefix + result.markdown + suffix;
            setContent(before + inserted + after);
            setTimeout(() => {
                if (textareaRef.current !== field) return;
                const cursor = before.length + inserted.length;
                field.focus();
                field.setSelectionRange(cursor, cursor);
            }, 0);
        } catch {
            if (fileInputRef.current) alert('Failed to upload image');
        } finally {
            setUploading(false);
            if (fileInputRef.current) fileInputRef.current.value = '';
        }
    }

    return (
        <SectionCard
            title={editingId ? 'Edit Announcement' : 'New Announcement'}
            action={editingId ? (
                <Button type="button" variant="outline" size="sm" onClick={onCancel}>
                    Cancel Edit
                </Button>
            ) : null}
        >
            <form onSubmit={handleSubmit} className="space-y-4">
                <div className="space-y-1.5">
                    <Label htmlFor="announcement-title">Title</Label>
                    <Input
                        id="announcement-title"
                        type="text"
                        disabled={loading}
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        required
                    />
                </div>

                <div className="space-y-1.5">
                    <Label htmlFor="announcement-created-at">Posted Date (Optional)</Label>
                    <Input
                        id="announcement-created-at"
                        type="datetime-local"
                        disabled={loading}
                        value={createdAt}
                        onChange={(e) => setCreatedAt(e.target.value)}
                    />
                    <p className="text-xs text-gray-500 dark:text-gray-400">
                        Leave blank to use current time (or keep existing date when editing).
                    </p>
                </div>

                <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <Tabs
                            value={previewMode ? 'preview' : 'write'}
                            onValueChange={(value) => setPreviewMode(value === 'preview')}
                        >
                            <TabsList className="p-1">
                                <TabsTrigger value="write" className="px-3 py-1 text-xs">Write</TabsTrigger>
                                <TabsTrigger value="preview" className="px-3 py-1 text-xs">Preview</TabsTrigger>
                            </TabsList>
                        </Tabs>

                        <div className="flex items-center">
                            <input
                                tabIndex={0}
                                type="file"
                                ref={fileInputRef}
                                className="hidden"
                                accept="image/png,image/jpeg,image/webp"
                                onChange={handleUpload}
                            />
                            {!previewMode && (
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => fileInputRef.current?.click()}
                                    disabled={uploading || loading}
                                    appearance="icon"
                                    iconPosition="right"
                                    icon={(
                                        <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                                        </svg>
                                    )}
                                >
                                    {uploading ? 'Uploading...' : 'Upload Image'}
                                </Button>
                            )}
                        </div>
                    </div>

                    {previewMode ? (
                        <div className="min-h-[9rem] rounded-md border border-gray-200 bg-gray-50 p-4 prose prose-sm max-w-none dark:border-slate-700 dark:bg-slate-900 dark:prose-invert">
                            {content ? <Markdown>{content}</Markdown> : <span className="text-gray-500 dark:text-gray-400 italic">Nothing to preview</span>}
                        </div>
                    ) : (
                        <Textarea
                            ref={textareaRef}
                            aria-label="Content"
                            disabled={loading}
                            value={content}
                            onChange={(e) => setContent(e.target.value)}
                            rows={4}
                            required
                        />
                    )}
                </div>

                <Button type="submit" disabled={loading || uploading}>
                    {loading ? (editingId ? 'Updating...' : 'Posting...') : (editingId ? 'Update Announcement' : 'Post Announcement')}
                </Button>
            </form>
        </SectionCard>
    );
}
