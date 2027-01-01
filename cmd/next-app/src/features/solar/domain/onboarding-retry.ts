export const PARTIAL_RETRIES = 3;

export function retryTime(now: Date, attempt: number, busy = false) {
  const base = busy ? 30 : 60;
  const cap = busy ? 900 : 3600;
  const seconds = Math.min(base * 2 ** Math.max(attempt - 1, 0), cap);
  return new Date(now.getTime() + seconds * 1000);
}

export function incompleteSlice(now: Date, failures: number, totalWindows: number) {
  if (totalWindows === 0) return { reason: 'busy', until: retryTime(now, failures, true) } as const;
  if (failures < PARTIAL_RETRIES) return null;
  return { reason: 'retrying', until: retryTime(now, failures - PARTIAL_RETRIES + 1) } as const;
}
