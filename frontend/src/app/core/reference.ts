/* Formatting gnomAD numbers the way the gnomAD browser writes them. null = not in the file. */

export const DASH = '—';

export function fmtCount(n: number | null | undefined): string {
  return n === null || n === undefined ? DASH : n.toLocaleString('en-US');
}

/** Allele frequency: 0, 4.78e-5 below 0.001, else three significant digits (0.0123). */
export function fmtAf(x: number | null | undefined): string {
  if (x === null || x === undefined) return DASH;
  if (x === 0) return '0';
  if (x < 1e-3) return x.toExponential(2).replace(/\.?0+e/, 'e');      // 5.00e-6 -> 5e-6
  return String(Number(x.toPrecision(3)));
}

export function fmtFixed(x: number | null | undefined, digits: number): string {
  return x === null || x === undefined ? DASH : x.toFixed(digits);
}
