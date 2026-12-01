import { Routes } from '@angular/router';
import { readyUser, signedIn, signedOut } from './core/auth';

const T = 'RareCollab Diagnostic Report';

export const routes: Routes = [
  { path: '', pathMatch: 'full', title: T, loadComponent: () => import('./pages/landing/landing').then(m => m.Landing) },
  { path: 'login', title: `Sign in · ${T}`, canActivate: [signedOut], loadComponent: () => import('./pages/login/login').then(m => m.Login) },
  { path: 'change-password', title: `Change password · ${T}`, canActivate: [signedIn],
    loadComponent: () => import('./pages/change-password/change-password').then(m => m.ChangePassword) },
  {
    path: '', canActivate: [readyUser], canActivateChild: [readyUser],
    loadComponent: () => import('./pages/shell/shell').then(m => m.Shell),
    children: [
      { path: 'overview', title: `Overview · ${T}`, loadComponent: () => import('./pages/overview/overview').then(m => m.Overview) },
      { path: 'samples', title: `Samples · ${T}`, loadComponent: () => import('./pages/samples/samples').then(m => m.Samples) },
      // One data source's samples: the same list, opened as a tab in the top bar
      { path: 'sources/:name', title: (route) => `${route.paramMap.get('name')} · ${T}`,
        loadComponent: () => import('./pages/samples/samples').then(m => m.Samples) },
      { path: 'samples/:id', title: `Report · ${T}`, loadComponent: () => import('./pages/report/report').then(m => m.Report) },
    ],
  },
  { path: '**', redirectTo: '' },
];
