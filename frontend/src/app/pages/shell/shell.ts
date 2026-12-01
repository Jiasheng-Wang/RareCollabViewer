import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { NavMemory, SourceTabs, listPlaceOf } from '../../core/navigation';
import { AccountMenu } from '../../shared/account-menu';
import { Brand } from '../../shared/brand';
import { ThemeToggle } from '../../shared/theme-toggle';

/**
 * Signed-in layout: top bar with Overview, Samples (all data sources), one closable tab per
 * opened data source, and the account menu.
 */
@Component({
  selector: 'rcv-shell',
  imports: [RouterOutlet, RouterLink, AccountMenu, Brand, ThemeToggle],
  templateUrl: './shell.html',
  styleUrl: './shell.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Shell {
  private router = inject(Router);
  private memory = inject(NavMemory);
  protected sourceTabs = inject(SourceTabs);

  protected tabs = computed(() => this.sourceTabs.tabs().map((t) => ({ ...t, link: this.router.parseUrl(t.url) })));

  /**
   * Which item of the bar is current: 'overview', 'all', 'source:<name>' or ''. A sample page
   * belongs to the list it was opened from, else to its own data source when that tab is open.
   */
  protected section = computed(() => {
    const url = this.memory.url();
    const place = listPlaceOf(this.router, url);
    if (place) return place.kind === 'all' ? 'all' : `source:${place.name}`;
    const path = url.split(/[?#]/)[0];
    if (path === '/overview') return 'overview';
    if (path.startsWith('/samples/')) {
      const from = this.memory.lastList();
      if (from) return from.kind === 'all' ? 'all' : `source:${from.name}`;
      const source = this.memory.sampleSource();
      return source && this.sourceTabs.has(source) ? `source:${source}` : 'all';
    }
    return '';
  });

  /** Close a data source tab; if its list is on screen, show the next tab (or the overview). */
  protected close(name: string) {
    const place = listPlaceOf(this.router, this.memory.url());
    const next = this.sourceTabs.close(name);
    if (place?.kind === 'source' && place.name === name) void this.router.navigateByUrl(next ? next.url : '/overview');
  }
}
