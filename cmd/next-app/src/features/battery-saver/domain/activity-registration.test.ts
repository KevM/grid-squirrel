import { describe, expect, it } from 'vitest';
import { canRegisterActivity } from './activity-registration';

describe('Live Activity eligibility', () => {
  const now = Date.UTC(2026, 4, 1, 12);
  const cutoff = now - 4 * 60 * 60 * 1000;
  const ended = { latest: true, status: 'restored', restored_at: new Date(cutoff) };

  it('includes exactly four hours and rejects older or unknown end times', () => {
    expect(canRegisterActivity(ended, now)).toBe(true);
    expect(canRegisterActivity(ended, now + 1)).toBe(false);
    expect(canRegisterActivity({ ...ended, restored_at: null }, now)).toBe(false);
  });

  it('requires the latest hold even when active', () => {
    const active = { ...ended, status: 'active', restored_at: null };
    expect(canRegisterActivity(active, now)).toBe(true);
    expect(canRegisterActivity({ ...active, latest: false }, now)).toBe(false);
    expect(canRegisterActivity({ ...ended, latest: false }, now)).toBe(false);
  });
});
