/** Use five decimals throughout review and Tesla sync, including normalization of negative zero. */
export function roundRate(value: number): number {
  const rounded = Math.round(value * 100_000) / 100_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}
