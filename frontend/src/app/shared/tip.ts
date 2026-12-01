import { DestroyRef, Directive, ElementRef, inject, input } from '@angular/core';

/** Shows `rcvTip` text in a floating box on hover or keyboard focus. */
@Directive({
  selector: '[rcvTip]',
  host: {
    tabindex: '0',
    '[attr.aria-label]': 'rcvTip()',
    '(mouseenter)': 'show()',
    '(mouseleave)': 'hide()',
    '(focus)': 'show()',
    '(blur)': 'hide()',
  },
})
export class Tip {
  readonly rcvTip = input.required<string>();
  private el: HTMLElement = inject(ElementRef).nativeElement;
  private box: HTMLElement | null = null;
  private onScroll = () => this.hide();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.hide());
  }

  protected show() {
    this.hide();
    const box = document.createElement('div');
    box.className = 'rcv-tip';
    box.setAttribute('role', 'tooltip');
    box.textContent = this.rcvTip();
    document.body.appendChild(box);
    const r = this.el.getBoundingClientRect();
    box.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - box.offsetWidth - 8))}px`;
    box.style.top = `${r.bottom + 6}px`;
    this.box = box;
    window.addEventListener('scroll', this.onScroll, true);
  }

  protected hide() {
    this.box?.remove();
    this.box = null;
    window.removeEventListener('scroll', this.onScroll, true);
  }
}
