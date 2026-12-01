import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** RareCollab icon + product name. */
@Component({
  selector: 'rcv-brand',
  template: `
    <img class="mark" src="rarecollab-icon.png" alt="" width="32" height="32" />
    @if (full()) {
      <span class="name"><span class="strong">RareCollab</span> <span class="light">Diagnostic Report</span></span>
    } @else {
      <span class="name"><span class="strong">RareCollab</span></span>
    }
  `,
  styles: `
    :host { display: inline-flex; align-items: center; gap: 10px; color: var(--ink); }
    .mark { width: 32px; height: 32px; flex: none; }
    .name { display: inline-flex; gap: .3em; font-size: 16px; letter-spacing: -0.01em; white-space: nowrap; }
    .strong { font-weight: 600; }
    .light { font-weight: 400; color: var(--muted); }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Brand {
  readonly full = input(false);
}
