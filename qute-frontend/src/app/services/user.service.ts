import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, Subject, Subscription, tap, BehaviorSubject, of, catchError, map } from 'rxjs';
import { ReperService } from './reper.service';
import { UserProfile } from '../model/UserProfile';
import { environment } from '../../environments/environment';
import * as localforage from 'localforage';
import { shareReplay } from 'rxjs/operators';

@Injectable({
  providedIn: 'root'
})
export class UserService {

  public login$ = new Subject<void>();

  public isAuthenticated$ = new BehaviorSubject<boolean>(false);
  public currentUserProfile$ = new BehaviorSubject<UserProfile | null>(null);
  private sessionCache$: Observable<boolean> | null = null;

  constructor(private client: HttpClient, private reperService: ReperService) { }

  get currentUserProfile(): UserProfile | null {
    return this.currentUserProfile$.value;
  }

  login(email: string, pwd: string): Observable<any> {
    return this.client.post<any>(`${environment.api.core}/users/login`, { email, pwd }, { responseType: 'text' as 'json', withCredentials: true })
      .pipe(
        tap(res => {
          const text = typeof res === 'string' ? res.trim() : '';
          if (text !== '2fa' && text !== '"2fa"') {
            sessionStorage.setItem('email', email);
            this.isAuthenticated$.next(true);
            this.login$.next();
            this.sessionCache$ = null;
          }
        })
      );
  }

  verify2FACode(email: string, code: string): Observable<any> {
    return this.client.post<any>(`${environment.api.core}/users/verify2FACode`, { email, code }, { withCredentials: true })
      .pipe(
        tap(() => {
          sessionStorage.setItem('email', email);
          this.isAuthenticated$.next(true);
          this.login$.next();
          this.sessionCache$ = null;
        })
      );
  }

  checkSession(forceRefresh = false): Observable<boolean> {
    if (this.sessionCache$ && !forceRefresh) {
      return this.sessionCache$;
    }

    this.sessionCache$ = this.reperService.getUser().pipe(
      tap(user => {
        if (user && user.email) {
          sessionStorage.setItem('email', user.email);
          this.isAuthenticated$.next(true);
          this.currentUserProfile$.next(user);
        } else {
          this.clearAuthStateOnly();
        }
      }),
      map(user => !!(user && user.email)),
      catchError(() => {
        this.clearAuthStateOnly();
        return of(false);
      }),
      shareReplay(1)
    );

    return this.sessionCache$;
  }

  logout(): void {
    this.client.post(`${environment.api.core}/users/logout`, {}, { withCredentials: true }).subscribe({
      next: () => {
        this.clearSession();
      },
      error: () => {
        // Even if the backend fails, we should clear the local session
        this.clearSession();
      }
    });

  }

  private clearAuthStateOnly(): void {
    sessionStorage.removeItem('email');
    this.isAuthenticated$.next(false);
    this.currentUserProfile$.next(null);
    this.sessionCache$ = null;
  }

  private clearSession(): void {
    this.clearAuthStateOnly();

    // Clear all cached projects from localforage on explicit logout
    localforage.keys().then((keys: string[]) => {
      const keysToRemove = keys.filter(key => key && (key.startsWith('qute_project_') || key.startsWith('qumu_project_')));
      Promise.all(keysToRemove.map(key => localforage.removeItem(key)))
        .catch(e => console.warn("Error clearing localForage cache on logout", e));
    }).catch(e => console.error("Error retrieving localforage keys", e));
  }
}
