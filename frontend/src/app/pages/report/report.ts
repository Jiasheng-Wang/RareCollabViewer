import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, input, signal, untracked, viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, Layout, OrganSystems, SampleDetail, errorMessage } from '../../core/api';
import { NavMemory, sourcePath } from '../../core/navigation';
import { statusCss, statusLabel } from '../../core/status';
import { Variant, modulesIn, sectionsIn, tabLabel, toVariants } from '../../core/variants';
import { Candidates } from './candidates';
import { SampleInfo } from './sample-info';
import { VariantDetail } from './variant-detail';

/**
 * One sample's report. Top: the patient card (header, replicates, sample information with the
 * phenotype). Below: the results card, with tabs for the candidate table plus one closable tab per
 * opened variant. Tabs live in the URL (?open=3,7&view=7, 1-based rows), so back/forward and
 * shared links work.
 */
@Component({
  selector: 'rcv-report',
  imports: [RouterLink, Candidates, SampleInfo, VariantDetail],
  templateUrl: './report.html',
  styleUrl: './report.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Report {
  /** Route parameter :id and query parameters */
  readonly id = input.required<string>();
  readonly open = input<string>();
  readonly view = input<string>();
  /** From a gene search in the sample list: the candidate table opens filtered to this gene. */
  readonly gene = input<string>();

  private memory = inject(NavMemory);
  private api = inject(Api);
  private router = inject(Router);
  protected detail = signal<SampleDetail | null>(null);
  protected error = signal<string | null>(null);
  protected variants = signal<Variant[] | null>(null);
  protected variantsError = signal<string | null>(null);
  protected layout = signal<Layout | null>(null);
  protected organs = signal<OrganSystems | null>(null);
  protected readonly statusCss = statusCss;
  protected readonly statusLabel = statusLabel;
  protected readonly tabLabel = tabLabel;

  // Candidate table state and what is folded (sample information, variant modules), kept while
  // switching tabs; reset for another sample. The sample information starts folded to its summary row.
  protected infoCollapsed = signal(true);
  protected modFolds = signal<Record<string, boolean>>({});
  protected candFilter = signal('');
  protected candPage = signal(1);

  private tabsAnchor = viewChild<ElementRef<HTMLElement>>('tabsAnchor');
  /** The tab strip is stuck under the top bar (and covers the top edge of the variant card) */
  protected stuck = signal(false);
  private requestId = 0;
  private listScrollY = 0;
  private lastView: number | null | undefined = undefined;

  protected modules = computed(() => (this.layout() ? modulesIn(this.layout()!) : []));
  protected sections = computed(() => (this.layout() ? sectionsIn(this.layout()!) : []));
  protected byVarId = computed(() => new Map((this.variants() ?? []).map((v) => [String(v.values['varId']), v.index])));

  /** Opened variant rows (0-based) and the active one (null = candidate table), from the URL. */
  protected openList = computed(() => {
    const n = this.variants()?.length ?? 0;
    const list = (this.open() ?? '').split(',').map((x) => Number(x) - 1).filter((i) => Number.isInteger(i) && i >= 0 && i < n);
    const view = this.viewIndex();
    if (view !== null && !list.includes(view)) list.push(view);
    return [...new Set(list)];
  });
  protected viewIndex = computed<number | null>(() => {
    const n = this.variants()?.length ?? 0, i = Number(this.view()) - 1;
    return Number.isInteger(i) && i >= 0 && i < n ? i : null;
  });
  protected current = computed(() => {
    const i = this.viewIndex();
    return i === null ? null : (this.variants()?.[i] ?? null);
  });
  protected diseaseGene = computed(() => this.detail()?.sample.disease_gene ?? null);

  /** Back to the list this sample was opened from; without one (new tab, reload), to its data source. */
  protected back = computed(() => {
    const from = this.memory.lastList();
    if (from) return { label: from.kind === 'source' ? from.name! : 'Samples', link: this.router.parseUrl(from.url) };
    const source = this.detail()?.sample.data_source;
    if (source) return { label: source, link: this.router.createUrlTree(sourcePath(source)) };
    return { label: 'Samples', link: this.router.createUrlTree(['/samples']) };
  });

  constructor() {
    this.api.organSystems().then((o) => this.organs.set(o), () => {});
    // The top bar marks this sample's data source when there is no list to go back to
    effect(() => {
      const source = this.detail()?.sample.data_source ?? null;
      untracked(() => this.memory.sampleSource.set(source));
    });
    // The strip is stuck once its anchor has passed under the 60px top bar
    const onScroll = () => {
      const anchor = this.tabsAnchor()?.nativeElement;
      const stuck = !!anchor && anchor.getBoundingClientRect().top < 60;
      if (stuck !== this.stuck()) this.stuck.set(stuck);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('scroll', onScroll);
      this.memory.sampleSource.set(null);
    });
    effect(() => {
      const id = Number(this.id());
      untracked(() => void this.load(id));
    });
    // Scrolling: a variant opens at its top; the candidate table comes back where it was
    effect(() => {
      const view = this.viewIndex();
      if (!this.variants()) return;
      untracked(() => {
        const prev = this.lastView;
        this.lastView = view;
        if (prev === undefined) return;
        if (prev === null && view !== null) this.listScrollY = window.scrollY;
        requestAnimationFrame(() => {
          const anchor = this.tabsAnchor()?.nativeElement;
          if (view === null) window.scrollTo(0, this.listScrollY);
          else if (anchor) {
            const top = anchor.getBoundingClientRect().top + window.scrollY - 60;    // below the app bar
            if (window.scrollY > top) window.scrollTo(0, top);
          }
        });
      });
    });
  }

  private async load(id: number) {
    const req = ++this.requestId;
    this.error.set(null);
    this.variantsError.set(null);
    this.variants.set(null);
    this.candFilter.set(untracked(this.gene)?.trim() ?? '');
    this.infoCollapsed.set(true);
    this.modFolds.set({});
    this.candPage.set(1);
    this.lastView = undefined;
    if (!Number.isInteger(id) || id < 1) {
      this.detail.set(null);
      this.error.set('Sample not found.');
      return;
    }
    try {
      const d = await this.api.sample(id);
      if (req !== this.requestId) return;
      this.detail.set(d);
    } catch (err) {
      if (req !== this.requestId) return;
      this.detail.set(null);
      this.error.set(err instanceof HttpErrorResponse && err.status === 404
        ? 'This sample does not exist, or it is in a data source that has not been shared with you.'
        : errorMessage(err, "Couldn't load the sample."));
      return;
    }
    try {
      const [table, layout] = await Promise.all([this.api.variants(id), this.api.layout()]);
      if (req !== this.requestId) return;
      this.layout.set(layout);
      this.variants.set(toVariants(table));
    } catch (err) {
      if (req === this.requestId) this.variantsError.set(errorMessage(err, "Couldn't load the candidate variants."));
    }
  }

  // ---- Tabs ----

  private go(open: number[], view: number | null) {
    void this.router.navigate([], {
      queryParams: { open: open.length ? open.map((i) => i + 1).join(',') : null, view: view === null ? null : view + 1 },
      queryParamsHandling: 'merge',
    });
  }

  protected openVariant(i: number) {
    const open = this.openList();
    this.go(open.includes(i) ? open : [...open, i], i);
  }

  protected showList() {
    this.go(this.openList(), null);
  }

  protected showVariant(i: number) {
    this.go(this.openList(), i);
  }

  protected closeVariant(i: number, event?: Event) {
    event?.stopPropagation();
    const list = this.openList(), pos = list.indexOf(i);
    const open = list.filter((x) => x !== i);
    let view = this.viewIndex();
    if (view === i) view = open.length ? open[Math.max(0, pos - 1)] : null;
    this.go(open, view);
  }

  protected labelOf(i: number) {
    const v = this.variants()?.[i];
    return v ? tabLabel(v) : '';
  }
}
