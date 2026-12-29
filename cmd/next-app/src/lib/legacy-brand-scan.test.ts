import { describe, expect, it } from 'vitest';
import { findLegacyBrandStrings } from './legacy-brand-scan';
import { BRAND_NAME, TRANSITION_COPY } from './brand';

const scan = (source: string, file = 'x.tsx') => findLegacyBrandStrings(source, file);

describe('findLegacyBrandStrings', () => {
  it('flags user-facing names in string literals', () => {
    expect(scan("const a = 'Open pwusage to refresh';")).toEqual([
      { line: 1, text: 'Open pwusage to refresh' },
    ]);
  });

  it('flags JSX text', () => {
    expect(scan('const a = <p>About Powerwall Usage</p>;')).toHaveLength(1);
  });

  it('flags possessives and sentence ends', () => {
    expect(scan("const a = 'PWUsage’s plan';")).toHaveLength(1);
    expect(scan("const a = 'pwusage.';")).toHaveLength(1);
  });

  it('flags template literal parts', () => {
    expect(scan('const a = `hello pwusage ${x}`;')).toHaveLength(1);
    expect(scan('const a = `${x} pwusage ${y} end`;')).toHaveLength(1);
    expect(scan('const a = `${x} pwusage`;')).toHaveLength(1);
    expect(scan('const a = `pwusage`;')).toHaveLength(1);
  });

  it('reports the line number', () => {
    expect(scan("const a = 1;\nconst b = 'pwusage';")[0].line).toBe(2);
  });

  it.each([
    'https://pwusage.fm.rodeo/x',
    'pwusage://auth/callback',
    'urn:pwusage:integrations:v1',
    'pwusage-rate-plan-handoff/v1',
    'X-PWUsage-App-Version',
    'PWUSAGE_TOKEN',
    'pwusage:history-changed',
    'pwusage_last_site_tab',
  ])('ignores kept identifier %s', (s) => {
    expect(scan(`const a = '${s}';`)).toEqual([]);
  });

  it('ignores comments', () => {
    expect(scan('// pwusage comment\nconst a = 1;')).toEqual([]);
    expect(scan('/** PWUsage */\nconst a = 1;')).toEqual([]);
  });

  it('ignores the new name', () => {
    expect(scan("const a = 'Grid Squirrel';")).toEqual([]);
  });
});

describe('brand constants', () => {
  it('exposes the brand name and transition copy', () => {
    expect(BRAND_NAME).toBe('Grid Squirrel');
    expect(TRANSITION_COPY.supportQuestion).toBe('Why does Tesla list an app called “pwusage”?');
    expect(TRANSITION_COPY.signInNote).toBe('Tesla may ask you to allow Grid Squirrel.');
    expect(TRANSITION_COPY.supportAnswer).toBe('PWUsage was our original name. Older Tesla connections may still appear as “pwusage” until you reconnect. New connections use Grid Squirrel.');
    expect(TRANSITION_COPY.teslaAppListing).toBe('Older connections may appear as “pwusage”.');
  });
});
