import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findLegacyBrandStrings } from './legacy-brand-scan';

const SRC = join(__dirname, '..');

/** `relativePath:trimmedLiteral` entries where the old name is kept on purpose. */
const ALLOWED = new Set<string>([
  // TRANSITION_COPY names the old brand on purpose (deleted in one change at step 2).
  'lib/brand.ts:Tesla will ask you to allow “pwusage”. That’s us, Grid Squirrel’s earlier name.',
  'lib/brand.ts:Why does the address say pwusage?',
  'lib/brand.ts:Grid Squirrel used to be called PWUsage. We’re keeping pwusage.fm.rodeo for now so your sign-in, TRMNL display and connected apps keep working. When we move to gridsquirrel.app, the old links will still work.',
  'lib/brand.ts:Grid Squirrel was called PWUsage. Same app, same account, and the same address for now.',
  'lib/brand.ts:You’re in the right place. Grid Squirrel lives at pwusage.fm.rodeo while we finish the move.',
  'lib/brand.ts:Tesla lists us as “pwusage”.',
  'lib/brand.ts:PWUsage',
  // MCP server `name` is a client-visible identifier kept on purpose (its `title` is the brand).
  'lib/mcp/server.ts:pwusage',
  // Axiom `service` field is a dataset identifier kept on purpose.
  'lib/observability.ts:pwusage',
]);

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

describe('legacy brand guard', () => {
  it('finds no user-facing legacy name outside ALLOWED', () => {
    const offenders: string[] = [];
    for (const file of walk(SRC)) {
      const rel = relative(SRC, file);
      if (rel === 'lib/legacy-brand-scan.ts') continue;
      for (const hit of findLegacyBrandStrings(readFileSync(file, 'utf8'), file)) {
        if (!ALLOWED.has(`${rel}:${hit.text}`)) offenders.push(`${rel}:${hit.line} ${hit.text}`);
      }
    }
    expect(offenders, `${offenders.length} legacy hits:\n${offenders.join('\n')}`).toEqual([]);
  });
});
