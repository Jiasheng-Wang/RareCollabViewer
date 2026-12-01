import { ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core';
import { OrganSystems, SampleDetail } from '../../core/api';
import { PhenotypeTile, hpoCountText, phenotypeTiles, sexChip, systemTip } from '../../core/phenotype';
import { shortDate } from '../../core/status';
import { OrganIcon } from '../../shared/organ-icon';
import { TipGroup } from '../../shared/tip-group';
import { Phenotype } from './phenotype';

/**
 * Everything about the patient that does not depend on the variant: diagnosis, analysis,
 * annotation, import, source file (admins only) and the phenotype. Folds to one line with the
 * diagnosed gene, sex, HPO count and the organ systems involved.
 */
@Component({
  selector: 'rcv-sample-info',
  imports: [OrganIcon, Phenotype, TipGroup],
  templateUrl: './sample-info.html',
  styleUrl: './sample-info.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SampleInfo {
  readonly sample = input.required<SampleDetail['sample']>();
  readonly organs = input<OrganSystems | null>(null);
  /** Folded to the title row. The sample page owns it, so it survives switching tabs. */
  readonly collapsed = model(false);

  protected readonly shortDate = shortDate;
  protected tiles = computed(() => phenotypeTiles(this.sample().phenotype, this.organs()?.systems ?? []));
  protected countText = computed(() => hpoCountText(this.sample().phenotype.length, this.tiles().length));
  protected sexText = computed(() => sexChip(this.sample().sex));
  protected sexGiven = computed(() => this.sample().sex === 'male' || this.sample().sex === 'female');

  protected tip(tile: PhenotypeTile) {
    return systemTip(tile.system, tile.terms.map((t) => t.name ?? t.id));
  }

  protected toggle() {
    this.collapsed.update((c) => !c);
  }
}
