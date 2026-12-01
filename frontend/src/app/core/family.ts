import { FamilyTexts } from './api';
import { Value, Variant, isEmpty } from './variants';

/*
 * Reading RareCollab 3.0's trio annotation (columns trio_origin, mother_* / father_*, sibling_sharing,
 * trio_note) for the Family block and the transmission badge. Texts come from columns.py (/api/layout).
 */

export type Carriage = 'carries' | 'not_carried' | 'other' | 'not_called' | 'not_supplied';

export interface Parent {
  role: 'mother' | 'father';
  supplied: boolean;
  state: string;                // het / hom / hemi / ref / other / nc / not_provided
  carriage: Carriage;
  stateText: string;            // readable state, from columns.py
  gt: string | null;
  dp: string | null;
  ad: string | null;
  affected: string | null;      // affected / unaffected / unknown
}

export interface Sibling { id: string; carriage: Carriage; affected: string | null; }

export interface Note { text: string; link?: { label: string; index: number | null }; }

export interface FamilyView {
  /** none: no relatives supplied; not_annotated: step 5 not run; absent: result has no family columns */
  mode: 'full' | 'none' | 'not_annotated' | 'absent';
  origin: string | null;
  badge: string | null;         // transmission label, when one was determined
  meaning: string | null;
  mother: Parent;
  father: Parent;
  siblings: Sibling[];
  notes: Note[];
}

const str = (v: Value): string | null => (isEmpty(v) ? null : String(v).trim() || null);
export const words = (s: string) => s.replace(/_/g, ' ');

function carriageOf(state: string | null, supplied: boolean): Carriage {
  if (!supplied) return 'not_supplied';
  switch (state) {
    case 'het': case 'hom': case 'hemi': return 'carries';
    case 'ref': return 'not_carried';
    case 'other': return 'other';
    default: return 'not_called';
  }
}

/** Transmission label for the candidate table, or null when nothing was determined. */
export function transmissionBadge(v: Variant, texts: FamilyTexts | undefined): string | null {
  const origin = str(v.values['trio_origin']);
  if (!origin || !texts || texts.silent.includes(origin) || texts.placeholders.includes(origin)) return null;
  return words(origin);
}

export function transmissionMeaning(v: Variant, texts: FamilyTexts | undefined): string | null {
  const origin = str(v.values['trio_origin']);
  return origin && texts ? (texts.transmission[origin] ?? null) : null;
}

export function familyOf(v: Variant, texts: FamilyTexts, byVarId: Map<string, number>): FamilyView {
  const val = v.values;
  const placeholders = new Set(texts.placeholders);
  const parent = (role: 'mother' | 'father'): Parent => {
    const state = str(val[`${role}_state`]) ?? 'not_provided';
    const supplied = !placeholders.has(state) && state !== 'not_provided';
    const affected = str(val[`${role}_affected`]);
    return {
      role, supplied, state,
      carriage: carriageOf(state, supplied),
      stateText: texts.states[state] ?? words(state),
      gt: str(val[`${role}_GT`]), dp: str(val[`${role}_DP`]), ad: str(val[`${role}_AD`]),
      affected: affected && !placeholders.has(affected) ? affected : null,
    };
  };
  const mother = parent('mother'), father = parent('father');

  const sibText = str(val['sibling_sharing']);
  const siblings: Sibling[] = !sibText || placeholders.has(sibText) ? [] : sibText.split(';').map((s) => s.trim())
    .filter(Boolean).map((s) => {
      const [id, carried, affected] = s.split('|').map((x) => x.trim());
      const carriage: Carriage = carried === 'carries' ? 'carries' : carried === 'not_carried' ? 'not_carried' : 'not_called';
      return { id: id || 'Sibling', carriage, affected: affected || null };
    });

  const origin = str(val['trio_origin']);
  const notes: Note[] = (str(val['trio_note']) ?? '').split(';').map((n) => n.trim())
    .filter((n) => n && !placeholders.has(n)).map((n) => noteOf(n, texts, byVarId));

  const anyRelative = mother.supplied || father.supplied || siblings.length > 0;
  let mode: FamilyView['mode'] = 'full';
  if (!('trio_origin' in val)) mode = 'absent';
  else if (origin === 'no_relatives' || (!anyRelative && origin !== 'not_annotated')) mode = 'none';
  else if (origin === 'not_annotated' && !anyRelative) mode = 'not_annotated';

  return {
    mode, origin,
    badge: transmissionBadge(v, texts),
    meaning: origin ? (texts.transmission[origin] ?? null) : null,
    mother, father, siblings, notes,
  };
}

/** One trio_note entry as a sentence; "clustered_with:<varId>" links to that variant. */
function noteOf(note: string, texts: FamilyTexts, byVarId: Map<string, number>): Note {
  const colon = note.indexOf(':');
  const key = colon >= 0 ? note.slice(0, colon) : note;
  const arg = colon >= 0 ? note.slice(colon + 1) : '';
  let text = texts.notes[key];
  const m = /^(mother|father)_(.+)$/.exec(key);
  if (!text && m && texts.notes[`{parent}_${m[2]}`]) {
    const role = m[1];
    text = texts.notes[`{parent}_${m[2]}`]
      .replace(/\{Parent\}/g, role[0].toUpperCase() + role.slice(1)).replace(/\{parent\}/g, role);
  }
  const result: Note = { text: text ?? words(colon >= 0 ? key : note) };
  if (arg) result.link = { label: arg.length > 48 ? `${arg.slice(0, 45)}…` : arg, index: byVarId.get(arg) ?? null };
  return result;
}
