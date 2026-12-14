import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_ICONS } from './app-icons';

const publicDir = path.resolve(import.meta.dirname, '../../public');

describe('APP_ICONS', () => {
    it('gives the browser tab a light icon and a dark one', () => {
        expect(APP_ICONS.icon).toEqual([
            { url: '/brand/favicon-light.png', type: 'image/png', sizes: '512x512', media: '(prefers-color-scheme: light)' },
            { url: '/brand/favicon-dark.png', type: 'image/png', sizes: '512x512', media: '(prefers-color-scheme: dark)' },
        ]);
    });

    it('points at files that exist', () => {
        for (const { url } of APP_ICONS.icon) {
            expect(existsSync(path.join(publicDir, url))).toBe(true);
        }
    });

    it('leaves no app/icon.png behind, which would replace these links', () => {
        expect(existsSync(path.resolve(import.meta.dirname, '../app/icon.png'))).toBe(false);
    });

    it('keeps /icon.png, which the MCP server and share cards link to', () => {
        expect(existsSync(path.join(publicDir, 'icon.png'))).toBe(true);
    });
});
