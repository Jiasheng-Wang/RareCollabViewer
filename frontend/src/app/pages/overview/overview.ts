import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { Api, DataSource, STATUSES, Status, errorMessage } from '../../core/api';
import { Auth } from '../../core/auth';

interface Segment { status: Status; css: string; n: number; pct: number; }

const CSS: Record<Status, string> = {
  Solved: 'solved', Candidates: 'candidates', Unsolved: 'unsolved', Unknown: 'unknown', 'Not provided': 'none',
};

@Component({
  selector: 'rcv-overview',
  imports: [RouterLink, DecimalPipe],
  templateUrl: './overview.html',
  styleUrl: './overview.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Overview {
  protected auth = inject(Auth);
  private api = inject(Api);
  protected sources = signal<DataSource[] | null>(null);
  protected error = signal<string | null>(null);
  protected readonly legend = STATUSES.map((s) => ({ status: s, css: CSS[s] }));

  protected totals = computed(() => {
    const list = this.sources() ?? [];
    const patients = list.reduce((a, s) => a + s.patients, 0);
    const solved = list.reduce((a, s) => a + (s.status_counts.Solved ?? 0), 0);
    return {
      sources: list.length,
      patients,
      samples: list.reduce((a, s) => a + s.samples, 0),
      solved,
      solvedPct: patients ? Math.round((100 * solved) / patients) : 0,
    };
  });

  constructor() {
    void this.load();
  }

  protected async load() {
    this.error.set(null);
    this.sources.set(null);
    try {
      this.sources.set(await this.api.sources());
    } catch (err) {
      this.error.set(errorMessage(err, "Couldn't load the data sources."));
    }
  }

  protected segments(src: DataSource): Segment[] {
    const total = STATUSES.reduce((a, s) => a + (src.status_counts[s] ?? 0), 0) || 1;
    return STATUSES.map((s) => ({ status: s, css: CSS[s], n: src.status_counts[s] ?? 0, pct: (100 * (src.status_counts[s] ?? 0)) / total }))
      .filter((seg) => seg.n > 0);
  }

  protected summary(src: DataSource): string {
    const word = (s: Segment) => (s.status === 'Candidates' && s.n === 1 ? 'candidate' : s.status.toLowerCase());
    return this.segments(src).map((s) => `${s.n.toLocaleString()} ${word(s)}`).join(' · ');
  }
}
