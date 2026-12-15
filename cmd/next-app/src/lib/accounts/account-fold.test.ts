import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ACCOUNT_OWNERSHIP_COLUMNS } from './account-fold';

const MIGRATIONS = new URL('../../../db-migrations/', import.meta.url);

/** Each migration's text, oldest first (the file names start with a timestamp). */
const migrations = readdirSync(MIGRATIONS).filter(name => name.endsWith('.sql')).sort()
    .map(name => ({ name, sql: readFileSync(new URL(name, MIGRATIONS), 'utf8') }));

describe('ACCOUNT_OWNERSHIP_COLUMNS', () => {
    // The PostgreSQL tests build these tables themselves, so they cannot notice a table the real
    // schema has since dropped (IntegrationCredential was, and every connect then failed with 42P01).
    it.each(ACCOUNT_OWNERSHIP_COLUMNS.map(([table, column]) => [table, column]))(
        '"%s"."%s" still exists after the latest migration', (table, column) => {
            let exists = false;
            let hasColumn = false;
            for (const { sql } of migrations) {
                if (new RegExp(`CREATE TABLE (IF NOT EXISTS )?(public\\.)?"${table}"\\s*\\(`, 'i').test(sql)) {
                    exists = true;
                    const body = sql.slice(sql.search(new RegExp(`CREATE TABLE (IF NOT EXISTS )?(public\\.)?"${table}"`, 'i')));
                    hasColumn ||= new RegExp(`\\b${column}\\b`).test(body.slice(0, body.indexOf(');')));
                }
                if (new RegExp(`ALTER TABLE (IF EXISTS )?(public\\.)?"${table}"[^;]*ADD COLUMN (IF NOT EXISTS )?"?${column}\\b`, 'i').test(sql)) hasColumn = true;
                if (new RegExp(`DROP TABLE (IF EXISTS )?(public\\.)?"${table}"`, 'i').test(sql)) { exists = false; hasColumn = false; }
            }
            expect(exists).toBe(true);
            expect(hasColumn).toBe(true);
        });
});
