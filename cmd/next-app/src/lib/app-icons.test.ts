import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_ICONS } from './app-icons';

const publicDir = path.resolve(import.meta.dirname, '../../public');

describe('APP_ICONS', () => {
    it('gives the browser tab a light icon and a dark one', () => {
        expect(APP_ICONS.icon).toEqual([
            { url: '/brand/favicon-light.png', type: 'image/png', sizes: '64x64', media: '(prefers-color-scheme: light)' },
            { url: '/brand/favicon-dark.png', type: 'image/png', sizes: '64x64', media: '(prefers-color-scheme: dark)' },
        ]);
    });

    it('points at files that exist', () => {
        for (const { url } of APP_ICONS.icon) {
            expect(existsSync(path.join(publicDir, url))).toBe(true);
        }
    });

    // A tab shows 16-32 px; a 512 px favicon cost every first visit ~160 KB.
    it('declares sizes that match small files', () => {
        for (const { url, sizes } of APP_ICONS.icon) {
            const file = path.join(publicDir, url);
            const png = readFileSync(file);
            // IHDR width and height, big-endian, right after the 8-byte signature and chunk header.
            expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(sizes);
            expect(statSync(file).size).toBeLessThan(16 * 1024);
        }
    });

    it('leaves no app/icon.png behind, which would replace these links', () => {
        expect(existsSync(path.resolve(import.meta.dirname, '../app/icon.png'))).toBe(false);
    });

    it('keeps /icon.png, which the MCP server and share cards link to', () => {
        expect(existsSync(path.join(publicDir, 'icon.png'))).toBe(true);
    });

    // Social metadata declares 1024x1024; keep the size, but palette-compressed (was 507 KB).
    it('keeps /icon.png at 1024 px and under 80 KB', () => {
        const file = path.join(publicDir, 'icon.png');
        const png = readFileSync(file);
        expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe('1024x1024');
        expect(statSync(file).size).toBeLessThan(80 * 1024);
    });
});
