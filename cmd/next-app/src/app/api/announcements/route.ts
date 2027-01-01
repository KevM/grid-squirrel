import { NextResponse } from 'next/server';
import { z } from 'zod';
import { AnnouncementRepo } from '@/features/announcements/server/announcement-repo';
import { editAnnouncement, publishAnnouncement, removeAnnouncement } from '@/features/announcements/server/publish';
import { getCurrentUser, isUserAdmin } from '@/lib/auth-checks';
import { isTrustedAdminWrite } from '@/lib/request-security';

const draft = z.object({
    title: z.string().min(1),
    content: z.string().min(1),
    createdAt: z.string().nullish().transform(value => value || undefined).pipe(z.coerce.date<string>().optional()),
});
const edit = draft.extend({ id: z.string().min(1) });

function failure(operation: string) {
    console.error(`Failed to ${operation} announcements`);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
}

export async function GET(request: Request) {
    const repo = new AnnouncementRepo();
    try {
        const latest = new URL(request.url).searchParams.get('latest') === 'true';
        return NextResponse.json(latest ? await repo.getLatest() ?? {} : await repo.getAll());
    } catch {
        return failure('fetch');
    }
}

async function adminWrite(request: Request, write: () => Promise<Response>) {
    if (!isTrustedAdminWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    if (!await isUserAdmin()) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    try {
        return await write();
    } catch {
        return failure(request.method);
    }
}

export function POST(request: Request) {
    return adminWrite(request, async () => {
        const body = draft.safeParse(await request.json().catch(() => null));
        if (!body.success) return NextResponse.json({ error: 'Title and content are required' }, { status: 400 });
        const user = await getCurrentUser();
        return NextResponse.json(await publishAnnouncement(body.data, user?.id), { status: 201 });
    });
}

export function PUT(request: Request) {
    return adminWrite(request, async () => {
        const body = edit.safeParse(await request.json().catch(() => null));
        if (!body.success) return NextResponse.json({ error: 'ID, title, and content are required' }, { status: 400 });
        const updated = await editAnnouncement(body.data.id, body.data);
        return updated ? NextResponse.json(updated) : NextResponse.json({ error: 'Announcement not found' }, { status: 404 });
    });
}

export function DELETE(request: Request) {
    return adminWrite(request, async () => {
        const id = new URL(request.url).searchParams.get('id');
        if (!id) return NextResponse.json({ error: 'ID is required' }, { status: 400 });
        await removeAnnouncement(id);
        return NextResponse.json({ success: true });
    });
}
