import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';
import { Api } from './api';
import { Auth } from './auth';

/** A sample list: all data sources, or one data source (its own tab in the top bar). */
export interface ListPlace {
  kind: 'all' | 'source';
  name: string | null;      // the data source, for kind 'source'
  url: string;              // path and query: filters, sort and page come back with it
}

/** A data source opened as a tab, and the list it last showed (filters, page). */
export interface SourceTab { name: string; url: string; }

/** Route to one data source's sample list. */
export function sourcePath(name: string): string[] {
  return ['/sources', name];
}

/** The sample list a URL shows, if it is one. */
export function listPlaceOf(router: Router, url: string): ListPlace | null {
  const segments = router.parseUrl(url).root.children['primary']?.segments.map((s) => s.path) ?? [];
  if (segments.length === 1 && segments[0] === 'samples') return { kind: 'all', name: null, url };
  if (segments.length === 2 && segments[0] === 'sources') return { kind: 'source', name: segments[1], url };
  return null;
}

/**
 * Where the user has been in this page session: the list "Back" returns to from a sample, and
 * where each list was scrolled. In memory only, so a reload or a new browser tab starts fresh
 * (Back then goes to the sample's own data source).
 */
@Injectable({ providedIn: 'root' })
export class NavMemory {
  /** Current URL (path and query), updated after each navigation. */
  readonly url = signal('');
  /** The sample list the user was last on. */
  readonly lastList = signal<ListPlace | null>(null);
  /** Data source of the sample page on screen; null on other pages. */
  readonly sampleSource = signal<string | null>(null);

  private scrolls = new Map<string, number>();
  private pending: { url: string; y: number } | null = null;

  rememberScroll(url: string, y: number) {
    this.scrolls.delete(url);
    this.scrolls.set(url, y);
    if (this.scrolls.size > 50) this.scrolls.delete(this.scrolls.keys().next().value!);
  }

  /** A list was entered: once its rows are on the page it goes back to where it was left. */
  restoreLater(url: string) {
    const y = this.scrolls.get(url);
    this.pending = y ? { url, y } : null;
  }

  /** The position to restore for this list, once. */
  takeScroll(url: string): number | null {
    const p = this.pending;
    if (!p || p.url !== url) return null;
    this.pending = null;
    return p.y;
  }
}

/**
 * Data sources opened as tabs in the top bar. Which tabs are open is kept per user in this
 * browser (data source names only, no searches); each tab's filters are kept while the page is
 * open. Tabs of data sources the account can no longer see are dropped.
 */
@Injectable({ providedIn: 'root' })
export class SourceTabs {
  private api = inject(Api);
  private router = inject(Router);
  readonly tabs = signal<SourceTab[]>([]);
  private user: string | null = null;

  constructor() {
    const auth = inject(Auth);
    effect(() => {
      const user = auth.user()?.username ?? null;
      untracked(() => this.load(user));
    });
  }

  has(name: string) {
    return this.tabs().some((t) => t.name === name);
  }

  /** Add a tab (if missing) showing this list. */
  open(name: string, url: string) {
    if (this.has(name)) return this.remember(name, url);
    this.tabs.update((t) => [...t, { name, url }]);
    this.save();
  }

  /** The list a tab shows now, so clicking the tab comes back to it. */
  remember(name: string, url: string) {
    if (this.tabs().some((t) => t.name === name && t.url !== url)) {
      this.tabs.update((t) => t.map((x) => (x.name === name ? { ...x, url } : x)));
    }
  }

  /** Close a tab; returns its neighbour (to show instead), or null when none is left. */
  close(name: string): SourceTab | null {
    const list = this.tabs(), i = list.findIndex((t) => t.name === name);
    if (i < 0) return null;
    const rest = list.filter((t) => t.name !== name);
    this.tabs.set(rest);
    this.save();
    return rest[Math.min(i, rest.length - 1)] ?? null;
  }

  private defaultUrl(name: string) {
    return this.router.serializeUrl(this.router.createUrlTree(sourcePath(name)));
  }

  private key(user: string) {
    return `rcv-source-tabs:${user}`;
  }

  private load(user: string | null) {
    if (user === this.user) return;
    this.user = user;
    let names: string[] = [];
    if (user) {
      try {
        const saved: unknown = JSON.parse(localStorage.getItem(this.key(user)) ?? '[]');
        if (Array.isArray(saved)) names = saved.filter((x): x is string => typeof x === 'string');
      } catch { /* storage unavailable: start without tabs */ }
    }
    this.tabs.set(names.map((name) => ({ name, url: this.defaultUrl(name) })));
    if (!user || !names.length) return;
    this.api.sources().then((list) => {
      if (this.user !== user) return;
      const visible = new Set(list.map((s) => s.name));
      if (this.tabs().some((t) => !visible.has(t.name))) {
        this.tabs.update((t) => t.filter((x) => visible.has(x.name)));
        this.save();
      }
    }, () => {});
  }

  private save() {
    if (!this.user) return;
    try {
      localStorage.setItem(this.key(this.user), JSON.stringify(this.tabs().map((t) => t.name)));
    } catch { /* storage unavailable: tabs last until the page closes */ }
  }
}

/**
 * Router bookkeeping, started once at app start:
 * - a new page starts at the top; a list comes back where it was left (after its rows load);
 *   query-only changes (tabs, filters, paging) are left to the page itself;
 * - remembers the last sample list (for "Back") and each data source tab's filters.
 */
export function trackNavigation() {
  const router = inject(Router);
  const memory = inject(NavMemory);
  const tabs = inject(SourceTabs);
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  let lastUrl: string | null = null;
  router.events.subscribe((e) => {
    if (e instanceof NavigationStart && lastUrl && listPlaceOf(router, lastUrl)) memory.rememberScroll(lastUrl, window.scrollY);
    if (!(e instanceof NavigationEnd)) return;
    const url = e.urlAfterRedirects;
    const place = listPlaceOf(router, url);
    if (lastUrl !== null && pathOf(url) !== pathOf(lastUrl)) {
      if (place) memory.restoreLater(url);
      window.scrollTo(0, 0);
    }
    if (place) memory.lastList.set(place);
    if (place?.kind === 'source') tabs.remember(place.name!, url);
    memory.url.set(url);
    lastUrl = url;
  });
}

function pathOf(url: string) {
  return url.split(/[?#]/)[0];
}
