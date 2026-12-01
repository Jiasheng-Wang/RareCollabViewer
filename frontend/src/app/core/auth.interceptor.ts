import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, throwError } from 'rxjs';
import { Auth } from './auth';

/** Session expired mid-use -> back to sign-in; temporary password -> change it first. */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(Auth);
  const router = inject(Router);
  const quiet = req.url === '/api/login' || req.url === '/api/me';
  return next(req).pipe(
    catchError((err: unknown) => {
      if (err instanceof HttpErrorResponse && !quiet) {
        if (err.status === 401) auth.sessionEnded();
        else if (err.status === 403 && err.error?.detail === 'Password change required') {
          void router.navigateByUrl('/change-password');
        }
      }
      return throwError(() => err);
    }),
  );
};
