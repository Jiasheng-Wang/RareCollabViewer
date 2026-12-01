import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Auth } from '../core/auth';

/** Signed-in user's name with a menu: change password, sign out. */
@Component({
  selector: 'rcv-account-menu',
  imports: [RouterLink],
  template: `
    @if (auth.user(); as user) {
      <button type="button" class="account-btn" (click)="open.set(!open())"
              aria-haspopup="menu" [attr.aria-expanded]="open()" aria-controls="account-menu">
        <span class="avatar" aria-hidden="true">{{ initial() }}</span>
        <span class="uname">{{ user.username }}</span>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
      </button>
      @if (open()) {
        <div id="account-menu" class="menu" role="menu">
          <div class="menu-head">
            <span class="muted">Signed in as</span>
            <span class="who"><b>{{ user.username }}</b>
              @if (user.is_admin) { <span class="badge badge-primary">Admin</span> }
            </span>
          </div>
          <a role="menuitem" routerLink="/change-password" (click)="open.set(false)">Change password</a>
          <button type="button" role="menuitem" (click)="signOut()">Sign out</button>
        </div>
      }
    }
  `,
  styles: `
    :host { position: relative; display: inline-flex; }
    .account-btn {
      display: flex; align-items: center; gap: 8px; height: 38px; padding: 0 10px 0 4px;
      border: 1px solid transparent; border-radius: 999px; background: transparent; cursor: pointer; color: var(--ink-2);
    }
    .account-btn:hover, .account-btn[aria-expanded="true"] { background: var(--surface-2); border-color: var(--line); color: var(--ink); }
    .avatar {
      display: grid; place-items: center; width: 30px; height: 30px; border-radius: 50%;
      background: var(--primary-soft); color: var(--primary); font-size: 13px; font-weight: 600;
    }
    .uname { font-size: 14px; font-weight: 500; max-width: 16ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .menu {
      position: absolute; right: 0; top: calc(100% + 8px); z-index: 30; min-width: 230px; padding: 6px;
      background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius);
      box-shadow: var(--shadow); animation: pop .14s ease-out;
    }
    @keyframes pop { from { opacity: 0; transform: translateY(-4px); } }
    .menu-head { display: grid; gap: 2px; padding: 8px 10px 10px; margin-bottom: 4px; border-bottom: 1px solid var(--line); font-size: 13px; }
    .who { display: flex; align-items: center; gap: 8px; font-size: 14px; }
    .menu a, .menu button {
      display: flex; width: 100%; padding: 8px 10px; border: 0; border-radius: 6px; background: transparent;
      font-size: 14px; color: var(--ink); text-align: left; text-decoration: none; cursor: pointer;
    }
    .menu a:hover, .menu button:hover { background: var(--surface-2); }
    @media (max-width: 720px) {
      .uname { display: none; }
      .account-btn { padding: 0 6px 0 4px; }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:click)': 'onDocumentClick($event)',
    '(document:keydown.escape)': 'open.set(false)',
  },
})
export class AccountMenu {
  /** Where to go after signing out. */
  readonly signOutTo = input('/login');

  protected auth = inject(Auth);
  private el: HTMLElement = inject(ElementRef).nativeElement;
  protected open = signal(false);
  protected initial = computed(() => (this.auth.user()?.username ?? '?').charAt(0).toUpperCase());

  protected onDocumentClick(e: MouseEvent) {
    if (this.open() && !this.el.contains(e.target as Node)) this.open.set(false);
  }

  protected signOut() {
    this.open.set(false);
    void this.auth.logout(this.signOutTo());
  }
}
