import { ChangeDetectionStrategy, Component, computed, input, linkedSignal } from '@angular/core';
import { OrganSystems, PhenotypeTerm, Sex } from '../../core/api';
import { hpoCountText, hpoRelease, phenotypeTiles, sexChip } from '../../core/phenotype';
import { OrganIcon } from '../../shared/organ-icon';

const SHOWN = 10;     // terms listed per organ system before "+N more"

/**
 * The patient's phenotype as RareCollab was run with it: sex, then one tile per organ system the
 * HPO terms fall in (fixed order, so patients compare at a glance). Terms outside any organ
 * system (onset, inheritance) get one small line below. Part of the sample information block.
 */
@Component({
  selector: 'rcv-phenotype',
  imports: [OrganIcon],
  templateUrl: './phenotype.html',
  styleUrl: './phenotype.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Phenotype {
  readonly terms = input.required<PhenotypeTerm[]>();
  readonly sex = input<Sex | null>(null);
  readonly organs = input<OrganSystems | null>(null);

  protected readonly shown = SHOWN;
  /** Tiles showing all their terms; none for a new sample. */
  protected expanded = linkedSignal({ source: this.terms, computation: () => new Set<string>() });

  protected sexText = computed(() => sexChip(this.sex()));
  protected sexGiven = computed(() => this.sex() === 'male' || this.sex() === 'female');
  protected systems = computed(() => this.organs()?.systems ?? []);
  protected release = computed(() => hpoRelease(this.organs()?.hpo_version));
  protected tiles = computed(() => phenotypeTiles(this.terms(), this.systems()));
  /** Terms in no organ system: onset, inheritance and the like, and IDs the loaded HPO lacks. */
  protected unplaced = computed(() => (this.systems().length ? this.terms().filter((t) => !t.systems.length) : []));
  protected countText = computed(() => hpoCountText(this.terms().length, this.tiles().length));

  /** HPO names obsolete terms "obsolete …"; a tag would say it twice. */
  protected obsoleteTag(t: PhenotypeTerm): boolean {
    return t.status === 'obsolete' && !/^obsolete\b/i.test(t.name ?? '');
  }

  /** Hover text for a term listed under an organ system, when its ID is not the current one. */
  protected termTitle(t: PhenotypeTerm): string | null {
    if (t.status === 'alt_id') return t.resolves_to ? `Alternative ID of ${t.resolves_to}` : 'Alternative ID';
    if (t.status === 'obsolete') return t.resolves_to ? `Obsolete; replaced by ${t.resolves_to}` : 'Obsolete';
    return null;
  }

  /** Why a term is in no organ system, when the term itself does not say (onset, inheritance do). */
  protected unplacedNote(t: PhenotypeTerm): string | null {
    if (t.status === 'unknown') return `not in ${this.release() || 'the loaded HPO release'}`;
    if (t.status === 'obsolete') {
      const now = t.resolves_to ? `now ${t.resolves_to}` : '';
      return this.obsoleteTag(t) ? (now ? `obsolete, ${now}` : 'obsolete') : (now || null);
    }
    if (t.status === 'alt_id' && t.resolves_to) return `alternative ID of ${t.resolves_to}`;
    return null;
  }

  protected toggleTile(key: string) {
    const next = new Set(this.expanded());
    if (next.has(key)) next.delete(key); else next.add(key);
    this.expanded.set(next);
  }
}
