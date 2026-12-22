'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Form';
import { isCalendarDate } from '@/lib/rate-plan-editor';
import { useDeferredCommit } from '@/lib/use-deferred-commit';

// Native date fields expose an empty value until every segment is filled, even
// when the browser displays a year. Keep typed input separate from the picker.
function parseDate(text: string, year: string): string {
  const value = text.trim();
  if (isCalendarDate(value)) return value;
  const parts = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/.exec(value)
    ?? /^(\d{2})(\d{2})(\d{2}|\d{4})?$/.exec(value);
  if (!parts) return '';
  const fullYear = parts[3]?.length === 2 ? `20${parts[3]}` : parts[3] ?? year;
  const date = `${fullYear}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
  return isCalendarDate(date) ? date : '';
}

interface Props {
  id: string;
  value: string;
  year: string;
  min: string;
  max?: string;
  onCommit: (date: string) => void;
}

export function RatePlanDateField({ id, value, year, min, max, onCommit }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  // A suggested range can replace an incomplete edit.
  if (invalid && value) {
    setInvalid(false);
    setDraft(null);
  }
  const picker = useRef<HTMLInputElement>(null);
  const [showNative, setShowNative] = useState(false);
  useLayoutEffect(() => {
    const input = picker.current;
    if (!showNative || !input) return;
    // Some browsers silently ignore showPicker. Leave the native control visible
    // and focused so it can also be operated directly.
    input.focus();
    try {
      input.showPicker?.();
    } catch {
      // The browser may require a tap on the input itself.
    }
  }, [showNative]);
  const calendar = useDeferredCommit(value, date => {
    setDraft(null);
    onCommit(date);
  }, date => !date || isCalendarDate(date));
  const commit = () => {
    if (draft === null) return;
    const date = parseDate(draft, year);
    setInvalid(!date && !!draft.trim());
    if (date || !draft.trim()) setDraft(null);
    if (date !== value) onCommit(date);
  };
  const label = id === 'rate-plan-start' ? 'Choose start date' : 'Choose end date';

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1">
        {!showNative && (
          <Input
            id={id}
            type="text"
            className="min-w-0"
            placeholder="MM/DD/YYYY"
            aria-invalid={invalid}
            aria-describedby={invalid ? id + '-error' : 'rate-plan-date-hint'}
            value={draft ?? value.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$2/$3/$1')}
            onChange={event => {
              setInvalid(false);
              setDraft(event.target.value);
            }}
            onBlur={commit}
            onKeyDown={event => {
              if (event.key === 'Enter') commit();
            }}
          />
        )}
        <Input
          ref={picker}
          type="date"
          id={showNative ? id : id + '-picker'}
          min={min}
          max={max}
          {...calendar}
          aria-label={label}
          tabIndex={showNative ? 0 : -1}
          aria-hidden={!showNative}
          className={showNative ? 'min-w-0' : 'hidden!'}
        />
        {showNative ? (
          <Button type="button" variant="outline" onClick={() => setShowNative(false)}>Type date</Button>
        ) : (
          <Button type="button" variant="outline" aria-label={label} onClick={() => {
            setDraft(null);
            setInvalid(false);
            setShowNative(true);
          }}>
            Calendar
          </Button>
        )}
      </div>
      {invalid && (
        <p id={id + '-error'} role="alert" className="text-xs text-gray-700 dark:text-gray-300">Enter a valid date as MM/DD, MM/DD/YY or MM/DD/YYYY.</p>
      )}
    </div>
  );
}
