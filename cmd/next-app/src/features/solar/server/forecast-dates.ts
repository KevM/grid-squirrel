export function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

export function toNullableDate(value: Date | string | null | undefined): Date | null {
  return value ? toDate(value) : null;
}
