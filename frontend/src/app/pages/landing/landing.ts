import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, inject, signal, viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api } from '../../core/api';
import { Auth } from '../../core/auth';
import { AccountMenu } from '../../shared/account-menu';
import { Brand } from '../../shared/brand';
import { HELIX_SWAY, Helix, helixRadius } from '../../shared/helix';
import { Reveal } from '../../shared/reveal';
import { ThemeToggle } from '../../shared/theme-toggle';

interface Module { name: string; text: string; }
interface Group { tag: string; css: string; modules: Module[]; }

@Component({
  selector: 'rcv-landing',
  imports: [RouterLink, AccountMenu, Brand, Helix, Reveal, ThemeToggle],
  templateUrl: './landing.html',
  styleUrl: './landing.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Landing {
  protected auth = inject(Auth);
  private api = inject(Api);
  protected version = signal<string | null>(null);
  /** Helix axis position (fraction of hero height), so the helix sits in the stage under the text. */
  protected axis = signal(0.7);
  private hero = viewChild.required<ElementRef<HTMLElement>>('hero');
  private stage = viewChild.required<ElementRef<HTMLElement>>('stage');

  protected readonly groups: Group[] = [
    { tag: 'DNA', css: 'dna', modules: [
      { name: 'Database', text: 'Known variant records, with the zygosity observed in the patient.' },
      { name: 'In silico', text: "Computational predictions of the variant's effect." },
    ] },
    { tag: 'RNA', css: 'rna', modules: [
      { name: 'Gene level', text: 'Expression and splicing outliers in the gene (OUTRIDER, FRASER).' },
      { name: 'Variant level', text: 'RNA reads at the variant itself, including allele-specific expression.' },
    ] },
    { tag: 'Phenotype', css: 'pheno', modules: [
      { name: 'HPO', text: "How well the gene fits the patient's HPO terms." },
      { name: 'OMIM', text: 'Known gene–disease relationships and modes of inheritance.' },
      { name: 'Literature', text: 'Published reports linking the gene or variant to the phenotype.' },
    ] },
  ];

  /** Schematic report rows: per evidence group, which modules have a conclusion (1) or not (0). */
  protected readonly rows = [
    { rank: 1, g: 62, v: 78, dna: [1, 1], rna: [1, 1], pheno: [1, 1, 1] },
    { rank: 2, g: 48, v: 66, dna: [1, 1], rna: [0, 1], pheno: [1, 0, 1] },
    { rank: 3, g: 55, v: 58, dna: [1, 0], rna: [1, 0], pheno: [1, 1, 0] },
    { rank: 4, g: 40, v: 72, dna: [0, 1], rna: [0, 0], pheno: [1, 0, 1] },
    { rank: 5, g: 58, v: 50, dna: [1, 0], rna: [0, 0], pheno: [0, 1, 0] },
  ];

  protected readonly steps = [
    { title: 'Find the patient', text: 'Search by patient ID, gene or annotation, and filter by data source and diagnostic status.' },
    { title: 'Read the ranked candidates', text: "Variants appear in RareCollab's final order, with compound-heterozygous partners kept together." },
    { title: 'Open the evidence', text: "Each module's conclusion and its reasoning, next to gene constraint and the RNA measurements." },
    { title: 'Check against the diagnosis', text: "Where a diagnosis is known, the disease gene and variant sit beside the patient's status. Other replicates are one click away." },
  ];

  constructor() {
    this.auth.ensure().catch(() => null);
    this.api.health().then((h) => this.version.set(h.version), () => {});
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const ro = new ResizeObserver(() => this.placeHelix());
      ro.observe(this.hero().nativeElement);
      destroyRef.onDestroy(() => ro.disconnect());
      this.placeHelix();
    });
  }

  /**
   * Place the helix in the stage under the text, leaving room for the printed sequence and the
   * pause button below it. Wide screens: as low as possible (the evidence markers rise into the
   * empty space right of the text). Narrow screens: just low enough for the markers above it.
   */
  private placeHelix() {
    const hero = this.hero().nativeElement, stage = this.stage().nativeElement;
    const H = hero.offsetHeight;
    if (!H) return;
    const narrow = window.innerWidth <= 640;
    const reach = helixRadius(hero.offsetWidth, H, false) * (1 + HELIX_SWAY);
    const lowest = stage.offsetHeight - reach - (narrow ? 64 : 88);
    const y = narrow ? Math.min(lowest, reach + 150) : Math.max(reach + 16, lowest);
    this.axis.set((stage.offsetTop + y) / H);
  }
}
