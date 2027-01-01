import type { Metadata } from 'next';
import { socialMetadata } from '@/lib/social-metadata';
import { BRAND_NAME } from '@/lib/brand';

export const DEFAULT_NEWS_DESCRIPTION = 'Release notes and service announcements from Grid Squirrel.';
const NEWS_TITLE = `News & Announcements | ${BRAND_NAME}`;

function getFirstParagraph(markdown: string): string {
    const paragraphs = markdown
        .split(/\n\s*\n/)
        .map((p) => p.trim())
        .filter((p) => p.length > 0);

    if (paragraphs.length === 0) {
        return '';
    }

    return paragraphs[0]
        .replace(/!\[[^\]]*]\([^)]*\)/g, '')
        .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/^#{1,6}\s*/gm, '')
        .replace(/[*_~]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function getDescription(content?: string): string {
    if (!content) {
        return DEFAULT_NEWS_DESCRIPTION;
    }

    const firstParagraph = getFirstParagraph(content);
    if (!firstParagraph) {
        return DEFAULT_NEWS_DESCRIPTION;
    }

    return firstParagraph.slice(0, 200);
}

interface PostImage {
    url: string;
    alt: string;
}

function getFirstImage(markdown?: string): PostImage | undefined {
    if (!markdown) {
        return undefined;
    }

    const match = markdown.match(/!\[([^\]]*)]\(([^)\s]+)(?:\s+"[^"]*")?\)/);
    if (!match?.[2]) {
        return undefined;
    }

    const candidate = match[2].trim();
    if (candidate.startsWith('http://') || candidate.startsWith('https://') || candidate.startsWith('/')) {
        return { url: candidate, alt: match[1].trim() };
    }

    return undefined;
}

function newsMetadata(description: string, postImage?: PostImage): Metadata {
    return {
        title: NEWS_TITLE,
        description,
        // A large card only when the latest post has its own image; otherwise the small default.
        ...socialMetadata({
            title: NEWS_TITLE,
            description,
            hero: postImage && { url: postImage.url, alt: postImage.alt, size: null },
        }),
    };
}

export function announcementMetadata(content?: string) {
    return newsMetadata(getDescription(content), getFirstImage(content));
}
