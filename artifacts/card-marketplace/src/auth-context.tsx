import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

export type AuthUser = {
  id: string;
  username: string;
  email: string;
  createdAt: string;
  isSeller: boolean;
  isAdmin: boolean;
};

type Credentials = {
  email: string;
  password: string;
};

type Registration = Credentials & {
  username: string;
  accountType: "member" | "seller" | "admin";
};
type AccountType = Registration["accountType"];
type AuthResponse<T> = T & { sessionExpiresAt?: string };

type AuthContextValue = {
  user: AuthUser | null;
  isLoaded: boolean;
  isSignedIn: boolean;
  register: (values: Registration) => Promise<AuthUser>;
  signIn: (values: Credentials & { accountType?: "member" | "seller" | "admin" }) => Promise<AuthUser>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

async function authRequest<T>(path: string, body?: unknown): Promise<AuthResponse<T>> {
  const response = await fetch(`/api/auth/${path}`, {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null) as
    | { user?: AuthUser; message?: string }
    | null;

  if (!response.ok) {
    throw new Error(payload?.message || "Authentication could not be completed.");
  }
  if (!payload) {
    throw new Error("The server returned an invalid authentication response.");
  }
  return payload as AuthResponse<T>;
}

function parseSessionExpiry(value?: string) {
  if (!value) return null;
  const expiresAt = Date.parse(value);
  return Number.isFinite(expiresAt) ? expiresAt : null;
}

export function LocalAuthProvider({
  children,
  accountType = "member",
}: {
  children: ReactNode;
  accountType?: AccountType;
}) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoaded, setIsLoaded] = useState(false);
  const [sessionExpiresAt, setSessionExpiresAt] = useState<number | null>(null);

  const refresh = useCallback(async () => {
    try {
      const result = await authRequest<{ user: AuthUser }>(`me?accountType=${accountType}`);
      setUser(result.user);
      setSessionExpiresAt(parseSessionExpiry(result.sessionExpiresAt));
    } catch (error) {
      if (error instanceof Error && error.message !== "Authentication required.") {
        console.error("Could not restore the local session.", error);
      }
      setUser(null);
      setSessionExpiresAt(null);
    } finally {
      setIsLoaded(true);
    }
  }, [accountType]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const handleUnauthorized = () => {
      setUser(null);
      setSessionExpiresAt(null);
    };
    window.addEventListener("vaultline:unauthorized", handleUnauthorized);
    return () => window.removeEventListener("vaultline:unauthorized", handleUnauthorized);
  }, []);

  useEffect(() => {
    if (!user || sessionExpiresAt === null) return;
    const remaining = sessionExpiresAt - Date.now();
    if (remaining <= 0) {
      setUser(null);
      setSessionExpiresAt(null);
      return;
    }
    const timeout = window.setTimeout(() => {
      setUser(null);
      setSessionExpiresAt(null);
    }, remaining);
    return () => window.clearTimeout(timeout);
  }, [user, sessionExpiresAt]);

  const register = useCallback(async (values: Registration) => {
    const result = await authRequest<{ user: AuthUser }>("register", { ...values, accountType });
    setUser(result.user);
    setSessionExpiresAt(parseSessionExpiry(result.sessionExpiresAt));
    return result.user;
  }, [accountType]);

  const signIn = useCallback(async (values: Credentials & { accountType?: AccountType }) => {
    const result = await authRequest<{ user: AuthUser }>("login", { ...values, accountType });
    setUser(result.user);
    setSessionExpiresAt(parseSessionExpiry(result.sessionExpiresAt));
    return result.user;
  }, [accountType]);

  const signOut = useCallback(async () => {
    try {
      await authRequest<{ ok: boolean }>("logout", { accountType });
    } finally {
      setUser(null);
      setSessionExpiresAt(null);
    }
  }, [accountType]);

  const value = useMemo<AuthContextValue>(() => ({
    user,
    isLoaded,
    isSignedIn: Boolean(user),
    register,
    signIn,
    signOut,
  }), [user, isLoaded, register, signIn, signOut]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useLocalAuth() {
  const value = useContext(AuthContext);
  if (!value) {
    throw new Error("useLocalAuth must be used inside LocalAuthProvider.");
  }
  return value;
}