import { ChangeDetectionStrategy, Component, computed, input, model, output } from '@angular/core';
import { EvidenceModule, Layout } from '../../core/api';
import { transmissionBadge, transmissionMeaning } from '../../core/family';
import { sameGene } from '../../core/status';
import { Variant, conclusionClass, conclusionTip, gene, hgvs, isEmpty, location } from '../../core/variants';

const PAGE_SIZE = 50;
const SEARCHED = ['geneSymbol', 'varId', 'HGVSc', 'HGVSp'];

/** Candidate table: RareCollab's ranked variants with each module's conclusion. */
@Component({
  selector: 'rcv-candidates',
  templateUrl: './candidates.html',
  styleUrl: './candidates.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Candidates {
  readonly variants = input.required<Variant[]>();
  readonly modules = input.required<EvidenceModule[]>();
  readonly layout = input<Layout | null>(null);
  readonly opened = input<number[]>([]);
  readonly diseaseGene = input<string | null>(null);
  /** Kept by the parent, so the filter and page survive switching tabs. */
  readonly filter = model('');
  readonly page = model(1);
  readonly openVariant = output<number>();

  protected readonly gene = gene;
  protected readonly hgvs = hgvs;
  protected readonly location = location;
  protected readonly isEmpty = isEmpty;
  protected readonly conclusionClass = conclusionClass;
  protected readonly conclusionTip = conclusionTip;
  protected openedSet = computed(() => new Set(this.opened()));

  protected matches = computed(() => {
    const term = this.filter().trim().toLowerCase();
    if (!term) return this.variants();
    return this.variants().filter((v) => SEARCHED.some((k) => !isEmpty(v.values[k]) && String(v.values[k]).toLowerCase().includes(term)));
  });
  protected pages = computed(() => Math.max(1, Math.ceil(this.matches().length / PAGE_SIZE)));
  protected current = computed(() => Math.min(Math.max(1, this.page()), this.pages()));
  protected pageRows = computed(() => this.matches().slice((this.current() - 1) * PAGE_SIZE, this.current() * PAGE_SIZE));
  protected range = computed(() => {
    const first = (this.current() - 1) * PAGE_SIZE + 1;
    return `${first}–${first + this.pageRows().length - 1} of ${this.matches().length}`;
  });
  protected showPager = computed(() => this.matches().length > PAGE_SIZE || !!this.filter().trim());
  protected nGenes = computed(() => new Set(this.variants().map(gene).filter(Boolean)).size);

  private timer: ReturnType<typeof setTimeout> | undefined;

  protected onFilter(value: string) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.filter.set(value);
      this.page.set(1);
    }, 150);
  }

  protected isDx(v: Variant) {
    return sameGene(gene(v), this.diseaseGene());
  }

  protected hasConclusions(v: Variant) {
    return this.modules().some((m) => !isEmpty(v.values[m.conclusion]));
  }

  protected trio(v: Variant) {
    return transmissionBadge(v, this.layout()?.family);
  }

  protected trioTitle(v: Variant) {
    const meaning = transmissionMeaning(v, this.layout()?.family);
    return `Transmission: ${this.trio(v)}${meaning ? ' · ' + meaning : ''}`;
  }

  protected partnerTitle(v: Variant) {
    return `Compound het with ${v.partners.join(', ')}`;
  }
}
