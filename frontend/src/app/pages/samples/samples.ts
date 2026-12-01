import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, input, linkedSignal, signal,
  untracked, viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { NavMemory, SourceTabs, listPlaceOf, sourcePath } from '../../core/navigation';
import {
  Api, DataSource, OrganSystem, STATUSES, SamplePage, SampleQuery, SampleRow, errorMessage,
} from '../../core/api';
import { sexLabel, systemTip } from '../../core/phenotype';
import { sameGene, shortDate, statusCss, statusLabel } from '../../core/status';
import { OrganIcon } from '../../shared/organ-icon';
import { TipGroup } from '../../shared/tip-group';

const PAGE_SIZES = [25, 50, 100, 200];
const DEFAULT_SIZE = 50;
const DEFAULT_SORT = 'patient_id';
const DESC_FIRST = new Set(['created_at']);    // first click sorts these high-to-low

interface Column { key: string; label: string; label2?: string; sort?: string; css?: string; }

/**
 * Sample list: search, filter, sort, page. All state lives in the URL query string.
 * /samples lists every data source; /sources/:name lists one (its tab in the top bar).
 */
@Component({
  selector: 'rcv-samples',
  imports: [RouterLink, OrganIcon, TipGroup],
  templateUrl: './samples.html',
  styleUrl: './samples.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:click)': 'onDocumentClick($event)', '(document:keydown.escape)': 'systemsOpen.set(false)' },
})
export class Samples {
  /** Route parameter of /sources/:name: the list is this data source only. */
  readonly name = input<string>();
  // Query parameters (bound by the router)
  readonly q = input<string>();
  readonly source = input<string>();
  readonly status = input<string>();
  readonly systems = input<string>();
  readonly gene = input<string>();
  readonly sort = input<string>();
  readonly order = input<string>();
  readonly page = input<string>();
  readonly size = input<string>();

  private api = inject(Api);
  private router = inject(Router);
  private memory = inject(NavMemory);
  private sourceTabs = inject(SourceTabs);
  protected readonly statuses = STATUSES;
  protected readonly pageSizes = PAGE_SIZES;
  protected readonly statusCss = statusCss;
  protected readonly statusLabel = statusLabel;
  protected readonly shortDate = shortDate;
  protected readonly sameGene = sameGene;
  protected readonly sexLabel = sexLabel;
  protected readonly systemTip = systemTip;

  protected data = signal<SamplePage | null>(null);
  protected loading = signal(false);
  protected error = signal<string | null>(null);
  protected sources = signal<DataSource[]>([]);
  private sourcesLoaded = signal(false);
  /** One data source's own list (its tab), rather than all data sources. */
  protected scoped = computed(() => this.name() !== undefined);
  /** Genome build of the data source shown on its own page. */
  protected genomeBuild = computed(() => (this.scoped() ? this.sources().find((s) => s.name === this.name())?.genome_build ?? null : null));
  /** A data source this account cannot see (or that does not exist): same message either way. */
  protected unknownSource = computed(() =>
    this.scoped() && this.sourcesLoaded() && !this.sources().some((s) => s.name === this.name()));
  protected organs = signal<OrganSystem[]>([]);
  /** Organ systems shown in the list (all but "Other"), in their display order. */
  protected listOrgans = computed(() => this.organs().filter((s) => s.in_list));
  protected systemsOpen = signal(false);
  private systemsBox = viewChild<ElementRef<HTMLElement>>('systemsBox');
  private listPanel = viewChild<ElementRef<HTMLElement>>('listPanel');
  /** Search box texts; follow the URL, but typing updates them right away. */
  protected searchText = linkedSignal(() => this.q() ?? '');
  protected geneText = linkedSignal(() => this.gene() ?? '');

