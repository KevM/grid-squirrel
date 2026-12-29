import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findLegacyBrandStrings } from './legacy-brand-scan';

const SRC = join(__dirname, '..');

/** `relativePath:trimmedLiteral` entries where the old name is kept on purpose. */
const ALLOWED = new Set<string>([
  // TRANSITION_COPY names the old brand on purpose.
  'lib/brand.ts:Tesla will ask you to allow “pwusage”, our earlier name.',
  'lib/brand.ts:Why does Tesla call the app “pwusage”?',
  'lib/brand.ts:PWUsage was our original name. You may still see it when you connect your Tesla account or review your connected apps.',
  'lib/brand.ts:PWUsage is now Grid Squirrel. Your account stays the same.',
  'lib/brand.ts:PWUsage has moved to gridsquirrel.app.',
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
      // These notices go to people who only know the old name.
      if (rel === 'lib/email/announcements/legacy-reconnect.ts') continue;
      for (const hit of findLegacyBrandStrings(readFileSync(file, 'utf8'), file)) {
        if (!ALLOWED.has(`${rel}:${hit.text}`)) offenders.push(`${rel}:${hit.line} ${hit.text}`);
      }
    }
    expect(offenders, `${offenders.length} legacy hits:\n${offenders.join('\n')}`).toEqual([]);
  });
});
