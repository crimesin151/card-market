import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { pool } from "@workspace/db";
import app from "../src/app.ts";

const sellerId = "seller-import-regression";
const sessionToken = "i".repeat(64);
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

function makeJob(overrides = {}) {
  return {
    id: "import-job-1",
    total_vouchers: 2,
    received_vouchers: 0,
    processed_vouchers: 0,
    inserted: 0,
    rejected: 0,
    duplicates: 0,
    status: "RECEIVING",
    last_error: null,
    created_at: new Date("2026-10-04T00:00:00.000Z"),
    ...overrides,
  };
}

function setupDatabaseMocks(t) {
  const job = makeJob();
  const insertedRows = [];
  const calls = [];

  t.mock.method(pool, "query", async (sql, values = []) => {
    const statement = String(sql).trim();
    calls.push({ statement, values });
    if (statement.includes("FROM auth_sessions s")) {
      return {
        rows: [{
          id: sellerId,
          username: "test-seller",
          email: "seller-import@example.test",
          created_at: new Date("2026-01-01T00:00:00.000Z"),
          is_seller: true,
          is_admin: false,
          session_expires_at: new Date(Date.now() + 60_000),
        }],
        rowCount: 1,
      };
    }
    if (statement.startsWith("SELECT posting_restricted FROM seller_profiles")) {
      return { rows: [{ posting_restricted: false }], rowCount: 1 };
    }
    if (statement.startsWith("INSERT INTO seller_import_jobs")) {
      return { rows: [job], rowCount: 1 };
    }
    if (statement.startsWith("UPDATE seller_import_jobs")) {
      job.status = "PROCESSING";
      job.received_vouchers = 2;
      return { rows: [job], rowCount: 1 };
    }
    throw new Error(`Unexpected seller import SQL: ${statement}`);
  });

  t.mock.method(pool, "connect", async () => ({
    async query(sql, values = []) {
      const statement = String(sql).trim();
      calls.push({ statement, values });
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(statement)) {
        return { rows: [], rowCount: null };
      }
      if (statement.includes("SELECT total_vouchers, received_vouchers, status")) {
        return { rows: [{
          total_vouchers: job.total_vouchers,
          received_vouchers: job.received_vouchers,
          status: job.status,
        }], rowCount: 1 };
      }
      if (statement.startsWith("INSERT INTO seller_import_rows")) {
        insertedRows.push(JSON.parse(values[2]));
        return { rows: [], rowCount: JSON.parse(values[2]).length };
      }
      if (statement.startsWith("UPDATE seller_import_jobs")) {
        job.received_vouchers = Number(values[0]);
        return { rows: [{ received_vouchers: job.received_vouchers }], rowCount: 1 };
      }
      throw new Error(`Unexpected seller import transaction SQL: ${statement}`);
    },
    release() {},
  }));

  return { job, insertedRows, calls };
}

test("seller import stages bounded batches once and queues a fully saved job", async (t) => {
  const { job, insertedRows, calls } = setupDatabaseMocks(t);
  const created = await fetch(`${apiUrl}/seller/imports`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      totalVouchers: 2,
      price: 12.5,
      refundPolicy: "REFUNDABLE",
    }),
  });

  assert.equal(created.status, 201);
  assert.equal((await created.json()).import.status, "RECEIVING");

  const rows = [
    { primaryId: "123456789012", voucherDate: "2028-07", pin: "1111" },
    { primaryId: "987654321098", voucherDate: "2028-08", pin: "2222" },
  ];
  const batchRequest = () => fetch(`${apiUrl}/seller/imports/${job.id}/batches`, {
    method: "POST",
    headers,
    body: JSON.stringify({ startIndex: 0, rows }),
  });
  const firstBatch = await batchRequest();
  const retriedBatch = await batchRequest();

  assert.equal(firstBatch.status, 200);
  assert.deepEqual(await firstBatch.json(), { receivedVouchers: 2 });
  assert.equal(retriedBatch.status, 200);
  assert.deepEqual(await retriedBatch.json(), { receivedVouchers: 2 });
  assert.equal(insertedRows.length, 1);
  assert.equal(insertedRows[0].length, 2);
  assert.ok(calls.some(({ statement }) => statement === "COMMIT"));

  const completed = await fetch(`${apiUrl}/seller/imports/${job.id}/complete`, {
    method: "POST",
    headers,
  });
  assert.equal(completed.status, 200);
  assert.equal((await completed.json()).import.status, "PROCESSING");
});

test("seller import rejects API batches above 10,000 records", async (t) => {
  const { job, calls } = setupDatabaseMocks(t);
  const response = await fetch(`${apiUrl}/seller/imports/${job.id}/batches`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      startIndex: 0,
      rows: Array.from({ length: 10_001 }, (_, index) => ({ primaryId: String(index) })),
    }),
  });

  assert.equal(response.status, 400);
  assert.match((await response.json()).message, /10,000/);
  assert.equal(calls.some(({ statement }) => statement === "BEGIN"), false);
});