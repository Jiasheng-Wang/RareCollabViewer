import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { MotionService } from '../core/motion';

/** Pause / play button for the background animation. */
@Component({
  selector: 'rcv-motion-toggle',
  template: `
    <button type="button" (click)="motion.toggle()" [attr.aria-pressed]="motion.paused()" [attr.title]="label()">
      @if (motion.paused()) {
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 1.8v8.4L10 6z" fill="currentColor" /></svg>
      } @else {
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 2h2v8H3zM7 2h2v8H7z" fill="currentColor" /></svg>
      }
      <span>{{ label() }}</span>
    </button>
  `,
  styles: `
    :host { display: inline-flex; }
    button {
      display: inline-flex; align-items: center; gap: 7px; height: 28px; padding: 0 11px 0 9px;
      border: 1px solid var(--motion-line, var(--line)); border-radius: 999px; cursor: pointer;
      background: var(--motion-bg, color-mix(in srgb, var(--surface) 70%, transparent));
      color: var(--motion-ink, var(--muted)); font-size: 12px; font-weight: 500;
      transition: color .15s, border-color .15s;
    }
    button:hover { color: var(--motion-ink-hover, var(--ink)); border-color: var(--motion-ink, var(--muted)); }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MotionToggle {
  protected motion = inject(MotionService);
  protected label = computed(() => (this.motion.paused() ? 'Play animation' : 'Pause animation'));
}
