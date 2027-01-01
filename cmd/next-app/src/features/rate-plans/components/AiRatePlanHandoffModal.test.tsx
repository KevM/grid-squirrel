// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AiRatePlanHandoffModal } from './AiRatePlanHandoffModal';
import { timeline } from './rate-plan-test-fixtures';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('discards a late preview after edits even when the same text is pasted again', async () => {
  const pending = Promise.withResolvers<Response>();
  vi.stubGlobal('fetch', vi.fn().mockReturnValueOnce(pending.promise));
  const view = render(<AiRatePlanHandoffModal timeline={timeline()} isOpen onClose={vi.fn()} onApplied={vi.fn()} />);
  fireEvent.click(view.getByText(/2. Import AI Reply/));
  const input = view.getByRole('textbox');
  fireEvent.change(input, { target: { value: 'first' } });
  fireEvent.click(view.getByText('Preview Changes'));
  expect(view.getByText('Previewing...')).toBeTruthy();
  fireEvent.change(input, { target: { value: 'second' } });
  fireEvent.change(input, { target: { value: 'first' } });
  await act(async () => {
    pending.resolve(Response.json({ error: 'obsolete preview' }, { status: 400 }));
  });
  expect(view.queryByText('obsolete preview')).toBeNull();
  expect(view.getByText('Preview Changes')).toBeTruthy();
});
