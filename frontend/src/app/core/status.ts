import { Status } from './api';

/** CSS modifier for a diagnostic status (patients without ground truth: "none"). */
export function statusCss(status: string | null | undefined): string {
  switch (status) {
    case 'Solved': return 'solved';
    case 'Candidates': return 'candidates';
    case 'Unsolved': return 'unsolved';
    case 'Unknown': return 'unknown';
    default: return 'none';
  }
}

export function statusLabel(status: string | null | undefined): Status {
  return (status ?? 'Not provided') as Status;
}

/** "2026-11-17T03:29:00+00:00" -> "2026-11-17" */
export function shortDate(iso: string | null | undefined): string {
  return iso ? iso.slice(0, 10) : '';
}

export function sameGene(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && a.trim().toUpperCase() === b.trim().toUpperCase();
}
