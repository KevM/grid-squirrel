import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SolarAnalysisSnapshot } from '../contracts/solar-analysis-contract';
import { SavingsResults } from './SavingsResults';

describe('SavingsResults history note', () => {
  it('places the gate line inside the Savings panel', () => {
    const snapshot = { currency: 'USD', savingsUnavailable: 'no_history', savings: undefined } as unknown as SolarAnalysisSnapshot;
    const html = renderToStaticMarkup(
      <SavingsResults snapshot={snapshot} surface="bill" timeZone="UTC"
        historyNote={<p>Your full history loads once you’ve used Grid Squirrel on 7 days. 3 so far.</p>} />,
    );
    expect(html).toContain('Savings needs energy history.');
    expect(html).toContain('Your full history loads once you’ve used Grid Squirrel on 7 days. 3 so far.');
  });
});
