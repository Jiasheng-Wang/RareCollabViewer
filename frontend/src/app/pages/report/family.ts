import { ChangeDetectionStrategy, Component, computed, input, model, output } from '@angular/core';
import { FamilyTexts, LayoutSection, Sex } from '../../core/api';
import { Carriage, FamilyView, familyOf, words } from '../../core/family';
import { Variant, zygosity } from '../../core/variants';
import { Tip } from '../../shared/tip';

interface PedNode {
  x: number; y: number;
  shape: 'square' | 'circle' | 'diamond';
  label: string;
  affected: 'affected' | 'unaffected' | 'unknown';
  carriage: Carriage;
  genotype: string;
  proband?: boolean;
  dashed?: boolean;
}
interface Pedigree { width: number; height: number; nodes: PedNode[]; lines: string[]; }

const CARRIAGE_TEXT: Record<Carriage, string> = {
  carries: 'carries', not_carried: 'does not carry', other: 'other allele', not_called: 'not called', not_supplied: 'not supplied',
};
const PARENT_Y = 26, SIB_LINE_Y = 90, CHILD_Y = 128, GAP = 96, HALF = 14;

/**
 * Family module of the variant card: what the relatives supplied to RareCollab carry at this
 * variant. Always shown, so every variant has the same modules; one line when there is nothing to
 * show. The variant card keeps whether it is folded.
 */
@Component({
  selector: 'rcv-family',
  imports: [Tip],
  templateUrl: './family.html',
  styleUrl: './family.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Family {
  readonly variant = input.required<Variant>();
  readonly section = input.required<LayoutSection>();
  readonly texts = input.required<FamilyTexts>();
  readonly byVarId = input.required<Map<string, number>>();
  readonly sex = input<Sex | null>(null);          // the patient's sex, for the pedigree symbol
  readonly openVariant = output<number>();
  readonly collapsed = model(false);

  protected readonly words = words;
  protected readonly carriageText = CARRIAGE_TEXT;
  protected view = computed<FamilyView>(() => familyOf(this.variant(), this.texts(), this.byVarId()));
  protected tips = computed(() => new Map(this.section().columns.map((c) => [c.key, c.tip])));

  protected summary = computed(() => {
    const f = this.view();
    const parts = [f.mother.supplied && 'mother', f.father.supplied && 'father'].filter(Boolean) as string[];
    if (f.siblings.length) parts.push(`${f.siblings.length} sibling${f.siblings.length > 1 ? 's' : ''}`);
    if (!parts.length) return '';
    const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
    return `${list[0].toUpperCase()}${list.slice(1)} supplied`;
  });

  protected pedigree = computed<Pedigree>(() => {
    const f = this.view(), v = this.variant();
    const zyg = zygosity(v);
    const probandCarriage: Carriage = zyg === 'Heterozygous' || zyg === 'Homozygous' ? 'carries' : 'not_called';
    const shapeOf = (sex: Sex | null) => (sex === 'male' ? 'square' : sex === 'female' ? 'circle' : 'diamond') as PedNode['shape'];
    const affectedOf = (a: string | null): PedNode['affected'] =>
      a === 'affected' ? 'affected' : a === 'unaffected' ? 'unaffected' : 'unknown';

    const kids: Omit<PedNode, 'x' | 'y'>[] = [
      { shape: shapeOf(this.sex()), label: 'Patient', affected: 'affected', carriage: probandCarriage,
        genotype: zyg === 'Homozygous' ? 'hom' : zyg === 'Heterozygous' ? 'het' : '', proband: true },
      ...f.siblings.map((s) => ({ shape: 'diamond' as const, label: s.id, affected: affectedOf(s.affected),
                                  carriage: s.carriage, genotype: '' })),
    ];
    const width = Math.max(300, kids.length * GAP + 40);
    const first = width / 2 - ((kids.length - 1) * GAP) / 2;
    const xs = kids.map((_, i) => first + i * GAP);
    const cx = (xs[0] + xs[xs.length - 1]) / 2;
    const parent = (p: FamilyView['mother'], x: number): PedNode => ({
      x, y: PARENT_Y, shape: p.role === 'father' ? 'square' : 'circle',
      label: p.role === 'father' ? 'Father' : 'Mother',
      affected: affectedOf(p.affected), carriage: p.carriage,
      genotype: p.carriage === 'carries' ? p.state : '', dashed: !p.supplied,
    });
    const nodes: PedNode[] = [parent(f.father, cx - 56), parent(f.mother, cx + 56),
                              ...kids.map((k, i) => ({ ...k, x: xs[i], y: CHILD_Y }))];
    const lines = [
      `M${cx - 56 + HALF} ${PARENT_Y}H${cx + 56 - HALF}`,                 // couple
      `M${cx} ${PARENT_Y}V${SIB_LINE_Y}`,                                  // descent
      `M${xs[0]} ${SIB_LINE_Y}H${xs[xs.length - 1]}`,                      // sibship
      ...xs.map((x) => `M${x} ${SIB_LINE_Y}V${CHILD_Y - HALF - 1}`),
    ];
    return { width, height: CHILD_Y + 58, nodes, lines };
  });

  protected diamond(n: PedNode) {
    const r = HALF + 2;
    return `${n.x},${n.y - r} ${n.x + r},${n.y} ${n.x},${n.y + r} ${n.x - r},${n.y}`;
  }

  protected shortLabel(label: string) {
    return label.length > 12 ? `${label.slice(0, 11)}…` : label;
  }

  protected pedLabel = computed(() => {
    const p = this.pedigree();
    return 'Pedigree: ' + p.nodes.map((n) => `${n.label} ${n.affected}, ${this.genotypeText(n)}`).join('; ');
  });

  protected genotypeText(n: PedNode) {
    return CARRIAGE_TEXT[n.carriage] + (n.genotype ? ` · ${n.genotype}` : '');
  }

  protected open(event: Event, index: number) {
    event.preventDefault();
    this.openVariant.emit(index);
  }
}
