// Native date editors zero-pad a partially typed year (202 becomes 0202).
// Require a complete four-digit year before loading or submitting a range.
const ISO_DATE_RE = /^[1-9]\d{3}-\d{2}-\d{2}$/;

export function isCalendarDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  return check.getUTCFullYear() === y && check.getUTCMonth() + 1 === m && check.getUTCDate() === d;
}

// Native date fields expose an empty value until every segment is filled, even
// when the browser displays a year. Keep typed input separate from the picker.
export function parseDate(text: string, year: string): string {
  const value = text.trim();
  if (isCalendarDate(value)) return value;
  const parts = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/.exec(value)
    ?? /^(\d{2})(\d{2})(\d{2}|\d{4})?$/.exec(value);
  if (!parts) return '';
  const fullYear = parts[3]?.length === 2 ? `20${parts[3]}` : parts[3] ?? year;
  const date = `${fullYear}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
  return isCalendarDate(date) ? date : '';
}
