import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { Api, Me } from './api';

/** Who is signed in. user(): undefined = not checked yet, null = signed out. */
@Injectable({ providedIn: 'root' })
export class Auth {
  private api = inject(Api);
  private router = inject(Router);
  readonly user = signal<Me | null | undefined>(undefined);
  private pending: Promise<Me | null> | null = null;

  /** Current user, asking the server once if not known yet. */
  ensure(): Promise<Me | null> {
    const u = this.user();
    if (u !== undefined) return Promise.resolve(u);
    this.pending ??= this.refresh().finally(() => (this.pending = null));
    return this.pending;
  }

  async refresh(): Promise<Me | null> {
    try {
      const me = await this.api.me();
      this.user.set(me);
      return me;
    } catch (err) {
      if (err instanceof HttpErrorResponse && err.status === 401) {
        this.user.set(null);
        return null;
      }
      throw err;
    }
  }

  async login(username: string, password: string): Promise<Me> {
    const me = await this.api.login(username, password);
    this.user.set(me);
    return me;
  }

  async logout(to = '/login') {
    try {
      await this.api.logout();
    } finally {
      this.user.set(null);
      await this.router.navigateByUrl(to);
    }
  }

  /** Called when the server says the session is gone (expired, revoked, account disabled). */
  sessionEnded() {
    if (this.user() === null) return;
    this.user.set(null);
    const next = this.router.url;
    void this.router.navigate(['/login'], { queryParams: safeNext(next) ? { next, expired: 1 } : { expired: 1 } });
  }
}

/** Only follow `next` to a path inside this site. */
export function safeNext(next: string | null | undefined): next is string {
  return !!next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/login');
}

/** Signed in (any state). */
export const signedIn: CanActivateFn = async (_route, state) => {
  const auth = inject(Auth);
  const router = inject(Router);
  const user = await auth.ensure().catch(() => null);
  if (user) return true;
  return router.createUrlTree(['/login'], { queryParams: { next: state.url } });
};

/** Signed in with a permanent password: needed for every data page. */
export const readyUser: CanActivateFn = async (_route, state) => {
  const auth = inject(Auth);
  const router = inject(Router);
  const user = await auth.ensure().catch(() => null);
  if (!user) return router.createUrlTree(['/login'], { queryParams: { next: state.url } });
  if (user.must_change_password) {
    return router.createUrlTree(['/change-password'], { queryParams: { next: state.url } });
  }
  return true;
};

/** The sign-in page: skip it when already signed in. */
export const signedOut: CanActivateFn = async (route) => {
  const auth = inject(Auth);
  const router = inject(Router);
  const user = await auth.ensure().catch(() => null);
  if (!user) return true;
  if (user.must_change_password) return router.createUrlTree(['/change-password']);
  const next = route.queryParamMap.get('next');
  return router.parseUrl(safeNext(next) ? next : '/overview');
};