  protected selectedSystems = computed(() => (this.systems() ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  protected selectedOrgans = computed(() => {
    const keys = new Set(this.selectedSystems());
    return this.organs().filter((s) => keys.has(s.key));
  });

  protected query = computed<Required<SampleQuery>>(() => {
    const size = Number(this.size());
    const gene = (this.gene() ?? '').trim();
    return {
      q: this.q() ?? '',
      source: this.name() ?? this.source() ?? '',
      status: this.status() ?? '',
      systems: this.selectedSystems().join(','),
      gene,
      sort: this.sort() || (gene ? 'gene_rank' : DEFAULT_SORT),
      order: this.order() === 'desc' ? 'desc' : 'asc',
      page: Math.max(1, Math.floor(Number(this.page())) || 1),
      page_size: PAGE_SIZES.includes(size) ? size : DEFAULT_SIZE,
    };
  });
  protected filtered = computed(() =>
    !!(this.q() || (!this.scoped() && this.source()) || this.status() || this.systems() || this.gene()));
  /** The searched gene as spelled in the results (falls back to what was typed). */
  protected geneLabel = computed(() => this.data()?.rows.find((r) => r.gene)?.gene ?? this.query().gene.toUpperCase());

  protected columns = computed<Column[]>(() => {
    const cols: Column[] = [
      { key: 'patient', label: 'Patient', sort: 'patient_id' },
      ...(this.scoped() ? [] : [{ key: 'source', label: 'Data source', sort: 'data_source' }]),
      { key: 'sex', label: 'Sex', sort: 'sex' },
      { key: 'pheno', label: 'Phenotype' },
      { key: 'status', label: 'Status', sort: 'status' },
      { key: 'diagnosis', label: 'Diagnosis', sort: 'disease_gene' },
      { key: 'top', label: 'Top candidate', sort: 'top_gene' },
    ];
    if (this.query().gene) cols.push({ key: 'generank', label: `${this.geneLabel()} rank`, sort: 'gene_rank', css: 'r' });
    cols.push(
      { key: 'notes', label: 'Analysis /', label2: 'annotation', css: 'notes' },
      { key: 'imported', label: 'Imported', sort: 'created_at' },
    );
    return cols;
  });
  protected pages = computed(() => {
    const d = this.data();
    return d ? Math.max(1, Math.ceil(d.total / d.page_size)) : 1;
  });
  protected range = computed(() => {
    const d = this.data();
    if (!d || !d.total) return '';
    const from = (d.page - 1) * d.page_size + 1;
    return `${from.toLocaleString()}–${Math.min(d.total, from + d.rows.length - 1).toLocaleString()} of ${d.total.toLocaleString()}`;
  });

  private requestId = 0;
  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  private geneTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    this.api.sources().then((s) => {
      this.sources.set(s);
      this.sourcesLoaded.set(true);
    }, () => {});
    this.api.organSystems().then((o) => this.organs.set(o.systems), () => {});
    effect(() => {
      const query = this.query();
      untracked(() => void this.load(query));
    });
    // Opening a data source's list opens its tab in the top bar (once the account may see it)
    effect(() => {
      const name = this.name();
      if (name === undefined || !this.sourcesLoaded() || this.unknownSource()) return;
      untracked(() => {
        const here = listPlaceOf(this.router, this.router.url);
        const url = here?.kind === 'source' && here.name === name
          ? this.router.url : this.router.serializeUrl(this.router.createUrlTree(sourcePath(name)));
        this.sourceTabs.open(name, url);
      });
    });
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.searchTimer);
      clearTimeout(this.geneTimer);
    });
  }

  private async load(query: SampleQuery) {
    const id = ++this.requestId;
    this.loading.set(true);
    this.error.set(null);
    try {
      const page = await this.api.samples(query);
      if (id !== this.requestId) return;
      // Page past the end (e.g. after filtering): go to the last page
      if (!page.rows.length && page.total && (query.page ?? 1) > 1) {
        this.setParams({ page: Math.ceil(page.total / page.page_size) }, false, true);
        return;
      }
      this.data.set(page);
      // Coming back to this list (Back, its tab, browser back): to where it was left
      const y = this.memory.takeScroll(this.router.url);
      if (y !== null) requestAnimationFrame(() => window.scrollTo(0, y));
    } catch (err) {
      if (id === this.requestId) this.error.set(errorMessage(err, "Couldn't load the samples."));
    } finally {
      if (id === this.requestId) this.loading.set(false);
    }
  }

  /** Change query parameters; null/'' removes one. Filters go back to page 1. */
  protected setParams(params: Record<string, string | number | null>, resetPage = true, replace = false) {
    const clean: Record<string, string | number | null> = {};
    for (const [k, v] of Object.entries(params)) clean[k] = v === '' ? null : v;
    if (resetPage && !('page' in params)) clean['page'] = null;
    if (clean['page'] === 1) clean['page'] = null;
    void this.router.navigate([], { queryParams: clean, queryParamsHandling: 'merge', replaceUrl: replace });
  }

  /** Paging and page size: back to the top of the list, as the pager sits under it. */
  protected goPage(page: number) {
    this.setParams({ page }, false);
    this.toListTop();
  }

  protected setSize(size: number) {
    this.setParams({ size: size === DEFAULT_SIZE ? null : size });
    this.toListTop();
  }

  private toListTop() {
    const el = this.listPanel()?.nativeElement;
    if (!el) return;
    const top = el.getBoundingClientRect().top + window.scrollY - 76;    // below the app bar
    if (window.scrollY > top) window.scrollTo(0, Math.max(0, top));
  }

  /** "ENSP00000368699.3:p.Arg190Trp" -> "p.Arg190Trp"; the full value goes in the hover text. */
  protected proteinChange(hgvsp: string): string {
    const i = hgvsp.indexOf(':');
    return i >= 0 ? hgvsp.slice(i + 1) : hgvsp;
  }

  protected onSearch(value: string) {
    this.searchText.set(value);
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.setParams({ q: value.trim() }, true, true), 300);
  }

  protected searchNow() {
    clearTimeout(this.searchTimer);
    this.setParams({ q: this.searchText().trim() });
  }

  // ---- Gene search: samples with this gene among their candidates, sorted by its rank ----

  protected onGene(value: string) {
    this.geneText.set(value);
    clearTimeout(this.geneTimer);
    this.geneTimer = setTimeout(() => this.applyGene(value, true), 500);
  }

  protected geneNow() {
    clearTimeout(this.geneTimer);
    this.applyGene(this.geneText(), false);
  }

  private applyGene(value: string, replace: boolean) {
    const gene = value.trim();
    if (gene === (this.gene() ?? '')) return;
    // Sorting by the gene's rank only makes sense with a gene; a sort the user picked is kept
    const params: Record<string, string | null> = { gene };
    if (this.sort() === 'gene_rank' && !gene) Object.assign(params, { sort: null, order: null });
    this.setParams(params, true, replace);
  }

  // ---- Organ-system filter ----

  protected toggleSystem(key: string) {
    const keys = new Set(this.selectedSystems());
    if (keys.has(key)) keys.delete(key); else keys.add(key);
    const order = this.organs().map((s) => s.key);
    this.setParams({ systems: [...keys].sort((a, b) => order.indexOf(a) - order.indexOf(b)).join(',') });
  }

  protected onDocumentClick(event: MouseEvent) {
    if (this.systemsOpen() && !this.systemsBox()?.nativeElement.contains(event.target as Node)) this.systemsOpen.set(false);
  }

  /** Names of the organ systems a row has HPO terms in (for screen readers). */
  protected involved(r: SampleRow): string {
    return this.listOrgans().filter((s) => r.systems[s.key]).map((s) => s.label).join(', ') || 'none of the listed systems';
  }

  protected sortBy(key: string) {
    const q = this.query();
    if (q.sort === key) this.setParams({ order: q.order === 'asc' ? 'desc' : null }, false);
    else this.setParams({ sort: key === DEFAULT_SORT && !q.gene ? null : key, order: DESC_FIRST.has(key) ? 'desc' : null }, false);
  }

  protected ariaSort(key?: string): string | null {
    if (!key) return null;
    const q = this.query();
    return q.sort === key ? (q.order === 'asc' ? 'ascending' : 'descending') : 'none';
  }

  protected retry() {
    void this.load(this.query());
  }

  protected clearFilters() {
    clearTimeout(this.searchTimer);
    clearTimeout(this.geneTimer);
    this.searchText.set('');
    this.geneText.set('');
    const params: Record<string, string | null> = { q: null, source: null, status: null, systems: null, gene: null };
    if (this.sort() === 'gene_rank') Object.assign(params, { sort: null, order: null });
    this.setParams(params);
  }

  /** Link to a sample; from a gene search, its candidate list opens filtered to that gene. */
  protected sampleParams(r: SampleRow): Record<string, string> | null {
    return r.gene ? { gene: r.gene } : null;
  }

  protected open(row: SampleRow, event: MouseEvent) {
    if ((event.target as HTMLElement).closest('a') || window.getSelection()?.toString()) return;
    const tree = this.router.createUrlTree(['/samples', row.sample_id], { queryParams: this.sampleParams(row) ?? {} });
    if (event.ctrlKey || event.metaKey) {
      window.open(this.router.serializeUrl(tree), '_blank');
      return;
    }
    void this.router.navigateByUrl(tree);
  }
}
