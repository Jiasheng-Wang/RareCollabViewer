import { EvidenceModule, Layout, LayoutColumn, LayoutSection, VariantTable } from './api';

/*
 * Reading a RareCollab result for display. Same rules as the texome HTML reports.
 * Values arrive as JSON: numbers, strings, booleans or null (empty CSV cells).
 */

export type Value = string | number | boolean | null | undefined;

/** One candidate variant: column name -> value, plus its position in RareCollab's final order. */
export interface Variant {
  index: number;            // 0-based row in the result
  rank: string;             // PairWiseEntityRank (compound het pairs share a rank), else row number
  values: Record<string, Value>;
  ref: string | null;       // from varId chrom_pos_ref_alt
  alt: string | null;
  partners: string[];       // compound het partner varIds
}

export function toVariants(table: VariantTable): Variant[] {
  return table.data.map((row, index) => {
    const values: Record<string, Value> = {};
    table.columns.forEach((c, i) => (values[c] = row[i] as Value));
    const parts = String(values['varId'] ?? '').split('_');
    const rank = values['PairWiseEntityRank'];
    return {
      index,
      rank: isEmpty(rank) ? String(index + 1) : fmtInt(rank),
      values,
      ref: parts.length >= 4 ? parts[2] : null,
      alt: parts.length >= 4 ? parts.slice(3).join('_') : null,
      partners: partnersOf(values),
    };
  });
}

/** Compound het partners: the `partner` column, else parsed from compound_het_group_id (sample|gene|CH|varA|varB). */
function partnersOf(v: Record<string, Value>): string[] {
  if (!isEmpty(v['partner'])) return [String(v['partner'])];
  if (isEmpty(v['compound_het_group_id'])) return [];
  return String(v['compound_het_group_id']).split('|').slice(3).filter((x) => x && x !== String(v['varId']));
}

// ---- Values ----

export const isEmpty = (v: Value): v is null | undefined | '' => v === null || v === undefined || v === '';

/** Empty, or a number equal to 0 (used to fold the RNA block when it has nothing to show). */
export const isZeroOrEmpty = (v: Value) =>
  isEmpty(v) || (typeof v !== 'boolean' && String(v).trim() !== '' && Number(v) === 0);

export const isTrue = (v: Value) => v === true || v === 1 || String(v).toLowerCase() === 'true' || String(v) === '1';

export function fmtNum(v: Value): string {
  const n = Number(v);
  if (typeof v === 'boolean' || !Number.isFinite(n)) return fmtText(v);
  if (Number.isInteger(n)) return String(n);
  if (Math.abs(n) < 1e-3) return n.toExponential(2);
  return String(Number(n.toPrecision(4)));
}

export function fmtInt(v: Value): string {
  const n = Number(v);
  return typeof v !== 'boolean' && Number.isFinite(n) ? String(Math.round(n)) : fmtText(v);
}

export const fmtText = (v: Value): string => (typeof v === 'boolean' ? (v ? 'True' : 'False') : String(v ?? ''));

export function fmtField(c: LayoutColumn, v: Value): string {
  return c.kind === 'int' ? fmtInt(v) : c.kind === 'num' ? fmtNum(v) : fmtText(v);
}

// ---- Coded columns -> readable text (null = no data) ----

const ZYG: Record<number, string> = { 0: 'Unknown', 1: 'Heterozygous', 2: 'Homozygous' };

export function zygosity(v: Variant): string | null {
  const z = v.values['zyg'];
  return isEmpty(z) ? null : (ZYG[Math.round(Number(z))] ?? String(z));
}

export function inheritance(v: Variant): string | null {
  const d = v.values['dominant'], r = v.values['recessive'];
  if (isEmpty(d) && isEmpty(r)) return null;
  const dom = isTrue(d), rec = isTrue(r);
  return dom && rec ? 'Dominant and recessive' : dom ? 'Dominant' : rec ? 'Recessive' : 'Not reported';
}

export function frameshift(v: Variant): string | null {
  const fs = v.values['frame_shift'], cons = v.values['cons_frameshift_variant'];
  if (isEmpty(fs) && isEmpty(cons)) return null;
  // frame_shift = frameshift consequence AND a stop codon in HGVSp (RareCollab Integration.py)
  return isTrue(fs) ? 'Yes, with premature stop' : isTrue(cons) ? 'Yes' : 'No';
}

export function location(v: Variant): string | null {
  const chr = v.values['Chromosome'], pos = v.values['Pos'];
  return isEmpty(chr) ? null : `${chr}${isEmpty(pos) ? '' : ':' + fmtInt(pos)}`;
}

/** "ENST0000:c.123C>T" -> { main: "c.123C>T", id: "ENST0000" }; null when empty or "-". */
export function hgvs(value: Value): { main: string; id: string } | null {
  if (isEmpty(value) || value === '-') return null;
  const s = String(value), k = s.indexOf(':');
  return k >= 0 ? { main: s.slice(k + 1), id: s.slice(0, k) } : { main: s, id: '' };
}

/** Protein change if any, else cDNA change, else varId. */
export function shortChange(v: Variant): string {
  return hgvs(v.values['HGVSp'])?.main ?? hgvs(v.values['HGVSc'])?.main ?? String(v.values['varId'] ?? '');
}

export const gene = (v: Variant) => String(v.values['geneSymbol'] ?? '');
export const tabLabel = (v: Variant) => `${gene(v) || '?'} ${shortChange(v)}`;

// ---- Evidence ----

/** Conclusion text -> badge style. Negative is tested first: "Not Fit" contains "Fit". */
export function conclusionCss(v: Value): string {
  const s = String(v).toLowerCase();
  if (/against|not fit|no evidence|benign|contradict/.test(s)) return 'neg';
  if (/convincing|strong|good fit|supporting|pathogenic/.test(s)) return 'pos';
  if (/weak|partial|moderate|possible/.test(s)) return 'weak';
  return 'neu';
}

/** Badge style for a conclusion: values an agent writes in place of a judgment get the outlined style. */
export function conclusionClass(v: Value, layout: Layout | null | undefined): string {
  return layout?.no_judgment[String(v)] !== undefined ? 'none' : conclusionCss(v);
}

/** Hover text for a conclusion: what a no-judgment label means, else the agent's scale. */
export function conclusionTip(m: EvidenceModule, v: Value, layout: Layout | null | undefined): string {
  const meaning = layout?.no_judgment[String(v)];
  if (meaning !== undefined) return `${m.name}: ${v}. ${meaning}`;
  return m.scale?.length ? `${m.name} agent scale: ${m.scale.join(' · ')}` : `${m.name}: ${v}`;
}

export function categoryCss(category: string | null): string {
  switch ((category ?? '').toLowerCase()) {
    case 'dna': return 'dna';
    case 'rna': return 'rna';
    case 'phenotype': return 'pheno';
    default: return '';
  }
}

/** Evidence modules to show: all configured ones. A column missing from a result counts as empty. */
export function modulesIn(layout: Layout): EvidenceModule[] {
  const hidden = new Set(layout.hidden);
  return layout.evidence.filter((m) => !hidden.has(m.conclusion));
}

/** Detail sections to show: all configured columns. A column missing from a result counts as empty. */
export function sectionsIn(layout: Layout): LayoutSection[] {
  const hidden = new Set(layout.hidden);
  return layout.sections
    .map((s) => ({ ...s, columns: s.columns.filter((c) => !hidden.has(c.key)) }))
    .filter((s) => s.columns.length > 0);
}
