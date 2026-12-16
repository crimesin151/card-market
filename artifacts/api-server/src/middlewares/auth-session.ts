import { createHash } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import { pool } from "@workspace/db";

export type AuthAccountType = "member" | "seller" | "admin";

const AUTH_COOKIE_NAMES: Record<AuthAccountType, string> = {
  member: "card_market_member_session",
  seller: "card_market_seller_session",
  admin: "card_market_admin_session",
};
const LEGACY_AUTH_COOKIE_NAME = "card_market_session";
export const SESSION_DURATION_MS = 72 * 60 * 60 * 1000;

export type AuthenticatedUser = {
  id: string;
  username: string;
  email: string;
  createdAt: string;
  isSeller: boolean;
  isAdmin: boolean;
};

declare global {
  namespace Express {
    interface Request {
      authenticatedUser?: AuthenticatedUser;
      authenticatedSessionExpiresAt?: string;
    }
  }
}

function readCookie(req: Request, name: string): string | null {
  const cookie = req.get("cookie");
  if (!cookie) return null;
  const entry = cookie.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  if (!entry) return null;
  try {
    const value = decodeURIComponent(entry.slice(name.length + 1));
    return /^[A-Za-z0-9_-]{40,64}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

export function readSessionToken(req: Request, accountType: AuthAccountType): string | null {
  return readCookie(req, AUTH_COOKIE_NAMES[accountType])
    ?? readCookie(req, LEGACY_AUTH_COOKIE_NAME);
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function cookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/api",
    maxAge: SESSION_DURATION_MS,
  };
}

export function setSessionCookie(res: Response, token: string, accountType: AuthAccountType) {
  res.cookie(AUTH_COOKIE_NAMES[accountType], token, cookieOptions());
  res.clearCookie(LEGACY_AUTH_COOKIE_NAME, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api",
  });
}

export function clearSessionCookie(res: Response, accountType: AuthAccountType) {
  const options = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/api",
  };
  res.clearCookie(AUTH_COOKIE_NAMES[accountType], options);
  res.clearCookie(LEGACY_AUTH_COOKIE_NAME, options);
}

async function loadAuthenticatedUser(
  req: Request,
  res: Response,
  accountType: AuthAccountType,
): Promise<AuthenticatedUser | null> {
  const token = readSessionToken(req, accountType);
  if (!token) return null;

  const result = await pool.query(
    `SELECT u.id, u.username, u.email, u.created_at,
            (u.is_seller OR (
              u.is_admin = FALSE
              AND EXISTS (SELECT 1 FROM seller_profiles sp WHERE sp.seller_id = u.id)
            )) AS is_seller,
            u.is_admin,
            LEAST(s.expires_at, s.created_at + ($2 * INTERVAL '1 millisecond')) AS session_expires_at
     FROM auth_sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1
       AND s.expires_at > NOW()
       AND s.created_at + ($2 * INTERVAL '1 millisecond') > NOW()`,
    [hashSessionToken(token), SESSION_DURATION_MS],
  );
  if (!result.rowCount) {
    clearSessionCookie(res, accountType);
    return null;
  }
  const row = result.rows[0] as {
    id: string;
    username: string;
    email: string;
    created_at: string | Date;
    is_seller: boolean;
    is_admin: boolean;
    session_expires_at?: string | Date;
  };
  if (row.session_expires_at) {
    req.authenticatedSessionExpiresAt = new Date(row.session_expires_at).toISOString();
  }
  return {
    id: String(row.id),
    username: String(row.username),
    email: String(row.email),
    createdAt: new Date(row.created_at).toISOString(),
    isSeller: Boolean(row.is_seller),
    isAdmin: Boolean(row.is_admin),
  };
}

