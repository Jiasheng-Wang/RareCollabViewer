import { Injectable, signal } from '@angular/core';

/**
 * Background animation settings.
 * Fixed for now: always animate at full speed, even when the system asks for reduced motion,
 * and no pause button.
 */
@Injectable({ providedIn: 'root' })
export class MotionService {
  readonly paused = signal(false);
  readonly calm = signal(false);

  toggle() {
    this.paused.set(!this.paused());
  }
}
