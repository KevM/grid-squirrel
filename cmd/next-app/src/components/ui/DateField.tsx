'use client';

import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { parseDate } from '@/lib/calendar-date';
import { useDeferredCommit } from '@/lib/use-deferred-commit';
import { Button } from './Button';
import { Input } from './Form';

interface Props {
  id: string;
  label: string;
  value: string;
  /** Current year on the home's calendar. */
  year: string;
  required?: boolean;
  /** Keep rejected drafts local so switching editors restores the last committed value. */
  preserveOnInvalid?: boolean;
  min?: string;
  max?: string;
  hintId?: string;
  onEdit?: () => void;
  /** Compact navigator caption while the field is idle. */
  displayLabel?: string;
  /** ISO draft or empty if cleared/malformed. The caller validates its range before applying. */
  onCommit: (date: string) => void;
}

function displayDate(value: string) {
  return value.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$2/$3/$1');
}

export function DateField({ id, label, value, year, required, min, max, hintId, displayLabel, preserveOnInvalid, onEdit, onCommit }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [previous, setPrevious] = useState(value);
  // Navigation or suggested dates replace even an uncommitted edit. A rejected
  // date clears the parent's value but keeps the user's text for correction.
  if (previous !== value) {
    setPrevious(value);
    if (!invalid || value) {
      setDraft(null);
      setInvalid(false);
    }
  }
  const field = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [showNative, setShowNative] = useState(false);
  useLayoutEffect(() => {
    const input = picker.current;
    if (!showNative || !input) return;
    // Browsers can silently ignore showPicker. Keep the native field operable.
    input.focus();
    try {
      input.showPicker?.();
    } catch {
      // Some browsers require a tap on the input itself.
    }
  }, [showNative]);

  const switchMode = () => {
    // Neither editor should inherit the other editor's rejected draft.
    setDraft(null);
    setInvalid(false);
    setShowNative(!showNative);
  };
  const rangeError = (date: string) => {
    if (date && min && date < min) return `Choose ${displayDate(min)} or later.`;
    if (date && max && date > max) return `Choose ${displayDate(max)} or earlier.`;
    return '';
  };
  const commit = (raw: string) => {
    const date = parseDate(raw, year);
    // A real date can become valid when the other endpoint changes. Keep it
    // in the draft range so both fields revalidate without a second edit.
    const incomplete = showNative && picker.current?.validity.badInput;
    const malformed = !!incomplete || (!!raw.trim() && !date);
    const keepAccepted = displayLabel || preserveOnInvalid;
    const rejected = malformed || (!!keepAccepted && !!rangeError(date));
    setInvalid(rejected);
    setDraft(rejected ? raw : null);
    if (rejected && keepAccepted) return;
    if (date !== value) onCommit(date);
  };
  const error = invalid
    ? rangeError(parseDate(draft ?? '', year)) || 'Enter a valid date as MM/DD, MM/DD/YY or MM/DD/YYYY.'
    : rangeError(value);
  const describedBy = error ? id + '-error' : hintId ?? id + '-hint';
  useLayoutEffect(() => {
    // An invalid optional date must not submit as an intentional blank.
    field.current?.setCustomValidity(error || (draft !== null ? 'Finish entering the date.' : ''));
    picker.current?.setCustomValidity(showNative ? error : '');
  }, [draft, error, showNative]);

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1">
        {!showNative && (
          <div className="relative min-w-0 flex-1">
            <Input
              ref={field}
              id={id}
              type="text"
              className={displayLabel ? 'peer min-w-0 px-1! text-center' : 'min-w-0'}
              placeholder="MM/DD/YYYY"
              required={required}
              aria-label={displayLabel ? label : undefined}
              aria-invalid={!!error}
              aria-describedby={describedBy}
              value={draft ?? displayDate(value)}
              onChange={event => {
                onEdit?.();
                setInvalid(false);
                setDraft(event.target.value);
              }}
              onBlur={event => { if (draft !== null) commit(event.currentTarget.value); }}
              onKeyDown={event => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                commit(event.currentTarget.value);
              }}
            />
            {displayLabel && draft === null && (
              <span aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center justify-center rounded bg-bg-base text-sm font-semibold leading-5 text-gray-900 peer-focus:hidden dark:bg-slate-900 dark:text-white">
                {displayLabel}
              </span>
            )}
          </div>
        )}
        {showNative && (
          <NativeDateInput
            id={id}
            label={label}
            value={invalid && !displayLabel && draft !== null ? draft : value}
            min={min}
            max={max}
            required={required}
            picker={picker}
            describedBy={describedBy}
            invalid={!!error}
            retainDay={!!displayLabel}
            onEdit={onEdit}
            onCommit={commit}
          />
        )}
        {showNative ? (
          <Button type="button" appearance="glyph" className="shrink-0" aria-label="Type Date" title="Type Date" onClick={switchMode}>
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="2" y="5" width="20" height="14" rx="2" />
              <path d="M5 9h2m2 0h2m2 0h2m2 0h2M5 12h2m2 0h2m2 0h2m2 0h2M8 15h8" />
            </svg>
          </Button>
        ) : (
          <Button type="button" appearance="glyph" className="shrink-0"
            aria-label={displayLabel ? 'Open calendar' : label} title="Calendar"
            onClick={switchMode}
          >
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="5" width="18" height="16" rx="2" />
              <path d="M3 10h18M8 3v4m8-4v4" />
            </svg>
          </Button>
        )}
      </div>
      {!hintId && <span className="sr-only" id={id + '-hint'}>Enter MM/DD for {year}, MM/DD/YY or MM/DD/YYYY.</span>}
      {error && <p id={id + '-error'} role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</p>}
    </div>
  );
}

// Keep the browser's deferred edit inside one calendar session. Switching to
// text discards both the native input and any unfinished keyboard segments.
interface NativeDateProps extends Pick<Props, 'id' | 'label' | 'value' | 'min' | 'max' | 'required' | 'onEdit' | 'onCommit'> {
  picker: RefObject<HTMLInputElement | null>;
  describedBy: string;
  invalid: boolean;
  retainDay: boolean;
}

function NativeDateInput({ picker, id, label, value, min, max, required, invalid, describedBy, retainDay, onEdit, onCommit }: NativeDateProps) {
  // Send partial years through validation instead of reverting to a saved date.
  const calendar = useDeferredCommit(value, onCommit, () => true);
  return (
    <Input
      ref={picker}
      type="date"
      id={id}
      min={min}
      max={max}
      {...calendar}
      value={calendar.value || (retainDay ? value : '')}
      onBlur={event => {
        calendar.onBlur();
        // An incomplete segment and a cleared field both expose an empty
        // value, so React may never receive a change between the two.
        if (event.currentTarget.validity.badInput && !value) onCommit('');
      }}
      onInput={event => {
        const input = event.currentTarget;
        if (invalid && !value && !input.value && !input.validity.badInput) onCommit('');
      }}
      onChange={event => {
        onEdit?.();
        // The hook skips unchanged values. Re-selecting the original date
        // should still dismiss an error from a rejected edit.
        if (invalid && event.target.value === value && !event.target.validity.badInput) onCommit(value);
        calendar.onChange(event);
      }}
      onKeyDown={event => {
        calendar.onKeyDown(event);
        if (event.key === 'Enter') event.preventDefault();
      }}
      required={required}
      aria-label={label}
      aria-invalid={invalid}
      aria-describedby={describedBy}
      tabIndex={0}
      className="min-w-0 px-1!"
    />
  );
}
