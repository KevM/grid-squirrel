// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createRatePlanClient } from '@/lib/rate-plan-client';
import { RatePlanChangeDialog } from './RatePlanChangeDialog';
import { timeline } from './rate-plan-test-fixtures';

afterEach(cleanup);

function openDialog() {
  const client = createRatePlanClient('site-1', vi.fn());
  const load = vi.spyOn(client, 'loadPublicPlans').mockImplementation(() => new Promise(() => {}));
  render(
    <RatePlanChangeDialog timeline={timeline()} intent={{ kind: 'change', scope: 'actual' }}
      client={client} now={new Date('2027-01-01T01:00:00Z')}
      onClose={vi.fn()} onApplied={vi.fn()} onTimelineUpdated={vi.fn()} />
  );
  return { start: screen.getByLabelText<HTMLInputElement>('Starts'), load };
}

it('commits a month and day on blur with the home’s year, even across New Year in UTC', () => {
  const { start, load } = openDialog();
  fireEvent.click(screen.getByLabelText('Ongoing'));
  fireEvent.keyDown(start, { key: '2' });
  fireEvent.change(start, { target: { value: '0102' } });
  expect(load).not.toHaveBeenCalled();
  fireEvent.blur(start);
  expect(start.value).toBe('01/02/2026');
  expect(load).toHaveBeenCalledWith('2026-01-02');
});

it('preserves an explicit leap year and waits for a valid end date', () => {
  const { start, load } = openDialog();
  fireEvent.click(screen.getByLabelText('On a date'));
  fireEvent.change(start, { target: { value: '2/29/2024' } });
  fireEvent.blur(start);
  const end = screen.getByLabelText<HTMLInputElement>('End date');
  for (const value of ['2/29', '2/28/2024', '3/1/2', '3/1/202']) {
    fireEvent.change(end, { target: { value } });
    fireEvent.blur(end);
    expect(load).not.toHaveBeenCalled();
  }
  fireEvent.change(end, { target: { value: '3/1' } });
  fireEvent.keyDown(end, { key: 'Enter' });
  expect(end.value).toBe('03/01/2026');
  expect(load).toHaveBeenCalledWith('2024-02-29');
});

it('loads a calendar selection immediately and clears it after an invalid edit', () => {
  const { load } = openDialog();
  fireEvent.click(screen.getByLabelText('Ongoing'));
  fireEvent.click(screen.getByRole('button', { name: 'Choose start date' }));
  fireEvent.change(screen.getByLabelText('Choose start date', { selector: 'input' }), {
    target: { value: '2026-05-01' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Type Date' }));
  const start = screen.getByLabelText<HTMLInputElement>('Starts');
  expect(start.value).toBe('05/01/2026');
  expect(load).toHaveBeenCalledWith('2026-05-01');
  fireEvent.change(start, { target: { value: '2/30' } });
  fireEvent.blur(start);
  expect(start.getAttribute('aria-invalid')).toBe('true');
  expect(screen.getByText('Choose the dates first.')).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(1);
});

it.each([
  ['1/2/25', '01/02/2025', '2025-01-02'],
  ['010225', '01/02/2025', '2025-01-02'],
  ['02/29/24', '02/29/2024', '2024-02-29'],
  ['01022025', '01/02/2025', '2025-01-02'],
])('expands %s only when the user commits the date', (typed, displayed, iso) => {
  const { start, load } = openDialog();
  fireEvent.click(screen.getByLabelText('Ongoing'));
  for (let length = 1; length <= typed.length; length++) {
    fireEvent.change(start, { target: { value: typed.slice(0, length) } });
    expect(load).not.toHaveBeenCalled();
  }
  fireEvent.keyDown(start, { key: 'Enter' });
  expect(start.value).toBe(displayed);
  expect(load).toHaveBeenCalledExactlyOnceWith(iso);
});

it.each(['throws', 'does nothing'])('exposes both native date fields when showPicker %s', mode => {
  const { start, load } = openDialog();
  fireEvent.change(start, { target: { value: '1/2/25' } });
  fireEvent.blur(start);
  fireEvent.click(screen.getByLabelText('On a date'));

  const showPicker = vi.fn(() => {
    if (mode === 'throws') throw new Error('Unavailable');
  });
  const prototype = HTMLInputElement.prototype;
  const original = Object.getOwnPropertyDescriptor(prototype, 'showPicker');
  Object.defineProperty(prototype, 'showPicker', { value: showPicker, configurable: true });
  try {
    for (const name of ['Choose start date', 'Choose end date']) {
      fireEvent.click(screen.getByRole('button', { name }));
      const picker = screen.getByLabelText<HTMLInputElement>(name, { selector: 'input' });
      if (name === 'Choose start date') {
        expect(picker.min).toBe('2015-01-01');
        expect(picker.max).toBe('2027-12-31');
      }
      expect(picker.tabIndex).toBe(0);
      expect(picker.getAttribute('aria-hidden')).not.toBe('true');
      expect(document.activeElement).toBe(picker);
      if (name === 'Choose start date') expect(picker.value).toBe('2025-01-02');
      else fireEvent.change(picker, { target: { value: '2025-01-31' } });
      fireEvent.click(screen.getByRole('button', { name: 'Type Date' }));
    }
    expect(showPicker).toHaveBeenCalledTimes(2);
  } finally {
    if (original) Object.defineProperty(prototype, 'showPicker', original);
    else Reflect.deleteProperty(prototype, 'showPicker');
  }
  expect(screen.getByLabelText<HTMLInputElement>('Starts').value).toBe('01/02/2025');
  expect(screen.getByLabelText<HTMLInputElement>('End date').value).toBe('01/31/2025');
  expect(load).toHaveBeenCalledWith('2025-01-02');
});

it('discards a pending review as soon as typing starts and lets suggestions replace the draft', () => {
  const client = createRatePlanClient('site-1', vi.fn());
  vi.spyOn(client, 'previewSelection').mockImplementation(() => new Promise(() => {}));
  const site = timeline();
  render(
    <RatePlanChangeDialog timeline={site} intent={{ kind: 'restore', period: site.periods[0] }}
      client={client} now={new Date('2027-01-01T01:00:00Z')}
      onClose={vi.fn()} onApplied={vi.fn()} onTimelineUpdated={vi.fn()} />
  );
  fireEvent.click(screen.getByText('Use These Dates'));
  fireEvent.click(screen.getByText('Review Change'));
  expect(screen.getByText('Preparing your review…')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Starts'), { target: { value: '2/' } });
  expect(screen.queryByText('Preparing your review…')).toBeNull();
  fireEvent.click(screen.getByText('Use These Dates'));
  expect(screen.getByLabelText<HTMLInputElement>('Starts').value).toBe('01/01/2026');
});

it('accepts the original end date when the start is moved before it', () => {
  const { start, load } = openDialog();
  fireEvent.click(screen.getByLabelText('On a date'));
  const end = screen.getByLabelText('End date');
  for (const [field, value] of [[start, '3/10'], [end, '3/5']] as const) {
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
  }
  expect(load).not.toHaveBeenCalled();
  fireEvent.change(start, { target: { value: '3/1' } });
  fireEvent.blur(start);
  expect(end.getAttribute('aria-invalid')).toBe('false');
  expect(load).toHaveBeenCalledExactlyOnceWith('2026-03-01');
});
