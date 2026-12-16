import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import {
  type AuthAccountType,
  clearSessionCookie,
  getAuthenticatedUser,
  hashSessionToken,
  readSessionToken,
  requireAuth,
  SESSION_DURATION_MS,
  setSessionCookie,
} from "../middlewares/auth-session";

const router: IRouter = Router();
const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_OPTIONS = { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 128;

type AccountType = "member" | "seller" | "admin";
type UserRow = {
  id: string;
  username: string;
  email: string;
  created_at: string | Date;
  is_seller: boolean;
  is_admin: boolean;
};

function accountTypeMatches(row: Pick<UserRow, "is_seller" | "is_admin">, accountType: AccountType) {
  if (accountType === "admin") return Boolean(row.is_admin) && !Boolean(row.is_seller);
  if (accountType === "seller") return Boolean(row.is_seller) && !Boolean(row.is_admin);
  return !Boolean(row.is_seller) && !Boolean(row.is_admin);
}

function accountTypeLabel(accountType: AccountType) {
  if (accountType === "admin") return "admin";
  if (accountType === "seller") return "seller";
  return "customer";
}

function registrationConflictMessage(
  existing: Pick<UserRow, "is_seller" | "is_admin">,
  requestedType: AccountType,
) {
  const existingType: AccountType = existing.is_admin
    ? "admin"
    : existing.is_seller
      ? "seller"
      : "member";
  const existingLabel = accountTypeLabel(existingType);
  const requestedLabel = accountTypeLabel(requestedType);

  if (existingType === requestedType) {
    return `This email already has a ${existingLabel} account. Sign in to that account, or use another email address.`;
  }
  return `This email is already assigned to a ${existingLabel} account and cannot also be used for a ${requestedLabel} account. Please use another email address.`;
}

function derivePasswordHash(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, SCRYPT_KEY_LENGTH, SCRYPT_OPTIONS, (error, key) => {
      if (error) reject(error);
      else resolve(key as Buffer);
    });
  });
}

async function passwordMatches(password: string, saltBase64: string, hashBase64: string) {
  const salt = Buffer.from(saltBase64, "base64");
  const expected = Buffer.from(hashBase64, "base64");
  if (salt.length < 16 || expected.length !== SCRYPT_KEY_LENGTH) return false;
  const actual = await derivePasswordHash(password, salt);
  return timingSafeEqual(actual, expected);
}