export const requireAuth: RequestHandler = async (req, res, next) => {
  try {
    const requestedType = req.query.accountType;
    const accountType: AuthAccountType = requestedType === "seller" || requestedType === "admin"
      ? requestedType
      : "member";
    const user = await loadAuthenticatedUser(req, res, accountType);
    if (!user) {
      res.status(401).json({ message: "Authentication required." });
      return;
    }
    const matchesPortal = accountType === "admin"
      ? user.isAdmin && !user.isSeller
      : accountType === "seller"
        ? user.isSeller && !user.isAdmin
        : !user.isSeller && !user.isAdmin;
    if (!matchesPortal) {
      clearSessionCookie(res, accountType);
      res.status(401).json({ message: "Sign in with an account for this portal." });
      return;
    }
    req.authenticatedUser = user;
    next();
  } catch (error) {
    req.log.error({ err: error }, "session lookup failed");
    res.status(503).json({ message: "Authentication is temporarily unavailable." });
  }
};

export const requireSelfUser: RequestHandler = (req, res, next) => {
  if (!req.authenticatedUser) {
    res.status(401).json({ message: "Authentication required." });
    return;
  }
  if (req.params.userId !== req.authenticatedUser.id) {
    res.status(403).json({ message: "You can only access your own account." });
    return;
  }
  next();
};

export const requireSellerAuth: RequestHandler = async (req, res, next) => {
  try {
    const user = await loadAuthenticatedUser(req, res, "seller");
    if (!user) {
      res.status(401).json({ message: "Sign in to access the seller panel." });
      return;
    }
    if (!user.isSeller || user.isAdmin) {
      res.status(403).json({ message: "Sign in with a seller account to access the seller panel." });
      return;
    }
    req.authenticatedUser = user;
    next();
  } catch (error) {
    req.log.error({ err: error }, "seller session lookup failed");
    res.status(503).json({ message: "Seller authentication is temporarily unavailable." });
  }
};

export const requireMemberAuth: RequestHandler = async (req, res, next) => {
  try {
    const user = await loadAuthenticatedUser(req, res, "member");
    if (!user) {
      res.status(401).json({ message: "Authentication required." });
      return;
    }
    if (user.isSeller || user.isAdmin) {
      res.status(403).json({ message: "Sign in with a customer account to use the marketplace." });
      return;
    }
    req.authenticatedUser = user;
    next();
  } catch (error) {
    req.log.error({ err: error }, "customer session lookup failed");
    res.status(503).json({ message: "Customer authentication is temporarily unavailable." });
  }
};

export const requireAdminAuth: RequestHandler = async (req, res, next) => {
  try {
    const user = await loadAuthenticatedUser(req, res, "admin");
    if (!user) {
      res.status(401).json({ message: "Authentication required." });
      return;
    }
    if (!user.isAdmin || user.isSeller) {
      res.status(403).json({ message: "Sign in with an admin account to access administration." });
      return;
    }
    req.authenticatedUser = user;
    next();
  } catch (error) {
    req.log.error({ err: error }, "admin session lookup failed");
    res.status(503).json({ message: "Admin authentication is temporarily unavailable." });
  }
};

export function getAuthenticatedUser(req: Request): AuthenticatedUser {
  if (!req.authenticatedUser) {
    throw new Error("Authentication required.");
  }
  return req.authenticatedUser;
}

export const requireSameOrigin: RequestHandler = (req, res, next) => {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    next();
    return;
  }
  const origin = req.get("origin");
  if (!origin) {
    if (req.get("sec-fetch-site") === "cross-site") {
      res.status(403).json({ message: "Cross-origin requests are not allowed." });
      return;
    }
    next();
    return;
  }

  try {
    const originHost = new URL(origin).host.toLowerCase();
    const forwardedHost = req.get("x-forwarded-host")?.split(",")[0]?.trim();
    const requestHost = (forwardedHost || req.get("host") || "").toLowerCase();
    if (!requestHost || originHost !== requestHost) {
      res.status(403).json({ message: "Cross-origin requests are not allowed." });
      return;
    }
    next();
  } catch {
    res.status(403).json({ message: "Cross-origin requests are not allowed." });
  }
};