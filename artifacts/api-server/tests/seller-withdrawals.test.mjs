import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, mock, test } from "node:test";
import { pool } from "@workspace/db";
import app from "../src/app.ts";

const sellerId = "seller-withdrawal-minimum-test";
const sessionToken = "w".repeat(64);
const headers = {
  Cookie: `card_market_seller_session=${sessionToken}`,
  "Content-Type": "application/json",
};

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

function mockSellerAuthentication(t) {
  t.mock.method(pool, "query", async (sql) => {
    assert.match(String(sql), /FROM auth_sessions s\s+JOIN users u/);
    return {
      rows: [{
        id: sellerId,
        username: "payout-seller",
        email: "payout-seller@example.test",
        created_at: new Date("2026-01-01T00:00:00.000Z"),
        is_seller: true,
        is_admin: false,
      }],
      rowCount: 1,
    };
  });
}

test("seller withdrawal requests below $50 are rejected before opening a transaction", async (t) => {
  mockSellerAuthentication(t);
  const connect = t.mock.method(pool, "connect", async () => {
    throw new Error("A below-minimum request must not reach the payout transaction.");
  });

  const response = await fetch(`${apiUrl}/seller/withdrawals`, {
    method: "POST",
    headers,
    body: JSON.stringify({ amount: 49.99 }),
  });

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    message: "Minimum payout request is $50.00.",
  });
  assert.equal(connect.mock.callCount(), 0);
});

test("a $50 seller withdrawal request is accepted and reserves exactly $50", async (t) => {
  mockSellerAuthentication(t);
  const calls = [];
  const client = {
    async query(sql, values = []) {
      const statement = String(sql).trim();
      calls.push({ statement, values });

      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(statement)) {
        return { rows: [], rowCount: null };
      }
      if (statement.includes("SELECT payout_network, payout_address")) {
        return {
          rows: [{ payout_network: "USDT-TRC20", payout_address: "T123456789012345678901234567890" }],
          rowCount: 1,
        };
      }
      if (statement.includes("AS available_balance")) {
        return { rows: [{ available_balance: "75.00" }], rowCount: 1 };
      }
      if (statement.startsWith("INSERT INTO seller_withdrawals")) {
        return { rows: [], rowCount: 1 };
      }
      if (statement.startsWith("INSERT INTO seller_ledger")) {
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected payout test SQL: ${statement}`);
    },
    release() {
      calls.push({ statement: "RELEASE", values: [] });
    },
  };
  t.mock.method(pool, "connect", async () => client);

  const response = await fetch(`${apiUrl}/seller/withdrawals`, {
    method: "POST",
    headers,
    body: JSON.stringify({ amount: 50 }),
  });
  const body = await response.json();

  assert.equal(response.status, 201);
  assert.equal(body.availableBalance, 25);
  const withdrawalInsert = calls.find((call) => call.statement.startsWith("INSERT INTO seller_withdrawals"));
  const ledgerInsert = calls.find((call) => call.statement.startsWith("INSERT INTO seller_ledger"));
  assert.equal(withdrawalInsert?.values[2], "50.00");
  assert.equal(ledgerInsert?.values[2], "-50.00");
});
