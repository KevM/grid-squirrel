import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { examples } from './examples';

const folder = () => join(process.cwd(), 'emails');

/** The preview and test commands pick an email by name, so a name must be safe and never match a sample. */
export function checkEmailNames(names: string[]): string[] {
    for (const name of names) {
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || examples.some(e => e.kind === name)) {
            throw new Error(`Rename emails/${name}.md. A name needs lowercase letters, numbers and hyphens, and can't match a sample notice`);
        }
    }
    return names;
}

/** Every email in `emails/`, without the extension. */
export function emailNames(): string[] {
    return checkEmailNames(readdirSync(folder()).filter(f => f.endsWith('.md') && f !== 'README.md').map(f => f.slice(0, -3)));
}

export function readEmail(name: string): string {
    if (!emailNames().includes(name)) throw new Error('Expected the name of a file in emails/');
    return readFileSync(join(folder(), `${name}.md`), 'utf8');
}
