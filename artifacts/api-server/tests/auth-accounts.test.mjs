import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash, scryptSync } from "node:crypto";
import { after, before, test } from "node:test";
import { pool } from "@workspace/db";
import app from "../src/app.ts";

let server;
let apiUrl;

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  apiUrl = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  if (server?.listening) {
    server.close();
    await once(server, "close");
  }
  await pool.end();
});

function createRegistrationDbMock(t, { existingAdmin = false, existingUser = null } = {}) {
  const calls = [];
  const createdAt = new Date("2026-01-01T00:00:00.000Z");
  const client = {
    async query(sql, values = []) {
      const statement = String(sql).trim();
      calls.push({ statement, values });
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(statement)) {
        return { rows: [], rowCount: null };
      }
      if (statement.startsWith("SELECT pg_advisory_xact_lock")) {
        return { rows: [], rowCount: 1 };
      }
      if (statement === "SELECT id FROM users WHERE is_admin = TRUE LIMIT 1") {
        return {
          rows: existingAdmin ? [{ id: "existing-admin" }] : [],
          rowCount: existingAdmin ? 1 : 0,
        };
      }
      if (statement.includes("FROM users WHERE lower(email) = $1 FOR UPDATE")) {
        return {
          rows: existingUser ? [existingUser] : [],
          rowCount: existingUser ? 1 : 0,
        };
      }
      if (statement.startsWith("INSERT INTO users")) {
        return {
          rows: [{
            id: values[0],
            username: values[1],
            email: values[2],
            created_at: createdAt,
            is_seller: values[5],
            is_admin: values[6],
          }],
          rowCount: 1,
        };
      }
      if (statement.startsWith("INSERT INTO seller_profiles")) {
        return { rows: [], rowCount: 1 };
      }
      if (statement.startsWith("INSERT INTO wallets")) {
        return { rows: [], rowCount: 1 };
      }
      if (statement.startsWith("SELECT token_hash FROM auth_sessions")) {
        return { rows: [], rowCount: 0 };
      }
      if (statement.startsWith("INSERT INTO auth_sessions")) {
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected auth test SQL: ${statement}`);
    },
    release() {
      calls.push({ statement: "RELEASE", values: [] });
    },
  };
  t.mock.method(pool, "connect", async () => client);
  return calls;
}

async function register(body) {
  return fetch(`${apiUrl}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("the first admin can register with an email not on an allowlist", async (t) => {
  const priorAllowlist = process.env.ADMIN_ALLOWED_EMAILS;
  delete process.env.ADMIN_ALLOWED_EMAILS;
  t.after(() => {
    if (priorAllowlist === undefined) delete process.env.ADMIN_ALLOWED_EMAILS;
    else process.env.ADMIN_ALLOWED_EMAILS = priorAllowlist;
  });
  const calls = createRegistrationDbMock(t);

  const response = await register({
    username: "First Admin",
    email: "first-admin@unlisted.example",
    password: "ValidPassword123!",
    accountType: "admin",
  });

  assert.equal(response.status, 201);
  assert.equal((await response.json()).user.isAdmin, true);
  assert.ok(calls.some(({ statement }) => statement.startsWith("SELECT pg_advisory_xact_lock")));
  assert.ok(calls.some(({ statement }) => statement === "COMMIT"));
});

test("admin registration stops when an admin already exists", async (t) => {
  const calls = createRegistrationDbMock(t, { existingAdmin: true });

  const response = await register({
    username: "Second Admin",
    email: "second-admin@example.test",
    password: "ValidPassword123!",
    accountType: "admin",
  });
  const body = await response.json();

  assert.equal(response.status, 409);
  assert.match(body.message, /admin account is already registered/i);
  assert.ok(calls.some(({ statement }) => statement === "ROLLBACK"));
  assert.equal(calls.some(({ statement }) => statement.startsWith("INSERT INTO users")), false);
});

test("a seller email cannot also register a customer account", async (t) => {
  createRegistrationDbMock(t, {
    existingUser: {
      id: "seller-1",
      username: "Shop",
      email: "seller@example.test",
      created_at: new Date("2026-01-01T00:00:00.000Z"),
      is_seller: true,
      is_admin: false,
      password_salt: "",
      password_hash: "",
    },
  });

  const response = await register({
    username: "Customer",
    email: "SELLER@example.test",
    password: "ValidPassword123!",
    accountType: "member",
  });
  const body = await response.json();

  assert.equal(response.status, 409);
  assert.match(body.message, /seller account/i);
  assert.match(body.message, /customer account/i);
  assert.match(body.message, /another email/i);
});

test("seller registration attaches the email to its seller ID", async (t) => {
  const calls = createRegistrationDbMock(t);

  const response = await register({
    username: "Seller Shop",
    email: "shop@example.test",
    password: "ValidPassword123!",
    accountType: "seller",
  });
  const body = await response.json();
  const profileInsert = calls.find(({ statement }) => statement.startsWith("INSERT INTO seller_profiles"));

  assert.equal(response.status, 201);
  assert.equal(body.user.isSeller, true);
  assert.deepEqual(profileInsert.values, [body.user.id, "Seller Shop", "shop@example.test"]);
});

test("admin sign-in works without an email allowlist", async (t) => {
  const email = "registered-admin@unlisted.example";
  const password = "ValidPassword123!";
  const salt = Buffer.alloc(16, 7);
  const priorAllowlist = process.env.ADMIN_ALLOWED_EMAILS;
  delete process.env.ADMIN_ALLOWED_EMAILS;
  t.after(() => {
    if (priorAllowlist === undefined) delete process.env.ADMIN_ALLOWED_EMAILS;
    else process.env.ADMIN_ALLOWED_EMAILS = priorAllowlist;
  });

  t.mock.method(pool, "query", async (sql) => {
    const statement = String(sql).trim();
    if (statement.includes("FROM users u WHERE lower(u.email) = $1")) {
      return {
        rows: [{
          id: "admin-user",
          username: "Admin",
          email,
          created_at: new Date("2026-01-01T00:00:00.000Z"),
          is_seller: false,
          is_admin: true,
          password_salt: salt.toString("base64"),
          password_hash: scryptSync(password, salt, 64, {
            N: 16_384,
            r: 8,
            p: 1,
            maxmem: 64 * 1024 * 1024,
          }).toString("base64"),
        }],
        rowCount: 1,
      };
    }
      if (statement.startsWith("SELECT token_hash FROM auth_sessions")) {
        return { rows: [], rowCount: 0 };
      }
    if (statement.startsWith("INSERT INTO auth_sessions")) {
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`Unexpected admin login SQL: ${statement}`);
  });

  const response = await fetch(`${apiUrl}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, accountType: "admin" }),
  });

  assert.equal(response.status, 200);
  assert.equal((await response.json()).user.isAdmin, true);
});

test("admin and seller sessions stay isolated across portal refreshes", async (t) => {
  const password = "ValidPassword123!";
  const salt = Buffer.alloc(16, 7);
  const passwordHash = scryptSync(password, salt, 64, {
    N: 16_384,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  }).toString("base64");
  const users = [
    {
      id: "admin-user",
      username: "Admin",
      email: "admin@portal.example",
      created_at: new Date("2026-01-01T00:00:00.000Z"),
      is_seller: false,
      is_admin: true,
      password_salt: salt.toString("base64"),
      password_hash: passwordHash,
    },
    {
      id: "seller-user",
      username: "Seller",
      email: "seller@portal.example",
      created_at: new Date("2026-01-01T00:00:00.000Z"),
      // Legacy seller records can have a seller profile while the role flag is false.
      is_seller: false,
      is_admin: false,
      password_salt: salt.toString("base64"),
      password_hash: passwordHash,
    },
    {
      id: "member-user",
      username: "Member",
      email: "member@portal.example",
      created_at: new Date("2026-01-01T00:00:00.000Z"),
      is_seller: false,
      is_admin: false,
      password_salt: salt.toString("base64"),
      password_hash: passwordHash,
    },
  ];
  const usersByEmail = new Map(users.map((user) => [user.email, user]));
  const usersById = new Map(users.map((user) => [user.id, user]));
  const sessions = new Map();
  const sessionExpiries = new Map();
  const sessionAgeQueries = [];
  const sellerRoleLookupQueries = [];

  t.mock.method(pool, "query", async (sql, values = []) => {
    const statement = String(sql).trim();
    if (statement.includes("FROM users u WHERE lower(u.email) = $1")) {
      sellerRoleLookupQueries.push(statement);
      const user = usersByEmail.get(values[0]);
      const roleAdjustedUser = user?.id === "seller-user"
        ? { ...user, is_seller: true }
        : user;
      return { rows: roleAdjustedUser ? [roleAdjustedUser] : [], rowCount: roleAdjustedUser ? 1 : 0 };
    }
    if (statement.startsWith("INSERT INTO seller_profiles")) {
      return { rows: [], rowCount: 1 };
    }
    if (statement.startsWith("SELECT token_hash FROM auth_sessions")) {
      return { rows: [], rowCount: 0 };
    }
    if (statement.startsWith("INSERT INTO auth_sessions")) {
      sessions.set(values[0], values[1]);
      sessionExpiries.set(values[0], values[2]);
      return { rows: [], rowCount: 1 };
    }
    if (statement.startsWith("DELETE FROM auth_sessions")) {
      sessions.delete(values[0]);
      sessionExpiries.delete(values[0]);
      return { rows: [], rowCount: 1 };
    }
    if (statement.includes("FROM auth_sessions s")) {
      sessionAgeQueries.push({ statement, values });
      const user = usersById.get(sessions.get(values[0]));
      const roleAdjustedUser = user?.id === "seller-user"
        ? { ...user, is_seller: true }
        : user;
      const sessionExpiry = sessionExpiries.get(values[0])
        ?? new Date(Date.now() + 72 * 60 * 60 * 1000);
      return {
        rows: roleAdjustedUser ? [{ ...roleAdjustedUser, session_expires_at: sessionExpiry }] : [],
        rowCount: roleAdjustedUser ? 1 : 0,
      };
    }
    throw new Error(`Unexpected portal session SQL: ${statement}`);
  });

  async function signIn(email, accountType) {
    return fetch(`${apiUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, accountType }),
    });
  }
  function cookieFor(response, name) {
    const setCookies = response.headers.getSetCookie?.() ?? [response.headers.get("set-cookie") ?? ""];
    return setCookies.find((cookie) => cookie.startsWith(`${name}=`))?.split(";")[0];
  }

  const adminLogin = await signIn("admin@portal.example", "admin");
  const sellerLogin = await signIn("seller@portal.example", "seller");
  const adminCookie = cookieFor(adminLogin, "card_market_admin_session");
  const sellerCookie = cookieFor(sellerLogin, "card_market_seller_session");

  assert.equal(adminLogin.status, 200);
  assert.equal(sellerLogin.status, 200);
  assert.ok(adminCookie);
  assert.ok(sellerCookie);
  assert.ok(sellerRoleLookupQueries.some((statement) => /EXISTS \(SELECT 1 FROM seller_profiles/.test(statement)));
  assert.match(adminLogin.headers.get("set-cookie") ?? "", /Max-Age=259200/);
  const adminLoginPayload = await adminLogin.json();
  const loginExpiry = Date.parse(adminLoginPayload.sessionExpiresAt);
  assert.ok(loginExpiry > Date.now() + 71 * 60 * 60 * 1000);
  assert.ok(loginExpiry <= Date.now() + 72 * 60 * 60 * 1000);
  assert.equal(cookieFor(adminLogin, "card_market_seller_session"), undefined);
  assert.equal(cookieFor(sellerLogin, "card_market_admin_session"), undefined);

  const sellerRefreshWithAdminCookie = await fetch(`${apiUrl}/auth/me?accountType=seller`, {
    headers: { Cookie: adminCookie },
  });
  const sellerRefresh = await fetch(`${apiUrl}/auth/me?accountType=seller`, {
    headers: { Cookie: sellerCookie },
  });
  const adminRefresh = await fetch(`${apiUrl}/auth/me?accountType=admin`, {
    headers: { Cookie: adminCookie },
  });
  const legacySessionToken = "A".repeat(43);
  sessions.set(
    createHash("sha256").update(legacySessionToken).digest("hex"),
    "member-user",
  );
  const memberDepositConfirmation = await fetch(`${apiUrl}/wallet/tron/deposits/confirm`, {
    method: "POST",
    headers: {
      Cookie: `card_market_session=${legacySessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({}),
  });

  assert.equal(sellerRefreshWithAdminCookie.status, 401);
  assert.equal(sellerRefresh.status, 200);
  assert.equal((await sellerRefresh.json()).user.isSeller, true);
  assert.ok(sessionAgeQueries.some(({ statement }) => /EXISTS \(SELECT 1 FROM seller_profiles/.test(statement)));
  assert.equal(adminRefresh.status, 200);
  const adminRefreshPayload = await adminRefresh.json();
  assert.equal(adminRefreshPayload.user.isAdmin, true);
  assert.ok(Date.parse(adminRefreshPayload.sessionExpiresAt) > Date.now());
  assert.ok(sessionAgeQueries.length > 0);
  assert.match(
    sessionAgeQueries[0].statement,
    /s\.created_at \+ \(\$2 \* INTERVAL '1 millisecond'\) > NOW\(\)/,
  );
  assert.equal(sessionAgeQueries[0].values[1], 72 * 60 * 60 * 1000);

  const adminLogout = await fetch(`${apiUrl}/auth/logout`, {
    method: "POST",
    headers: {
      Cookie: adminCookie,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ accountType: "admin" }),
  });
  const adminRefreshAfterLogout = await fetch(`${apiUrl}/auth/me?accountType=admin`, {
    headers: { Cookie: adminCookie },
  });

  assert.equal(adminLogout.status, 200);
  assert.equal(adminRefreshAfterLogout.status, 401);
  assert.equal(memberDepositConfirmation.status, 400);
});