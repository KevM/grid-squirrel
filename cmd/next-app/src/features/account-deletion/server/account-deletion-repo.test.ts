import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as accountRemoval from './account-deletion-repo';
import { ActiveBatterySaverError } from './account-deletion-repo';

const db = vi.hoisted(() => ({ connect: vi.fn(), query: vi.fn(), release: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { connect: db.connect, query: db.query } }));
vi.mock('@/features/battery-saver/server/reserve-checks', () => ({ RESERVE_CHECK_SUPERSEDED: 'false' }));

describe('account deletion transaction', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        db.connect.mockResolvedValue(db);
    });

    it('only returns masked member labels during deletion review', async () => {
        db.query.mockResolvedValueOnce({ rows: [{
            id: 'home', name: 'Home', shared: true, has_other_usable_member: true,
            other_members: [{ name: 'Rae', email: 'rae@example.test' }], original_reserve: null,
        }] });
        const [home] = await accountRemoval.getSitesForDeletion('leaver');
        expect(home.otherMembers).toEqual(['Rae · r***@e***']);
    });

    it('removes only the account’s attributed places even without current memberships', async () => {
        db.query.mockResolvedValue({ rowCount: 1, rows: [] });
        await accountRemoval.deleteAccount('former-member');
        expect(db.query).toHaveBeenCalledWith(
            'DELETE FROM "SiteIgnoredLocation" WHERE created_by_user_id = $1', ['former-member'],
        );
    });

    it('rolls back account removal if personal place cleanup fails', async () => {
        db.query.mockImplementation(async (sql: string) => {
            if (sql.includes('SiteIgnoredLocation')) throw new Error('cleanup failed');
            return { rowCount: 1, rows: [] };
        });
        await expect(accountRemoval.deleteAccount('former-member')).rejects.toThrow('cleanup failed');
        expect(db.query).toHaveBeenLastCalledWith('ROLLBACK');
        expect(db.release).toHaveBeenCalledOnce();
    });

    it('preserves the original failure and discards the connection if rollback fails', async () => {
        db.query.mockImplementation(async (sql: string) => {
            if (sql === 'ROLLBACK') throw new Error('lost connection');
            if (sql.includes('SiteIgnoredLocation')) throw new Error('cleanup failed');
            return { rowCount: 1, rows: [] };
        });
        await expect(accountRemoval.deleteAccount('former-member')).rejects.toThrow('cleanup failed');
        expect(db.release).toHaveBeenCalledWith(true);
    });

    it('rejects a nonempty legacy selection before acquiring a connection', async () => {
        await expect(accountRemoval.deleteAccount('leaver', ['home'])).rejects.toThrow('Invalid deletion selection');
        expect(db.connect).not.toHaveBeenCalled();
    });

    it.each(['shared', 'handoff lost', 'pending readback', 'last member'])('checks %s under the site lock', async scenario => {
        const statements: string[] = [];
        db.query.mockImplementation(async (sql: string) => {
            statements.push(sql.trim());
            if (sql.includes('AS has_other_usable_member')) {
                return { rows: [{
                    id: 'home', claim_key: 'home',
                    has_other_usable_member: scenario === 'shared' || scenario === 'handoff lost',
                }] };
            }
            if (sql.includes("status = 'restored'") && scenario === 'pending readback') return { rows: [{ id: '1' }] };
            if (sql.includes('NOT EXISTS') && scenario !== 'shared') return { rows: [{ id: 'home' }] };
            return { rowCount: 1, rows: [] };
        });
        const result = accountRemoval.deleteAccount('leaver');
        if (scenario === 'handoff lost') {
            await expect(result).rejects.toBeInstanceOf(ActiveBatterySaverError);
            expect(statements.at(-1)).toBe('ROLLBACK');
        } else if (scenario === 'pending readback') {
            expect(await result).toBe('awaiting_readback');
            expect(statements.some(sql => sql.startsWith('DELETE'))).toBe(false);
        } else {
            const last = scenario === 'last member';
            expect(await result).toEqual({
                deletedSiteIds: last ? ['home'] : [],
                survivingSiteIds: last ? [] : ['home'],
            });
            expect(statements).toContain('DELETE FROM "SiteMember" WHERE user_id = $1');
            expect(statements.at(-1)).toBe('COMMIT');
        }
        const lock = statements.findIndex(sql => sql.includes('FROM "Site" s') && sql.includes('FOR UPDATE'));
        expect(lock).toBeGreaterThan(0);
        expect(statements.findIndex(sql => sql.includes('AS has_other_usable_member'))).toBeGreaterThan(lock);
        expect(statements.some(sql => sql.startsWith('DELETE FROM "EnergyDayArchive"'))).toBe(scenario === 'last member');
        expect(statements.some(sql => sql.startsWith('DELETE FROM "Site"'))).toBe(scenario === 'last member');
    });
});
