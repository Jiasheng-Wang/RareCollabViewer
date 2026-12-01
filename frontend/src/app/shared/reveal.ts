import { DestroyRef, Directive, ElementRef, afterNextRender, inject } from '@angular/core';

/** Adds the class "in" the first time the element scrolls into view (for entrance transitions). */
@Directive({ selector: '[rcvReveal]' })
export class Reveal {
  constructor() {
    const el: HTMLElement = inject(ElementRef).nativeElement;
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      if (!('IntersectionObserver' in window)) {
        el.classList.add('in');
        return;
      }
      const io = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          el.classList.add('in');
          io.disconnect();
        }
      }, { threshold: 0.15 });
      io.observe(el);
      destroyRef.onDestroy(() => io.disconnect());
    });
  }
}
