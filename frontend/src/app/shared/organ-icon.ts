import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { ORGAN_ICONS } from '../core/organ-icons';

/** Icon of one organ system, in the current text color. Decorative: label it where it is used. */
@Component({
  selector: 'rcv-organ-icon',
  template: `
    <svg [attr.width]="size()" [attr.height]="size()" viewBox="0 0 24 24" fill="none" stroke="currentColor"
         [attr.stroke-width]="stroke()" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
      @for (s of shapes(); track $index) {
        @if (s.d && s.fill) { <path [attr.d]="s.d" fill="currentColor" stroke="none" /> }
        @else if (s.d) { <path [attr.d]="s.d" /> }
        @else if (s.dot) { <circle [attr.cx]="s.cx" [attr.cy]="s.cy" [attr.r]="s.r" fill="currentColor" stroke="none" /> }
        @else { <circle [attr.cx]="s.cx" [attr.cy]="s.cy" [attr.r]="s.r" /> }
      }
    </svg>`,
  styles: `:host { display: inline-flex; flex: none; }`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OrganIcon {
  readonly key = input.required<string>();
  readonly size = input(16);
  /** Thicker lines at small sizes keep the icons readable. */
  readonly stroke = computed(() => (this.size() <= 14 ? 1.9 : this.size() <= 20 ? 1.8 : 1.6));
  protected shapes = computed(() => ORGAN_ICONS[this.key()] ?? ORGAN_ICONS['other']);
}
