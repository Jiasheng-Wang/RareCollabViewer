import {
  ChangeDetectionStrategy, Component, ElementRef, afterNextRender, computed, inject, input, signal, viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, errorMessage } from '../../core/api';
import { Auth, safeNext } from '../../core/auth';
import { Brand } from '../../shared/brand';
import { ThemeToggle } from '../../shared/theme-toggle';

const MIN_LENGTH = 6;      // same rule as the server (users.py)

@Component({
  selector: 'rcv-change-password',
  imports: [RouterLink, Brand, ThemeToggle],
  templateUrl: './change-password.html',
  styleUrls: ['../auth-layout.css', './change-password.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChangePassword {
  readonly next = input<string>();

  protected auth = inject(Auth);
  private api = inject(Api);
  private router = inject(Router);
  protected readonly minLength = MIN_LENGTH;
  protected current = signal('');
  protected fresh = signal('');
  protected confirm = signal('');
  protected show = signal(false);
  protected busy = signal(false);
  protected error = signal<string | null>(null);
  protected forced = computed(() => !!this.auth.user()?.must_change_password);
  private firstInput = viewChild<ElementRef<HTMLInputElement>>('first');

  protected checks = computed(() => {
    const p = this.fresh(), user = this.auth.user()?.username ?? '';
    return [
      { ok: p.length >= MIN_LENGTH, text: `At least ${MIN_LENGTH} characters` },
      { ok: !!p && p.toLowerCase() !== user.toLowerCase(), text: 'Not the same as your username' },
      { ok: !!p && p !== this.current(), text: 'Different from the current password' },
      { ok: !!p && p === this.confirm(), text: 'Both new passwords match' },
    ];
  });
  protected valid = computed(() => !!this.current() && this.checks().every((c) => c.ok));

  constructor() {
    afterNextRender(() => this.firstInput()?.nativeElement.focus());
  }

  protected async submit(event: Event) {
    event.preventDefault();
    if (this.busy()) return;
    if (!this.valid()) {
      this.error.set(this.current() ? 'The new password does not meet the requirements below.' : 'Enter your current password.');
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.api.changePassword(this.current(), this.fresh());
      await this.auth.refresh();
      const next = this.next();
      await this.router.navigateByUrl(safeNext(next) && !next.startsWith('/change-password') ? next : '/overview');
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.busy.set(false);
    }
  }
}
