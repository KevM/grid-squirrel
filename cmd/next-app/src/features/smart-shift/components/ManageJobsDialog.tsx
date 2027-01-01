'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { JOB_TEMPLATES, type JobTemplate } from '@/features/load-planning/domain/job-catalog';
import type { CreateJobInput, SiteLoadProfile, UpdateJobInput } from '@/features/load-planning/domain/jobs';
import { jobDraft, jobFields, type JobDraft } from '../domain/job-draft';
import { JobFields } from './JobFields';

interface ManageJobsDialogProps {
    open: boolean;
    editEfficiencyId: string | null;
    jobs: SiteLoadProfile[];
    onClose: () => void;
    onCreateJob: (input: CreateJobInput) => Promise<void>;
    onUpdateJob: (jobId: string, patch: UpdateJobInput) => Promise<void>;
    onDeleteJob: (jobId: string) => Promise<void>;
    onDuplicateJob: (jobId: string) => Promise<void>;
    onReorderJobs: (orderedIds: string[]) => Promise<void>;
}

type DialogMode =
    | { view: 'list' }
    | { view: 'templates' }
    | { view: 'form'; editingJobId: string | null; draft: JobDraft };

export function ManageJobsDialog({
    open,
    editEfficiencyId,
    jobs,
    onClose,
    onCreateJob,
    onUpdateJob,
    onDeleteJob,
    onDuplicateJob,
    onReorderJobs,
}: ManageJobsDialogProps) {
    const [openedId, setOpenedId] = useState<string | null>(null);
    const [mode, setMode] = useState<DialogMode>({ view: 'list' });
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const handleClose = () => {
        setMode({ view: 'list' });
        setConfirmDeleteId(null);
        setError(null);
        setOpenedId(null);
        onClose();
    };

    if (!open) return null;

    const openEdit = (job: SiteLoadProfile) => {
        setError(null);
        setMode({ view: 'form', editingJobId: job.id, draft: jobDraft(job, jobs) });
    };

    if (editEfficiencyId && openedId !== editEfficiencyId) {
        setOpenedId(editEfficiencyId);
        const car = jobs.find(job => job.id === editEfficiencyId && job.kind === 'car');
        if (car) openEdit(car);
    }

    const openTemplate = (template: JobTemplate) => {
        setError(null);
        setMode({ view: 'form', editingJobId: null, draft: jobDraft(template.draft, jobs) });
    };

    const handleMove = async (index: number, delta: -1 | 1) => {
        const target = index + delta;
        if (target < 0 || target >= jobs.length) return;
        const nextOrder = jobs.map(j => j.id);
        const [item] = nextOrder.splice(index, 1);
        nextOrder.splice(target, 0, item);
        setSaving(true);
        setError(null);
        try {
            await onReorderJobs(nextOrder);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not reorder jobs.');
        } finally {
            setSaving(false);
        }
    };

    const handleSubmit = async (event: React.FormEvent) => {
        event.preventDefault();
        if (mode.view !== 'form') return;
        setSaving(true);
        setError(null);
        try {
            const fields = jobFields(mode.draft);
            if (mode.editingJobId) await onUpdateJob(mode.editingJobId, fields);
            else await onCreateJob({ ...fields, kind: mode.draft.kind });
            if (editEfficiencyId && mode.editingJobId === editEfficiencyId) handleClose();
            else setMode({ view: 'list' });
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not save job.');
        } finally {
            setSaving(false);
        }
    };

    return (
        // Native modal: focus moves in, the page behind is inert, Escape closes
        // (not mid-save) and focus returns to the opener.
        <Dialog onClose={handleClose} dismissible={!saving} labelledBy="manage-jobs-title" className="max-w-lg p-5">
            <div>
                <div className="flex items-center justify-between gap-3 border-b border-slate-200 pb-3 dark:border-slate-800">
                    <h2 id="manage-jobs-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                        {mode.view === 'list'
                            ? 'Saved Jobs'
                            : mode.view === 'templates'
                              ? 'Add a Job'
                              : mode.editingJobId
                                ? 'Edit Job'
                                : 'New Job'}
                    </h2>
                    <Button type="button" size="sm" variant="secondary" onClick={handleClose}>
                        Close
                    </Button>
                </div>

                {error ? (
                    <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
                        {error}
                    </div>
                ) : null}

                {mode.view === 'list' ? (
                    <div className="mt-4 space-y-3">
                        {jobs.length === 0 ? (
                            <p className="py-4 text-sm text-slate-600 dark:text-slate-300">
                                No saved jobs yet. Add one to compare start times.
                            </p>
                        ) : (
                            <ul className="space-y-2">
                                {jobs.map((job, idx) => (
                                    <li
                                        key={job.id}
                                        className="rounded-xl border border-slate-200 p-3 dark:border-slate-800"
                                    >
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <div>
                                                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                                                    {job.name}
                                                </div>
                                                <div className="text-xs tabular-nums text-slate-500 dark:text-slate-400">
                                                    {job.energyKwh.toFixed(1).replace(/\.0$/, '')} kWh ·{' '}
                                                    {job.durationHours.toFixed(1).replace(/\.0$/, '')} hr
                                                </div>
                                            </div>
                                            <div className="flex flex-wrap items-center gap-1">
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="secondary"
                                                    disabled={saving || idx === 0}
                                                    aria-label={`Move ${job.name} up`}
                                                    onClick={() => handleMove(idx, -1)}
                                                >
                                                    Up
                                                </Button>
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="secondary"
                                                    disabled={saving || idx === jobs.length - 1}
                                                    aria-label={`Move ${job.name} down`}
                                                    onClick={() => handleMove(idx, 1)}
                                                >
                                                    Down
                                                </Button>
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="outline"
                                                    disabled={saving}
                                                    onClick={() => openEdit(job)}
                                                >
                                                    Edit
                                                </Button>
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="outline"
                                                    disabled={saving}
                                                    onClick={async () => {
                                                        setSaving(true);
                                                        setError(null);
                                                        try {
                                                            await onDuplicateJob(job.id);
                                                        } catch (err) {
                                                            setError(
                                                                err instanceof Error
                                                                    ? err.message
                                                                    : 'Could not duplicate job.',
                                                            );
                                                        } finally {
                                                            setSaving(false);
                                                        }
                                                    }}
                                                >
                                                    Duplicate
                                                </Button>
                                                {confirmDeleteId === job.id ? (
                                                    <Button
                                                        type="button"
                                                        size="sm"
                                                        variant="danger"
                                                        disabled={saving}
                                                        onClick={async () => {
                                                            setSaving(true);
                                                            setError(null);
                                                            try {
                                                                await onDeleteJob(job.id);
                                                                setConfirmDeleteId(null);
                                                            } catch (err) {
                                                                setError(
                                                                    err instanceof Error
                                                                        ? err.message
                                                                        : 'Could not delete job.',
                                                                );
                                                            } finally {
                                                                setSaving(false);
                                                            }
                                                        }}
                                                    >
                                                        Confirm Delete
                                                    </Button>
                                                ) : (
                                                    <Button
                                                        type="button"
                                                        size="sm"
                                                        variant="secondary"
                                                        disabled={saving}
                                                        onClick={() => setConfirmDeleteId(job.id)}
                                                    >
                                                        Delete
                                                    </Button>
                                                )}
                                            </div>
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        )}

                        <div className="flex justify-end pt-2">
                            <Button type="button" onClick={() => setMode({ view: 'templates' })}>
                                Add a Job
                            </Button>
                        </div>
                    </div>
                ) : mode.view === 'templates' ? (
                    <div className="mt-4 space-y-3">
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {JOB_TEMPLATES.map(template => (
                                <button tabIndex={0}
                                    key={template.id}
                                    type="button"
                                    onClick={() => openTemplate(template)}
                                    className="rounded-xl border border-slate-200 p-3 text-left transition-colors hover:bg-slate-50 motion-reduce:transition-none dark:border-slate-800 dark:hover:bg-slate-800/70"
                                >
                                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                                        {template.title}
                                    </div>
                                    <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                                        {template.subtitle}
                                    </div>
                                </button>
                            ))}
                        </div>
                        <div className="flex justify-start">
                            <Button type="button" variant="secondary" onClick={() => setMode({ view: 'list' })}>
                                Back
                            </Button>
                        </div>
                    </div>
                ) : (
                    <form onSubmit={handleSubmit} className="mt-4 space-y-4">
                        <JobFields
                            draft={mode.draft}
                            change={patch => setMode({ ...mode, draft: { ...mode.draft, ...patch } })}
                            focusEfficiency={editEfficiencyId === mode.editingJobId && editEfficiencyId !== null}
                        />
                        <div className="flex items-center justify-between pt-2">
                            <Button
                                type="button"
                                variant="secondary"
                                onClick={() => setMode({ view: 'list' })}
                                disabled={saving}
                            >
                                Back
                            </Button>
                            <Button type="submit" disabled={saving}>
                                {saving ? 'Saving…' : 'Save Job'}
                            </Button>
                        </div>
                    </form>
                )}
            </div>
        </Dialog>
    );
}
