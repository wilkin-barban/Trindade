import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useMemo,
  type ReactNode,
} from 'react';
import {
  api,
  clearStoredSession,
  getAccessToken,
  logoutSession,
  refreshTokenOnce,
  AUTH_SESSION_REFRESHED_EVENT,
} from '../api/client';
import { clearAeroAutoRead } from '../lib/aero-auto-read';
import { clearAeroSessionPassword } from '../lib/aero-integration';
import {
  activeStorageUserId,
  clearSensitiveUserState,
  purgeLegacySharedState,
  setActiveStorageUser,
} from '../lib/user-storage';

export interface User {
  id: number;
  username: string;
  role: string;
  /** True while the server-issued temporary password is still in force: only changing it is allowed. */
  mustChangePassword: boolean;
}

/** The user as the API names it; the flag arrives snake_case and is mapped once, here. */
interface ApiUser {
  id: number;
  username: string;
  role: string;
  must_change_password?: boolean;
}

function mapApiUser(raw: ApiUser): User {
  return {
    id: raw.id,
    username: raw.username,
    role: raw.role,
    mustChangePassword: raw.must_change_password === true,
  };
}

export interface AuthState {
  user: User | null;
  token: string | null;
  isLoading: boolean;
  login: (username: string, password: string) => Promise<User>;
  logout: () => void;
}

const AuthContext = createContext<AuthState | null>(null);

/**
 * The cached identity, and nothing else.
 *
 * `auth_user` is a name and a role, not a credential: it is what lets a reload show the shell while the session
 * is still being renewed. The tokens are elsewhere on purpose -- the access token in memory, the session in an
 * `HttpOnly` cookie -- so a script that reads this storage gets a display name and no key to the plant.
 */
const STORED_USER_KEY = 'auth_user';

function readStoredUser(): User | null {
  const raw = localStorage.getItem(STORED_USER_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<User>;
    if (typeof parsed.id !== 'number' || typeof parsed.username !== 'string' || typeof parsed.role !== 'string') {
      return null;
    }
    // A user cached by an older build has no flag: it paints as a normal session until `/auth/me` answers.
    return { ...parsed, mustChangePassword: parsed.mustChangePassword === true } as User;
  } catch {
    return null;
  }
}

/**
 * Fase 3 (9A): al entrar una cuenta, el estado local pasa a su namespace.
 * Las claves legacy compartidas se borran (sin dueño no se migran) y el
 * estado sensible de la cuenta anterior en este navegador se limpia; su
 * trabajo debido al ERP queda bajo su namespace, invisible para esta cuenta.
 */
function adoptStorageUser(userId: number): void {
  const previous = activeStorageUserId();
  if (previous !== null && previous !== userId) {
    clearSensitiveUserState(previous);
  }
  purgeLegacySharedState();
  setActiveStorageUser(userId);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  // The cached name paints the shell while the cookie is being renewed; it is a hint for the first frame, never
  // the proof of a session.
  const [user, setUser] = useState<User | null>(() => readStoredUser());
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // A background renewal hands the provider a new access token. The refresh token never travels in this
  // event: it left JavaScript the moment the server set the cookie.
  useEffect(() => {
    const handleRefreshed = (event: Event) => {
      const custom = event as CustomEvent<{ token?: string; mustChangePassword?: boolean }>;
      if (custom.detail?.token) {
        setToken(custom.detail.token);
      }
      // A renewal also reports the flag: an administrator may have reset this account's password while
      // the tab was open, and the guards should learn it from the renewal, not from the next refusal.
      if (typeof custom.detail?.mustChangePassword === 'boolean') {
        const flag = custom.detail.mustChangePassword;
        setUser((current) => {
          if (!current || current.mustChangePassword === flag) return current;
          const next = { ...current, mustChangePassword: flag };
          localStorage.setItem(STORED_USER_KEY, JSON.stringify(next));
          return next;
        });
      }
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener(AUTH_SESSION_REFRESHED_EVENT, handleRefreshed);
      return () => {
        window.removeEventListener(AUTH_SESSION_REFRESHED_EVENT, handleRefreshed);
      };
    }
  }, []);

  // Restore the session on mount from the cookie, which every tab shares and a reload keeps.
  //
  // The cookie is the session, not the cached user: `localStorage` can be cleared by the browser, by a privacy
  // setting or by a person tidying up, and a browser that still holds a valid HttpOnly cookie is still signed
  // in. Gating this on the cached name turned that into a silent sign-out. The price is one refused refresh on
  // a genuinely anonymous visit, and a refusal is not an error the operator caused, so it stays quiet.
  useEffect(() => {
    let cancelled = false;

    async function restoreSession() {
      // The renewal is the sign-in proof now: the browser presents the cookie, and only a rotated session
      // answers with an access token.
      const renewed = await refreshTokenOnce(null);
      if (!renewed) {
        // A person who signs in while this renewal is in flight has already proved the session: the refusal of
        // the cookie they no longer had must not sign them back out.
        if (getAccessToken()) {
          if (!cancelled) setIsLoading(false);
          return;
        }
        clearStoredSession();
        if (!cancelled) {
          setToken(null);
          setUser(null);
          setIsLoading(false);
        }
        return;
      }

      try {
        const data = await api.get<{ user: ApiUser }>('/auth/me');
        if (!cancelled) {
          const restored = mapApiUser(data.user);
          adoptStorageUser(restored.id);
          setToken(getAccessToken());
          setUser(restored);
          localStorage.setItem(STORED_USER_KEY, JSON.stringify(restored));
          setIsLoading(false);
        }
      } catch {
        if (getAccessToken()) {
          if (!cancelled) setIsLoading(false);
          return;
        }
        clearStoredSession();
        if (!cancelled) {
          setToken(null);
          setUser(null);
          setIsLoading(false);
        }
      }
    }

    void restoreSession();

    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(
    async (username: string, password: string): Promise<User> => {
      // The client declares itself as the web on every call, so the server answers with the access token and
      // sets the session cookie instead of putting the refresh token in the body.
      const response = await api.post<{ token: string; user: ApiUser }>(
        '/auth/login',
        { username, password }
      );

      const signedIn = mapApiUser(response.user);
      adoptStorageUser(signedIn.id);
      localStorage.setItem(STORED_USER_KEY, JSON.stringify(signedIn));
      setToken(response.token);
      setUser(signedIn);

      return signedIn;
    },
    []
  );

  const logout = useCallback(() => {
    // Best-effort server call: it revokes the session the cookie names and clears the cookie. The browser
    // forgets everything here regardless, so a failed network call cannot leave the tab signed in.
    void logoutSession().catch(() => undefined);

    clearStoredSession();
    // The ERP password belongs to the session it was typed in: logging out of Trindade closes it too.
    clearAeroSessionPassword();
    // A mark left behind would fire a plant read in the next session, for a launch this one made.
    clearAeroAutoRead();
    setToken(null);
    setUser(null);
  }, []);

  const value = useMemo(() => ({ user, token, isLoading, login, logout }), [user, token, isLoading, login, logout]);

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an <AuthProvider>');
  }
  return ctx;
}
