import { OrganSystem, PhenotypeTerm, Sex } from './api';

/** Sex as shown in the list and on the sample page; null when not given. */
export function sexLabel(sex: Sex | null | undefined): string | null {
  switch (sex) {
    case 'male': return 'Male';
    case 'female': return 'Female';
    case 'unknown': return 'Unknown';
    default: return null;
  }
}

/** Hover text for one organ-system icon: the system, then the sample's terms in it. */
export function systemTip(system: OrganSystem, terms: string[] | undefined): string {
  if (!terms?.length) return `${system.label}: no HPO terms`;
  return `${system.label}: ${terms.length} HPO term${terms.length > 1 ? 's' : ''}\n` + terms.map((t) => `· ${t}`).join('\n');
}

/** "hp/releases/2023-10-09" or "2023-10-09" -> "HPO 2023-10-09"; '' when unknown. */
export function hpoRelease(version: string | null | undefined): string {
  return version ? `HPO ${version.replace(/\/+$/, '').split('/').pop()}` : '';
}

/** Sex as a short chip text on the sample page. */
export function sexChip(sex: Sex | null | undefined): string {
  const s = sexLabel(sex);
  return s === 'Unknown' ? 'Sex unknown' : (s ?? 'Sex not given');
}

/** The organ systems a sample's terms fall in, in display order, each with its terms. */
export interface PhenotypeTile { system: OrganSystem; terms: PhenotypeTerm[]; }

export function phenotypeTiles(terms: PhenotypeTerm[], systems: OrganSystem[]): PhenotypeTile[] {
  const by = new Map<string, PhenotypeTerm[]>();
  for (const t of terms) for (const s of t.systems) by.set(s, [...(by.get(s) ?? []), t]);
  return systems.filter((s) => by.has(s.key)).map((s) => ({ system: s, terms: by.get(s.key)! }));
}

/** "12 HPO terms in 8 organ systems"; "No HPO terms". */
export function hpoCountText(nTerms: number, nSystems: number): string {
  if (!nTerms) return 'No HPO terms';
  const terms = `${nTerms} HPO term${nTerms === 1 ? '' : 's'}`;
  return nSystems ? `${terms} in ${nSystems} organ system${nSystems === 1 ? '' : 's'}` : terms;
}
