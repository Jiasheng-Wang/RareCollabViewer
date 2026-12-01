import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, signal, untracked } from '@angular/core';
import { Api, GnomadCounts, GnomadDataset, GnomadGroup, GnomadRecord, GnomadVariant, errorMessage } from '../../core/api';
import { dbsnpUrl, variantLinks } from '../../core/links';
import { DASH, fmtAf, fmtCount } from '../../core/reference';
import { Tip } from '../../shared/tip';

type Load = { state: 'loading' } | { state: 'ok'; data: GnomadVariant } | { state: 'error'; message: string }
  | { state: 'skipped'; message: string };
/** Longer alleles are not looked up (as on the server; gnomAD's short-variant files hardly have any) */
const MAX_ALLELE = 1000;
type Data = GnomadDataset['data'] | 'total';
/** A column of the summary table: one dataset, or exomes + genomes added up */
interface Column extends Omit<GnomadDataset, 'data'> { data: Data; }

/** The groups gnomAD takes popmax over (v2 and v3.1): the larger groups without founder effects */
const POPMAX_GROUPS = ['afr', 'amr', 'eas', 'nfe', 'sas'];

/** Rows of the summary table, in the gnomAD browser's order */
const ROWS: { key: string; label: string; tip?: string }[] = [
  { key: 'filters', label: 'Filters', tip: "gnomAD's quality filters. A failed filter means the call is less reliable." },
  { key: 'ac', label: 'Allele count' },
  { key: 'an', label: 'Allele number', tip: 'Alleles with a high-quality genotype at this position' },
  { key: 'af', label: 'Allele frequency' },
  { key: 'faf', label: 'Popmax filtering AF',
    tip: 'Filtering allele frequency: a lower bound (95% confidence) on the true allele frequency, in the group where '
       + 'it is highest (the same groups as popmax). If it is above the highest frequency a disease allele could have, '
       + 'the variant can be ruled out.' },
  { key: 'popmax', label: 'Popmax',
    tip: 'The genetic ancestry group with the highest allele frequency, and that frequency. gnomAD leaves out groups '
       + 'with founder effects or few samples (Ashkenazi Jewish, European (Finnish), Amish, Middle Eastern, Other), '
       + 'so one of them can be higher than popmax.' },
  { key: 'nhom', label: 'Homozygotes' },
];

const ABOUT = 'Read from this server\'s own copy of gnomAD (the dependence folder), the releases RareCollab uses. '
  + 'Total adds exomes and genomes up, as the gnomAD site does, when both come from the same release. Where they '
  + 'come from different releases (on GRCh38 here: exomes v2.1.1 lifted over, genomes v3.1.2), gnomAD never adds '
  + 'them together, so there is no total.';
/** Under the table when the two datasets come from different releases */
const NO_TOTAL = 'On the gnomAD site, Total adds up the exomes and genomes of one release. These two come from different '
  + 'releases (see the column headers), with different samples, quality filters and genetic ancestry groups, so their '
  + 'sum would be a number gnomAD never published.';

interface BreakdownRow extends GnomadCounts { label: string; popmax?: boolean; kind: 'pop' | 'sex' | 'total'; }

/**
 * gnomAD frequencies of one variant, exomes next to genomes (and their total within one release),
 * with links to outside resources beside them. The breakdown by genetic ancestry and sex opens below,
 * full width; whether it is open is kept by the sample page.
 */
