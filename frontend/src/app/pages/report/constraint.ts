import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Api, ConstraintRow, GeneConstraint, errorMessage } from '../../core/api';
import { geneLinks } from '../../core/links';
import { DASH, fmtFixed } from '../../core/reference';
import { Tip } from '../../shared/tip';

type Load = { state: 'idle' } | { state: 'loading' } | { state: 'ok'; data: GeneConstraint } | { state: 'error'; message: string };

const ABOUT = 'Rare single-nucleotide variants (allele frequency below 0.1%) observed in gnomAD, against how many '
  + "the mutation model expects, on the gene's canonical transcript. o/e near 1: as expected; well below 1: the gene "
  + 'carries fewer such variants than expected (it is constrained). The bar shows o/e with its 90% confidence interval '
  + '(the tick marks 1); for pLoF the upper end of the interval is LOEUF, below 0.35 counted as constrained in gnomAD '
  + 'v2.1.1. pLI of 0.9 or more: extremely intolerant of loss of function. Z: how far the observed count is below '
  + 'the expected one (positive = fewer variants than expected).';
const CATEGORIES: { key: 'syn' | 'mis' | 'lof'; label: string }[] = [
  { key: 'syn', label: 'Synonymous' }, { key: 'mis', label: 'Missense' }, { key: 'lof', label: 'pLoF' },
];

/** o/e on a 0..MAX scale for the interval bar (o/e rarely matters above it) */
const BAR = { width: 112, height: 14, pad: 5, max: 1.6 };

interface View {
  key: string; label: string; row: ConstraintRow;
  first: string;                                  // Z, or pLI for pLoF
  oe: string; ci: string | null;
  bar: { lo: number | null; hi: number | null; x: number; one: number } | null;
}

/** The gene's gnomAD constraint (observed vs expected variants), as in the gnomAD browser, with links to
 *  outside resources for the gene beside it. */
@Component({
  selector: 'rcv-constraint',
  imports: [Tip],
  templateUrl: './constraint.html',
  styleUrl: './constraint.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Constraint {
  readonly gene = input.required<string>();

  private api = inject(Api);
  private requestId = 0;
  protected load = signal<Load>({ state: 'idle' });
  protected readonly about = ABOUT;
  protected readonly bar = BAR;
  protected readonly dash = DASH;

  protected data = computed(() => { const l = this.load(); return l.state === 'ok' ? l.data : null; });
  /** gnomAD, OMIM, ClinVar, GeneCards (open on click only); the gnomAD link uses the Ensembl ID when known */
  protected links = computed(() => geneLinks(this.gene(), this.data()?.gene_id ?? null));
  protected views = computed<View[]>(() => {
    const d = this.data();
    if (!d?.found) return [];
    const x = (v: number) => BAR.pad + (Math.min(Math.max(v, 0), BAR.max) / BAR.max) * (BAR.width - 2 * BAR.pad);
    return CATEGORIES.map(({ key, label }) => {
      const row = d[key] ?? { obs: null, exp: null, oe: null, oe_lower: null, oe_upper: null, z: null };
      return {
        key, label, row,
        first: key === 'lof' ? `pLI = ${fmtFixed(row.pli, 2)}` : `Z = ${fmtFixed(row.z, 2)}`,
        oe: `o/e = ${fmtFixed(row.oe, 2)}`,
        ci: row.oe_lower !== null && row.oe_upper !== null ? `(${fmtFixed(row.oe_lower, 2)} – ${fmtFixed(row.oe_upper, 2)})` : null,
        bar: row.oe === null ? null : {
          x: x(row.oe), one: x(1),
          lo: row.oe_lower === null ? null : x(row.oe_lower),
          hi: row.oe_upper === null ? null : x(row.oe_upper),
        },
      };
    });
  });

  constructor() {
    effect(() => {
      const gene = this.gene().trim();
      untracked(() => void this.fetch(gene));
    });
  }

  private async fetch(gene: string) {
    const req = ++this.requestId;
    if (!gene) {
      this.load.set({ state: 'idle' });
      return;
    }
    this.load.set({ state: 'loading' });
    try {
      const data = await this.api.constraint(gene);
      if (req === this.requestId) this.load.set({ state: 'ok', data });
    } catch (err) {
      if (req === this.requestId) this.load.set({ state: 'error', message: errorMessage(err, 'the server did not answer.') });
    }
  }

  protected retry() {
    void this.fetch(this.gene().trim());
  }

  protected fmt(v: number | null | undefined, digits: number) {
    return fmtFixed(v, digits);
  }

  protected count(v: number | null | undefined) {
    return v === null || v === undefined ? DASH : v.toLocaleString('en-US');
  }
}
