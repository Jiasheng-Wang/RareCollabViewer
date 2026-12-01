import { Injectable, signal } from '@angular/core';

export type Theme = 'light' | 'dark';
const KEY = 'rcv-theme';

/** Light/dark theme. Follows the system until the user picks one; the pick is remembered per browser. */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  readonly theme = signal<Theme>(this.current());

  constructor() {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    mq?.addEventListener('change', (e) => {
      if (this.saved() === null) this.apply(e.matches ? 'dark' : 'light');
    });
  }

  toggle() {
    const next: Theme = this.theme() === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem(KEY, next); } catch { /* storage unavailable: still switch for this page */ }
    this.apply(next);
  }

  private apply(t: Theme) {
    document.documentElement.setAttribute('data-theme', t);
    this.theme.set(t);
  }

  private saved(): Theme | null {
    try {
      const t = localStorage.getItem(KEY);
      return t === 'light' || t === 'dark' ? t : null;
    } catch {
      return null;
    }
  }

  private current(): Theme {
    const attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'light' || attr === 'dark') return attr;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
}
