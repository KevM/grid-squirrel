import type { SystemAnnouncement } from '../contracts/announcement';

const endpoint = '/api/announcements';

export async function listAnnouncements(signal: AbortSignal): Promise<SystemAnnouncement[]> {
    const response = await fetch(endpoint, { signal });
    if (!response.ok) throw new Error('Failed to load announcements');
    return response.json();
}

export async function saveAnnouncement(id: string | undefined, title: string, content: string, createdAt: string) {
    const response = await fetch(endpoint, {
        method: id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, title, content, createdAt: createdAt || undefined }),
    });
    if (!response.ok) throw new Error('Announcement save failed');
}

export async function deleteAnnouncement(id: string) {
    const response = await fetch(`${endpoint}?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!response.ok) throw new Error('Announcement delete failed');
}

export async function uploadImage(file: File) {
    const response = await fetch(`/api/upload?filename=${encodeURIComponent(file.name)}`, {
        method: 'POST', body: file,
    });
    if (response.status === 413) return { error: 'Choose an image smaller than 4 MiB.' } as const;
    if (response.status === 415) return { error: 'Choose a PNG, JPEG or WebP image.' } as const;
    if (!response.ok) throw new Error('Upload failed');
    const { url } = await response.json() as { url: string };
    return { markdown: `![${file.name}](${url})` } as const;
}