function validEmail(value: string) {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function userPayload(row: UserRow) {
  return {
    id: String(row.id),
    username: String(row.username),
    email: String(row.email),
    createdAt: new Date(row.created_at).toISOString(),
    isSeller: Boolean(row.is_seller),
    isAdmin: Boolean(row.is_admin),
  };
}

const MAX_CONCURRENT_SESSIONS = 10;

async function insertSession(
  client: Pick<PoolClient, "query">,
  userId: string,
  meta?: { userAgent?: string; ipAddress?: string },
) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);
  const now = new Date();

  // Enforce concurrent session limit: drop oldest excess sessions first.
  const active = await client.query(
    `SELECT token_hash FROM auth_sessions
     WHERE user_id = $1 AND expires_at > NOW()
     ORDER BY created_at ASC`,
    [userId],
  );
  if (active.rowCount && active.rowCount >= MAX_CONCURRENT_SESSIONS) {
    const excess = active.rowCount - MAX_CONCURRENT_SESSIONS + 1;
    const toDrop = active.rows.slice(0, excess).map((r: { token_hash: string }) => r.token_hash);
    await client.query(
      `DELETE FROM auth_sessions WHERE token_hash = ANY($1::text[])`,
      [toDrop],
    );
  }

  await client.query(
    `INSERT INTO auth_sessions (token_hash, user_id, expires_at, user_agent, ip_address, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      hashSessionToken(token),
      userId,
      expiresAt,
      meta?.userAgent?.slice(0, 512) || null,
      meta?.ipAddress?.slice(0, 64) || null,
      now,
    ],
  );
  return { token, expiresAt };
}

function validateAuthInput(emailValue: unknown, passwordValue: unknown) {
  const email = typeof emailValue === "string" ? emailValue.trim().toLowerCase() : "";
  const password = typeof passwordValue === "string" ? passwordValue : "";
  if (!validEmail(email) || password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
    return null;
  }
  return { email, password };
}

router.post("/auth/register", async (req, res) => {
  const { username: usernameValue, email: emailValue, password: passwordValue, accountType: accountTypeValue } = req.body ?? {};
  const credentials = validateAuthInput(emailValue, passwordValue);
  const username = typeof usernameValue === "string" ? usernameValue.trim() : "";
  const accountType: AccountType = accountTypeValue === undefined ? "member" : accountTypeValue;

  if (
    !credentials
    || !["member", "seller", "admin"].includes(accountType)
    || username.length < 2
    || username.length > 80
    || Buffer.byteLength(credentials.password, "utf8") > PASSWORD_MAX_LENGTH
  ) {
    res.status(400).json({ message: "Enter a valid username, email, and password of 8–128 characters." });
    return;
  }

  const salt = randomBytes(16);
  let passwordHash: Buffer;
  try {
    passwordHash = await derivePasswordHash(credentials.password, salt);
  } catch (error) {
    req.log.error({ err: error }, "password hashing failed");
    res.status(503).json({ message: "Registration is temporarily unavailable." });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (accountType === "admin") {
      // Serialize first-admin registrations so two simultaneous requests cannot both
      // observe an empty admin table and create separate administrator accounts.
      await client.query("SELECT pg_advisory_xact_lock(1, 467291)");
      const existingAdmin = await client.query(
        "SELECT id FROM users WHERE is_admin = TRUE LIMIT 1",
      );
      if (existingAdmin.rowCount) {
        await client.query("ROLLBACK");
        res.status(409).json({
          message: "An admin account is already registered. Sign in to the existing admin account; a second admin account cannot be created.",
        });
        return;
      }
    }

    const existing = await client.query(
      `SELECT id, username, email, created_at, is_seller, is_admin, password_salt, password_hash
       FROM users WHERE lower(email) = $1 FOR UPDATE`,
      [credentials.email],
    );

    if (existing.rowCount) {
      await client.query("ROLLBACK");
      res.status(409).json({
        message: registrationConflictMessage(existing.rows[0] as UserRow, accountType),
      });
      return;
    }

    const id = randomUUID();
    const inserted = await client.query(
      `INSERT INTO users (id, username, email, password_salt, password_hash, is_seller, is_admin)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, username, email, created_at, is_seller, is_admin`,
      [
        id,
        username,
        credentials.email,
        salt.toString("base64"),
        passwordHash.toString("base64"),
        accountType === "seller",
        accountType === "admin",
      ],
    );
    if (accountType !== "admin") {
      await client.query(
        `INSERT INTO wallets (user_id, balance)
         VALUES ($1, 0.00)
         ON CONFLICT (user_id) DO NOTHING`,
        [id],
      );
    }
    if (accountType === "seller") {
      await client.query(
        `INSERT INTO seller_profiles (seller_id, display_name, email)
         VALUES ($1, $2, $3)
         ON CONFLICT (seller_id) DO NOTHING`,
        [id, username, credentials.email],
      );
    }
    const session = await insertSession(client, id);
    await client.query("COMMIT");
    setSessionCookie(res, session.token, accountType);
    res.status(201).json({
      user: userPayload(inserted.rows[0] as UserRow),
      sessionExpiresAt: session.expiresAt.toISOString(),
    });
  } catch (error) {
    await client.query("ROLLBACK");
    if ((error as { code?: string })?.code === "23505") {
      res.status(409).json({
        message: `This email is already registered to an account. Use another email address for your ${accountTypeLabel(accountType)} account, or sign in to the existing account.`,
      });
      return;
    }
    req.log.error({ err: error }, "local account registration failed");
    res.status(500).json({ message: "Registration could not be completed." });
  } finally {
    client.release();
  }
});

router.post("/auth/login", async (req, res) => {
  const credentials = validateAuthInput(req.body?.email, req.body?.password);
  const accountType = req.body?.accountType === undefined ? "member" : req.body.accountType;
  if (!credentials || !["member", "seller", "admin"].includes(accountType)) {
    res.status(400).json({ message: "Enter a valid email and password." });
    return;
  }
  try {
    const result = await pool.query(
      `SELECT u.id, u.username, u.email, u.created_at,
              (u.is_seller OR (
                u.is_admin = FALSE
                AND EXISTS (SELECT 1 FROM seller_profiles sp WHERE sp.seller_id = u.id)
              )) AS is_seller,
              u.is_admin, u.password_salt, u.password_hash
       FROM users u WHERE lower(u.email) = $1`,
      [credentials.email],
    );
    if (!result.rowCount) {
      await derivePasswordHash(credentials.password, Buffer.alloc(16));
      res.status(401).json({ message: "Invalid email or password." });
      return;
    }

    const row = result.rows[0] as UserRow & {
      password_salt: string;
      password_hash: string;
    };
    if (!(await passwordMatches(credentials.password, row.password_salt, row.password_hash))) {
      res.status(401).json({ message: "Invalid email or password." });
      return;
    }
    if (!accountTypeMatches(row, accountType as AccountType)) {
      res.status(403).json({ message: "This account belongs to a different portal. Use the matching account sign-in." });
      return;
    }

    if (accountType === "seller") {
      await pool.query(
        `INSERT INTO seller_profiles (seller_id, display_name, email)
         VALUES ($1, $2, $3)
         ON CONFLICT (seller_id) DO UPDATE SET
           email = CASE WHEN btrim(seller_profiles.email) = '' THEN EXCLUDED.email ELSE seller_profiles.email END,
           updated_at = NOW()`,
        [row.id, row.username, row.email],
      );
    }
    const session = await insertSession(pool, String(row.id));
    setSessionCookie(res, session.token, accountType as AuthAccountType);
    res.json({
      user: userPayload(row),
      sessionExpiresAt: session.expiresAt.toISOString(),
    });
  } catch (error) {
    req.log.error({ err: error }, "local account sign-in failed");
    res.status(503).json({ message: "Sign-in is temporarily unavailable." });
  }
});

router.get("/auth/me", requireAuth, (req, res) => {
  res.json({
    user: getAuthenticatedUser(req),
    sessionExpiresAt: req.authenticatedSessionExpiresAt,
  });
});

router.post("/auth/logout", async (req, res) => {
  const requestedType = req.body?.accountType;
  const accountType: AuthAccountType = requestedType === "seller" || requestedType === "admin"
    ? requestedType
    : "member";
  try {
    const token = readSessionToken(req, accountType);
    if (token) {
      await pool.query("DELETE FROM auth_sessions WHERE token_hash = $1", [hashSessionToken(token)]);
    }
    clearSessionCookie(res, accountType);
    res.json({ ok: true });
  } catch (error) {
    req.log.error({ err: error }, "local session logout failed");
    res.status(503).json({ message: "Sign-out is temporarily unavailable." });
  }
});


router.get("/auth/sessions", requireAuth, async (req, res): Promise<void> => {
  try {
    const user = getAuthenticatedUser(req);
    const currentToken = readSessionToken(req, user.isAdmin ? "admin" : user.isSeller ? "seller" : "member");
    const currentHash = currentToken ? hashSessionToken(currentToken) : null;
    const result = await pool.query(
      `SELECT token_hash, created_at, expires_at, user_agent, ip_address, last_seen_at
       FROM auth_sessions
       WHERE user_id = $1 AND expires_at > NOW()
       ORDER BY created_at DESC`,
      [user.id],
    );
    const sessions = result.rows.map((row: Record<string, unknown>) => ({
      id: String(row.token_hash).slice(0, 12),
      tokenHash: row.token_hash,
      createdAt: new Date(row.created_at as string | Date).toISOString(),
      expiresAt: new Date(row.expires_at as string | Date).toISOString(),
      userAgent: row.user_agent ?? null,
      ipAddress: row.ip_address ?? null,
      lastSeenAt: row.last_seen_at
        ? new Date(row.last_seen_at as string | Date).toISOString()
        : null,
      isCurrent: currentHash === row.token_hash,
    }));
    res.json({ sessions, limit: MAX_CONCURRENT_SESSIONS });
  } catch (error) {
    req.log.error({ err: error }, "session list failed");
    res.status(500).json({ message: "Sessions could not be loaded." });
  }
});

router.delete("/auth/sessions/:tokenHash", requireAuth, async (req, res): Promise<void> => {
  try {
    const user = getAuthenticatedUser(req);
    const targetHash = String(req.params.tokenHash || "").trim();
    if (!targetHash) {
      res.status(400).json({ message: "Session identifier required." });
      return;
    }
    const result = await pool.query(
      `DELETE FROM auth_sessions
       WHERE user_id = $1 AND token_hash = $2
       RETURNING token_hash`,
      [user.id, targetHash],
    );
    if (!result.rowCount) {
      res.status(404).json({ message: "Session not found." });
      return;
    }
    // If the revoked session is the current one, clear cookie.
    const accountType: AuthAccountType = user.isAdmin ? "admin" : user.isSeller ? "seller" : "member";
    const currentToken = readSessionToken(req, accountType);
    if (currentToken && hashSessionToken(currentToken) === targetHash) {
      clearSessionCookie(res, accountType);
    }
    res.json({ ok: true, message: "Session revoked." });
  } catch (error) {
    req.log.error({ err: error }, "session revoke failed");
    res.status(500).json({ message: "Session could not be revoked." });
  }
});

export default router;
