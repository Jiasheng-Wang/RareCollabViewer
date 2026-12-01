import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, WritableSignal, computed, input, model, output, signal } from '@angular/core';
import { EvidenceModule, Layout, LayoutSection, Sex } from '../../core/api';
import { sameGene } from '../../core/status';
import {
  Variant, Value, categoryCss, conclusionClass, fmtField, fmtText, frameshift, gene, hgvs, inheritance, isEmpty,
  isZeroOrEmpty, location, zygosity,
} from '../../core/variants';
import { Tip } from '../../shared/tip';
import { Constraint } from './constraint';
import { Family } from './family';
import { Gnomad } from './gnomad';

/** One field on the page. `full` is set when `text` is a shortened preview of a long value. */
interface Tile {
  label: string;
  tip?: string | null;
  text: string | null;
  mono?: boolean;
  sub?: string;
  full?: string;
  links?: { label: string; index: number | null }[];
}
interface SectionView {
  name: string; key: string; noInfo: boolean; filled: Tile[]; blank: Tile[];
  family: LayoutSection | null;          // drawn as the Family module
  constraint: boolean;                   // the gene's gnomAD constraint table goes under the fields
}
interface ModuleView {
  name: string; category: string | null; categoryCss: string;
  conclusion: string | null; conclusionCss: string; reasoning: string | null;
  event: string | null; extras: { label: string; text: string }[]; none: boolean;
  meaning: string | null;                // what a no-judgment label means
  scale: { label: string; on: boolean }[];   // the agent's scale, current value marked
}

/** Long values get a preview plus "Show full". */
function longTile(label: string, value: string, limit: number, unit: string, mono = false, sub?: string): Tile {
  if (value.length <= limit) return { label, text: value, mono, sub };
  return { label, text: value.slice(0, 40) + '…', mono, full: value, sub: `${value.length.toLocaleString()} ${unit}${sub ? ' · ' + sub : ''}` };
}

/** What starts open; everything else (the modules, the gnomAD breakdown) starts folded */
const OPEN_BY_DEFAULT = new Set(['evidence']);

/**
 * One candidate variant as one card: variant, gene, family and RNA modules, then the evidence agents.
 * Each module folds on its own and all start folded except Evidence (its agents listed, each closed),
 * so the card opens as a short list of titles. Which ones the user opened or folded is kept by the
 * sample page (`folds`), so it carries over to the next variant opened. gnomAD (frequencies under the
 * variant information, constraint under the gene information) is read from the server's dependence folder.
 */
