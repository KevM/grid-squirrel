import sharp from 'sharp';
import { isTrustedAdminWrite } from '@/lib/request-security';

import { put } from '@vercel/blob';
import { NextResponse } from 'next/server';
import { isUserAdmin } from '@/lib/auth-checks';

const MAX_BYTES = 4 * 1024 * 1024;
const formats = new Map([['png', 'png'], ['jpg', 'jpeg'], ['jpeg', 'jpeg'], ['webp', 'webp']]);

async function readImage(request: Request, filename: string): Promise<Buffer | 413 | 415> {
    const format = formats.get(/\.([a-z]+)$/i.exec(filename)?.[1].toLowerCase() ?? '');
    if (!format || request.headers.get('content-type')?.split(';')[0].toLowerCase() !== 'image/' + format) return 415;
    if (Number(request.headers.get('content-length')) > MAX_BYTES) return 413;

    const reader = request.body!.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BYTES) {
            await reader.cancel();
            return 413;
        }
        chunks.push(value);
    }

    try {
        const image = sharp(Buffer.concat(chunks), { limitInputPixels: 16_000_000, failOn: 'warning' });
        const metadata = await image.metadata();
        if (metadata.format !== format || (metadata.pages ?? 1) > 1) return 415;
        // Re-encode to strip metadata and discard any trailing non-image content.
        const clean = await image.toBuffer();
        return clean.length > MAX_BYTES ? 413 : clean;
    } catch {
        return 415;
    }
}

export async function POST(request: Request) {
    if (!isTrustedAdminWrite(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    const isAdmin = await isUserAdmin();
    if (!isAdmin) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    try {
        const { searchParams } = new URL(request.url);
        const filename = searchParams.get('filename');

        if (!filename || !request.body) {
            return NextResponse.json({ error: 'Filename and body are required' }, { status: 400 });
        }

        if (filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
            return NextResponse.json({ error: 'Invalid filename' }, { status: 400 });
        }

        const token = (process.env.VERCEL_ENV === 'production'
            ? process.env.PROD_ANNOUNCEMENTS_BLOB_READ_WRITE_TOKEN
            : process.env.DEV_ANNOUNCEMENTS_BLOB_READ_WRITE_TOKEN)?.trim();
        if (!token) {
            return NextResponse.json({ error: 'Image uploads are unavailable.' }, { status: 503 });
        }

        const image = await readImage(request, filename);
        if (typeof image === 'number') {
            return NextResponse.json({ error: image === 413 ? 'Image exceeds 4 MiB' : 'Use a valid PNG, JPEG or WebP image' }, { status: image });
        }
        const blob = await put(`system-announcements/${filename}`, image, {
            access: 'public',
            token,
        });

        return NextResponse.json({ url: blob.url });
    } catch {
        console.error('Announcement image upload failed.');
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
