import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy, Component, ElementRef, afterNextRender, inject, input, signal, viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { errorMessage } from '../../core/api';
import { Auth, safeNext } from '../../core/auth';
import { Brand } from '../../shared/brand';
import { Helix } from '../../shared/helix';
import { ThemeToggle } from '../../shared/theme-toggle';

@Component({
  selector: 'rcv-login',
  imports: [RouterLink, Brand, Helix, ThemeToggle],
  templateUrl: './login.html',
  styleUrls: ['../auth-layout.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Login {
  /** Query parameters: where to go after signing in; set when a session ended. */
  readonly next = input<string>();
  readonly expired = input<string>();

  private auth = inject(Auth);
  private router = inject(Router);
  protected username = signal('');
  protected password = signal('');
  protected show = signal(false);
  protected busy = signal(false);
  protected error = signal<string | null>(null);
  private userInput = viewChild<ElementRef<HTMLInputElement>>('user');

  constructor() {
    afterNextRender(() => this.userInput()?.nativeElement.focus());
  }

  protected async submit(event: Event) {
    event.preventDefault();
    if (this.busy()) return;
    const username = this.username().trim();
    if (!username || !this.password()) {
      this.error.set('Enter your username and password.');
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    try {
      const me = await this.auth.login(username, this.password());
      const next = this.next();
      if (me.must_change_password) {
        await this.router.navigate(['/change-password'], { queryParams: safeNext(next) ? { next } : {} });
      } else {
        await this.router.navigateByUrl(safeNext(next) ? next : '/overview');
      }
    } catch (err) {
      this.password.set('');
      this.error.set(err instanceof HttpErrorResponse && err.status === 401
        ? 'Incorrect username or password.'
        : errorMessage(err));
    } finally {
      this.busy.set(false);
    }
  }
}