@Component({
  selector: 'rcv-gnomad',
  imports: [Tip],
  templateUrl: './gnomad.html',
  styleUrl: './gnomad.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Gnomad {
  readonly build = input.required<string>();
  readonly variant = input.required<string>();
  readonly breakdownOpen = model(false);

  private api = inject(Api);
  private requestId = 0;
  protected load = signal<Load>({ state: 'loading' });
  protected readonly rows = ROWS;
  protected readonly about = ABOUT;
  protected readonly noTotalTip = NO_TOTAL;
  protected readonly fmtAf = fmtAf;
  protected readonly fmtCount = fmtCount;
  protected readonly dash = DASH;
  protected readonly dbsnp = dbsnpUrl;
  /** gnomAD, ClinVar, UCSC, All of Us for this variant (open on click only) */
  protected links = computed(() => variantLinks(this.build(), this.variant()));
  /** Dataset shown in the breakdown (null: the total if there is one, else the dataset with more alleles) */
  protected pick = signal<Data | null>(null);

  protected data = computed(() => { const l = this.load(); return l.state === 'ok' ? l.data : null; });
  protected datasets = computed(() => this.data()?.datasets ?? []);
  protected anyAvailable = computed(() => this.datasets().some((d) => d.available));
  protected found = computed(() => this.datasets().filter((d) => d.record));
  /** Exomes + genomes, when both are on this server and from the same release (as the gnomAD site adds them) */
  protected total = computed<Column | null>(() => {
    const ds = this.datasets();
    const version = ds[0]?.version;
    if (ds.length < 2 || !version || ds.some((d) => !d.available || d.version !== version)) return null;
    const records = ds.map((d) => d.record).filter((r): r is GnomadRecord => !!r);
    if (!records.length) return null;
    return { data: 'total', available: true, version, source: null, record: totalOf(records), same_position: false };
  });
  protected columns = computed<Column[]>(() => (this.total() ? [...this.datasets(), this.total()!] : this.datasets()));
  /** Both datasets are here and the variant is in one, but they are different releases (GRCh38): say why there is no Total */
  protected noTotal = computed(() => {
    const ds = this.datasets();
    return ds.length > 1 && ds.every((d) => d.available) && new Set(ds.map((d) => d.version)).size > 1 && this.found().length > 0;
  });
  /** gnomAD writes the variant differently (longer alleles): say how */
  protected listedAs = computed(() => {
    const q = this.data()?.variant;
    return this.found().filter((d) => d.record!.variant !== q).map((d) => `${title(d.data)}: ${d.record!.variant}`);
  });
  protected rsids = computed(() => [...new Set(this.found().flatMap((d) => (d.record!.rsid ?? '').split(/[;,]/).filter(Boolean)))]);
  protected flags = computed(() => {
    const seen = new Map<string, { label: string; tip: string; where: string[] }>();
    for (const d of this.found()) {
      for (const f of d.record!.flags) {
        const e = seen.get(f.key) ?? { label: f.label, tip: f.tip, where: [] };
        e.where.push(title(d.data));
        seen.set(f.key, e);
      }
    }
    return [...seen.values()];
  });

  /** What the breakdown can show: the datasets that have the variant, and the total */
  protected sources = computed<Column[]>(() => (this.total() ? [...this.found(), this.total()!] : this.found()));
  protected shown = computed<Column | null>(() => {
    const sources = this.sources();
    if (!sources.length) return null;
    const picked = sources.find((d) => d.data === this.pick());
    return picked ?? this.total() ?? [...sources].sort((a, b) => (b.record!.an ?? 0) - (a.record!.an ?? 0))[0];
  });
  protected breakdown = computed<BreakdownRow[]>(() => {
    const r = this.shown()?.record;
    if (!r) return [];
    const rows: BreakdownRow[] = r.populations.map((p) => ({ ...p, kind: 'pop', popmax: p.key === r.popmax?.key }));
    if (r.xx) rows.push({ ...r.xx, label: 'XX', kind: 'sex' });
    if (r.xy) rows.push({ ...r.xy, label: 'XY', kind: 'sex' });
    rows.push({ label: 'Total', ac: r.ac, an: r.an, af: r.af, nhom: r.nhom, kind: 'total' });
    return rows;
  });

  constructor() {
    effect(() => {
      const build = this.build(), variant = this.variant();
      untracked(() => void this.fetch(build, variant));
    });
  }

  private async fetch(build: string, variant: string) {
    const req = ++this.requestId;
    const [, , ref = '', ...alt] = variant.split('_');
    if (Math.max(ref.length, alt.join('_').length) > MAX_ALLELE) {
      this.load.set({ state: 'skipped', message: `an allele is longer than ${MAX_ALLELE.toLocaleString('en-US')} bases` });
      return;
    }
    this.load.set({ state: 'loading' });
    try {
      const data = await this.api.gnomad(build, variant);
      if (req !== this.requestId) return;
      this.load.set(data.skipped ? { state: 'skipped', message: data.skipped } : { state: 'ok', data });
    } catch (err) {
      if (req === this.requestId) this.load.set({ state: 'error', message: errorMessage(err, 'the server did not answer.') });
    }
  }

  protected retry() {
    void this.fetch(this.build(), this.variant());
  }

  protected title(d: Column) {
    return title(d.data);
  }

  protected absent(d: Column) {
    return d.available ? `Not in gnomAD ${d.data}` : 'Not available on this server';
  }
}

function title(data: Data) {
  return data === 'exomes' ? 'Exomes' : data === 'genomes' ? 'Genomes' : 'Total';
}

const add = (xs: (number | null)[]) => (xs.some((x) => x !== null) ? xs.reduce<number>((a, x) => a + (x ?? 0), 0) : null);

/** Counts added up over the datasets that have them; AF from the sums */
function addCounts(parts: (GnomadCounts | null | undefined)[]): GnomadCounts | null {
  const xs = parts.filter((p): p is GnomadCounts => !!p);
  if (!xs.length) return null;
  const ac = add(xs.map((x) => x.ac)), an = add(xs.map((x) => x.an));
  return { ac, an, nhom: add(xs.map((x) => x.nhom)), af: ac !== null && an ? ac / an : null };
}

/** Exomes + genomes, as the gnomAD site adds them: counts per group and in all, AF and popmax from the sums.
 *  The filtering AF is not additive, so the total has none. */
function totalOf(records: GnomadRecord[]): GnomadRecord {
  const keys: string[] = [];
  for (const r of [...records].sort((a, b) => b.populations.length - a.populations.length)) {
    for (const p of r.populations) if (!keys.includes(p.key)) keys.push(p.key);
  }
  const populations: GnomadGroup[] = keys.map((key) => {
    const parts = records.map((r) => r.populations.find((p) => p.key === key));
    return { key, label: parts.find((p) => p)!.label, ...addCounts(parts)! };
  });
  const top = populations.filter((p) => POPMAX_GROUPS.includes(p.key) && (p.ac ?? 0) > 0 && p.af !== null)
    .sort((a, b) => b.af! - a.af!)[0];
  return {
    variant: records[0].variant, rsid: null, filters: [], flags: [],
    ...addCounts(records)!,
    xx: addCounts(records.map((r) => r.xx)), xy: addCounts(records.map((r) => r.xy)),
    populations,
    popmax: top ? { key: top.key, label: top.label, af: top.af } : null,
    faf95: null, faf95_popmax: null,
  };
}