@Component({
  selector: 'rcv-variant-detail',
  imports: [NgTemplateOutlet, Tip, Family, Gnomad, Constraint],
  templateUrl: './variant-detail.html',
  styleUrl: './variant-detail.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class VariantDetail {
  readonly variant = input.required<Variant>();
  readonly sections = input.required<LayoutSection[]>();
  readonly modules = input.required<EvidenceModule[]>();
  /** varId -> row index, to link compound het partners */
  readonly byVarId = input.required<Map<string, number>>();
  readonly diseaseGene = input<string | null>(null);
  readonly layout = input<Layout | null>(null);
  readonly sex = input<Sex | null>(null);
  /** Genome build of the sample's data source (GRCh37 / GRCh38), for gnomAD */
  readonly build = input<string | null>(null);
  readonly openVariant = output<number>();
  /** Module key -> folded, for the modules the user has folded or unfolded */
  readonly folds = model<Record<string, boolean>>({});

  protected expanded = signal(new Set<string>());     // labels of tiles showing their full value
  protected showBlank = signal(new Set<string>());    // sections showing their empty fields
  protected openModules = signal(new Set<number>());

  protected gene = computed(() => gene(this.variant()));
  protected varId = computed(() => String(this.variant().values['varId'] ?? ''));
  protected isDx = computed(() => sameGene(this.gene(), this.diseaseGene()));

  protected info = computed<Tile[]>(() => {
    const v = this.variant();
    const seq = (label: string, s: string | null): Tile => (s ? longTile(label, s, 60, 'bp', true) : { label, text: null });
    const hg = (label: string, value: Value): Tile => {
      const h = hgvs(value);
      return h ? longTile(label, h.main, 60, 'characters', false, h.id || undefined) : { label, text: null };
    };
    const tiles: Tile[] = [
      { label: 'Location', text: location(v) },
      seq('Ref', v.ref),
      seq('Alt', v.alt),
      hg('HGVSc', v.values['HGVSc']),
      hg('HGVSp', v.values['HGVSp']),
      { label: 'Zygosity', text: zygosity(v) },
      { label: 'Disease inheritance', text: inheritance(v),
        tip: 'Inheritance of the diseases known for this gene; a gene can have both dominant and recessive disorders' },
      { label: 'Frameshift', text: frameshift(v) },
    ];
    if (v.partners.length) {
      tiles.push({ label: 'Compound het partner', text: '',
                   links: v.partners.map((p) => ({ label: p, index: this.byVarId().get(p) ?? null })) });
    }
    return tiles;
  });

  protected sectionViews = computed<SectionView[]>(() => {
    const v = this.variant();
    return this.sections().map((s) => {
      const tile = (c: (typeof s.columns)[number]): Tile => {
        const value = v.values[c.key];
        if (isEmpty(value)) return { label: c.label, tip: c.tip, text: null };
        const text = fmtField(c, value);
        return c.kind === 'text' ? { ...longTile(c.label, text, 200, 'characters'), tip: c.tip } : { label: c.label, tip: c.tip, text };
      };
      const noInfo = s.columns.every((c) => isZeroOrEmpty(v.values[c.key]));
      return {
        name: s.name,
        key: s.family ? 'family' : `section:${s.name}`,
        family: s.family ? s : null,
        constraint: !!s.gnomad_constraint,
        noInfo,
        filled: s.columns.filter((c) => !isEmpty(v.values[c.key])).map(tile),
        blank: s.columns.filter((c) => isEmpty(v.values[c.key])).map(tile),
      };
    });
  });

  protected moduleViews = computed<ModuleView[]>(() => {
    const v = this.variant();
    return this.modules().map((m) => {
      const concl = v.values[m.conclusion], text = v.values[m.reasoning];
      const extras = m.extra.filter((x) => !isEmpty(v.values[x.key]));
      const event = extras.find((x) => x.label === 'Event');
      const label = isEmpty(concl) ? null : fmtText(concl);
      const noJudgment = this.layout()?.no_judgment ?? {};
      const meaning = label !== null ? (noJudgment[label] ?? null) : null;
      // A value that only repeats the conclusion or another no-judgment label adds nothing
      const says = (key: string) => {
        const t = fmtText(v.values[key]);
        return t !== label && noJudgment[t] === undefined;
      };
      return {
        name: m.name,
        category: m.category,
        categoryCss: categoryCss(m.category),
        conclusion: label,
        conclusionCss: conclusionClass(concl, this.layout()),
        // RareCollab's own explanation is specific to this variant; the generic meaning of a
        // no-judgment label is shown only when there is none (and on hover over the label)
        reasoning: isEmpty(text) ? meaning : fmtText(text),
        event: event && says(event.key) ? fmtText(v.values[event.key]) : null,
        extras: extras.filter((x) => x.label !== 'Event' && says(x.key)).map((x) => ({ label: x.label, text: fmtText(v.values[x.key]) })),
        none: isEmpty(concl) && isEmpty(text),
        meaning,
        scale: meaning === null && label !== null && m.scale?.includes(label)
          ? m.scale.map((x) => ({ label: x, on: x === label })) : [],
      };
    });
  });
  protected allOpen = computed(() => this.openModules().size === this.moduleViews().length && this.moduleViews().length > 0);

  /** Folded as the user left it in this sample, else folded unless it opens by default */
  protected folded(key: string) {
    return this.folds()[key] ?? !OPEN_BY_DEFAULT.has(key);
  }

  protected setFolded(key: string, folded: boolean) {
    this.folds.update((f) => ({ ...f, [key]: folded }));
  }

  protected toggle(key: string) {
    this.setFolded(key, !this.folded(key));
  }

  protected toggleSet(sig: WritableSignal<Set<string>>, key: string) {
    const next = new Set(sig());
    if (next.has(key)) next.delete(key); else next.add(key);
    sig.set(next);
  }

  protected onModuleToggle(i: number, event: Event) {
    const open = (event.target as HTMLDetailsElement).open;
    if (open === this.openModules().has(i)) return;
    const next = new Set(this.openModules());
    if (open) next.add(i); else next.delete(i);
    this.openModules.set(next);
  }

  protected toggleAllModules() {
    this.openModules.set(this.allOpen() ? new Set() : new Set(this.moduleViews().map((_, i) => i)));
  }

  protected openPartner(event: Event, index: number) {
    event.preventDefault();
    this.openVariant.emit(index);
  }
}
