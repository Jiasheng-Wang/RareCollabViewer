import { DestroyRef, Directive, ElementRef, inject } from '@angular/core';

/**
 * One floating tooltip for many small elements: any descendant with a `data-tip` attribute shows
 * its text on hover. Unlike rcvTip it adds no tab stop per element, for dense grids such as the
 * organ-system icons of every row in the sample list. Line breaks in the text are kept.
 */
@Directive({
  selector: '[rcvTipGroup]',
  host: {
    '(mouseover)': 'over($event)',
    '(mouseleave)': 'hide()',
    '(focusin)': 'over($event)',
    '(focusout)': 'hide()',
  },
})
export class TipGroup {
  private host: HTMLElement = inject(ElementRef).nativeElement;
  private box: HTMLElement | null = null;
  private anchor: Element | null = null;
  private onScroll = () => this.hide();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.hide());
  }

  protected over(event: Event) {
    const el = (event.target as Element | null)?.closest('[data-tip]');
    if (!el || !this.host.contains(el)) return this.hide();
    if (el === this.anchor) return;
    this.hide();
    const box = document.createElement('div');
    box.className = 'rcv-tip';
    box.setAttribute('role', 'tooltip');
    box.textContent = el.getAttribute('data-tip');
    document.body.appendChild(box);
    const r = el.getBoundingClientRect();
    const below = r.bottom + 6 + box.offsetHeight < window.innerHeight;
    box.style.left = `${Math.max(8, Math.min(r.left + r.width / 2 - box.offsetWidth / 2, window.innerWidth - box.offsetWidth - 8))}px`;
    box.style.top = `${below ? r.bottom + 6 : Math.max(8, r.top - 6 - box.offsetHeight)}px`;
    this.box = box;
    this.anchor = el;
    window.addEventListener('scroll', this.onScroll, true);
  }

  protected hide() {
    this.box?.remove();
    this.box = null;
    this.anchor = null;
    window.removeEventListener('scroll', this.onScroll, true);
  }
}
