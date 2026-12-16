import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, mock, test } from "node:test";
import { pool } from "@workspace/db";
import app from "../src/app.ts";

const sellerId = "seller-regression-test";
const sessionToken = "s".repeat(64);
const adminSessionToken = "a".repeat(64);
const headers = {
  Cookie: `card_market_seller_session=${sessionToken}`,
  "Content-Type": "application/json",
};
const adminHeaders = {
  Cookie: `card_market_admin_session=${adminSessionToken}`,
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

function listingRow(overrides = {}) {
  return {
    internal_id: "internal-active-1",
    id: "public-active-1",
    title: "Original voucher",
    token: "4111111111111111",
    price: "25.00",
    status: "AVAILABLE",
    city: "Portland",
    country_prefix: "US",
    state_region: "OR",
    postal_code: "97201",
    brand: "Visa",
    voucher_type: "Gift card",
    voucher_level: "Standard",
    issuing_institution: "North Bank",
    base_batch_number: "batch-1",
    refund_allowed: true,
    voucher_date: null,
    seller_metadata: JSON.stringify({ pin: "1234", holderName: "Test Holder" }),
    ...overrides,
  };
}

function setupDatabaseMocks(t, {
  selectedListings = [],
  updatedListing,
  updatedCount = 0,
  duplicateRows = [],
  failOnSql,
} = {}) {
  const calls = [];
  const client = {
    async query(sql, values = []) {
      const statement = String(sql).trim();
      calls.push({ statement, values });

      if (statement === "BEGIN" || statement === "COMMIT" || statement === "ROLLBACK") {
        return { rows: [], rowCount: null };
      }
      if (failOnSql && statement.includes(failOnSql)) {
        throw new Error("simulated database failure");
      }
      if (statement.includes("SELECT id, public_id, status, seller_metadata")) {
        return { rows: selectedListings, rowCount: selectedListings.length };
      }
      if (statement.startsWith("SELECT DISTINCT incoming.primary_id") || statement.startsWith("SELECT 1\n     FROM vouchers v")) {
        return { rows: duplicateRows, rowCount: duplicateRows.length };
      }
      if (statement.startsWith("SELECT id, status")) {
        return { rows: selectedListings, rowCount: selectedListings.length };
      }
      if (statement.startsWith("INSERT INTO rejected_vouchers")) {
        return { rows: [], rowCount: JSON.parse(values[0]).length };
      }
      if (statement.startsWith("INSERT INTO vouchers")) {
        return { rows: [], rowCount: JSON.parse(values[0]).length };
      }
      if (statement.startsWith("UPDATE vouchers")) {
        return { rows: [updatedListing], rowCount: 1 };
      }
      if (statement.startsWith("DELETE FROM vouchers")) {
        return { rows: selectedListings.map((row) => ({ id: row.id })), rowCount: selectedListings.length };
      }
      if (statement.startsWith("DELETE FROM cart_items") || statement.startsWith("DELETE FROM saved_vouchers")) {
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected SQL in seller listing test: ${statement}`);
    },
    release() {
      calls.push({ statement: "RELEASE", values: [] });
    },
  };

  t.mock.method(pool, "query", async (sql, values = []) => {
    const statement = String(sql).trim();
    if (statement.startsWith("DELETE FROM rejected_vouchers")) {
      calls.push({ statement, values });
      return { rows: [{ id: "rejected-1" }, { id: "rejected-2" }, { id: "rejected-3" }], rowCount: 3 };
    }
    if (statement.startsWith("SELECT posting_restricted FROM seller_profiles")) {
      return { rows: [{ posting_restricted: false }], rowCount: 1 };
    }
    if (statement.startsWith("UPDATE vouchers")) {
      calls.push({ statement, values });
      return {
        rows: Array.from({ length: updatedCount }, (_, index) => ({ id: `updated-${index + 1}` })),
        rowCount: updatedCount,
      };
    }
    assert.match(statement, /FROM auth_sessions s\s+JOIN users u/);
    return {
      rows: [{
        id: sellerId,
        username: "test-seller",
        email: "seller-regression@example.test",
        created_at: new Date("2026-01-01T00:00:00.000Z"),
        is_seller: true,
      }],
      rowCount: 1,
    };
  });
  t.mock.method(pool, "connect", async () => client);
  return calls;
}

function setupAdminDatabaseMocks(t, { customerRows = [], total = customerRows.length, isAdmin = true } = {}) {
  const calls = [];
  t.mock.method(pool, "query", async (sql, values = []) => {
    const statement = String(sql).trim();
    calls.push({ statement, values });
    if (statement.includes("FROM auth_sessions s")) {
      return {
        rows: [{
          id: "admin-regression-test",
          username: "test-admin",
          email: "admin-regression@example.test",
          created_at: new Date("2026-01-01T00:00:00.000Z"),
          is_seller: false,
          is_admin: isAdmin,
        }],
        rowCount: 1,
      };
    }
    if (statement.includes("JOIN purchased_vouchers p")) {
      return { rows: customerRows, rowCount: customerRows.length };
    }
    if (statement.includes("SELECT COUNT(*)::int AS total")) {
      return { rows: [{ total }], rowCount: 1 };
    }
    throw new Error(`Unexpected admin directory test SQL: ${statement}`);
  });
  return calls;
}

function findCall(calls, startsWith) {
  return calls.find((call) => call.statement.startsWith(startsWith));
}

test("seller can edit an available listing and receives the updated marketplace fields", async (t) => {
  const updatedListing = listingRow({
    title: "Updated voucher",
    token: "5555444433332222",
    price: "48.75",
    city: "Seattle",
    country_prefix: "CA",
    refund_allowed: false,
    seller_metadata: JSON.stringify({ pin: "9876", holderName: "Test Holder" }),
  });
  const calls = setupDatabaseMocks(t, {
    selectedListings: [{
      id: "internal-active-1",
      public_id: "public-active-1",
      status: "AVAILABLE",
      seller_metadata: JSON.stringify({ pin: "1234" }),
    }],
    updatedListing,
  });

  const response = await fetch(`${apiUrl}/seller/listings/public-active-1`, {
    method: "PUT",
    headers,
    body: JSON.stringify({
      title: "Updated voucher",
      token: "5555444433332222",
      price: 48.75,
      countryPrefix: "CA",
      city: "Seattle",
      stateRegion: "WA",
      postalCode: "98101",
      brand: "Mastercard",
      voucherType: "Gift card",
      voucherLevel: "Premium",
      issuingInstitution: "West Bank",
      baseBatchNumber: "batch-2",
      refundAllowed: false,
      voucherDate: "",
      pin: "9876",
      holderName: "Test Holder",
      address: "",
      email: "",
      phone: "",
      ip: "",
      userAgent: "",
      rawLine: "",
    }),
  });

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.listing.title, "Updated voucher");
  assert.equal(body.listing.token, "5555444433332222");
  assert.equal(body.listing.price, 48.75);
  assert.equal(body.listing.city, "Seattle");
  assert.equal(body.listing.country, "CA");
  assert.equal(body.listing.refundAllowed, false);
  assert.equal(body.listing.pin, "9876");

  const update = findCall(calls, "UPDATE vouchers");
  assert.ok(update);
  assert.equal(update.values[0], "Updated voucher");
  assert.equal(update.values[1], "5555444433332222");
  assert.equal(update.values[2], 48.75);
  assert.equal(update.values[12], false);
  assert.equal(update.values[15], "internal-active-1");
  assert.equal(update.values[16], sellerId);
  assert.ok(calls.some((call) => call.statement === "COMMIT"));
});

test("sold listings cannot be edited", async (t) => {
  const calls = setupDatabaseMocks(t, {
    selectedListings: [{
      id: "internal-sold-1",
      public_id: "public-sold-1",
      status: "SOLD",
      seller_metadata: null,
    }],
  });

  const response = await fetch(`${apiUrl}/seller/listings/public-sold-1`, {
    method: "PUT",
    headers,
    body: JSON.stringify({
      title: "Attempted edit",
      token: "4111111111111111",
      price: 25,
      refundAllowed: true,
    }),
  });

  assert.equal(response.status, 409);
  assert.match((await response.json()).message, /Sold listings cannot be edited/);
  assert.equal(findCall(calls, "UPDATE vouchers"), undefined);
  assert.ok(calls.some((call) => call.statement === "ROLLBACK"));
  assert.equal(calls.some((call) => call.statement === "COMMIT"), false);
});

test("deleting an available listing removes cart and saved references before the voucher", async (t) => {
  const calls = setupDatabaseMocks(t, {
    selectedListings: [{ id: "internal-active-1", status: "AVAILABLE" }],
  });

  const response = await fetch(`${apiUrl}/seller/listings`, {
    method: "DELETE",
    headers,
    body: JSON.stringify({ ids: ["public-active-1"] }),
  });

  assert.equal(response.status, 200);
  assert.equal((await response.json()).deleted, 1);
  const cartDelete = findCall(calls, "DELETE FROM cart_items");
  const savedDelete = findCall(calls, "DELETE FROM saved_vouchers");
  const voucherDelete = findCall(calls, "DELETE FROM vouchers");
  assert.ok(cartDelete);
  assert.ok(savedDelete);
  assert.ok(voucherDelete);
  assert.deepEqual(cartDelete.values, [["internal-active-1"]]);
  assert.deepEqual(savedDelete.values, [["internal-active-1"]]);
  assert.deepEqual(voucherDelete.values, [sellerId, ["internal-active-1"]]);
  assert.ok(calls.indexOf(cartDelete) < calls.indexOf(savedDelete));
  assert.ok(calls.indexOf(savedDelete) < calls.indexOf(voucherDelete));
  assert.ok(calls.some((call) => call.statement === "COMMIT"));
});

test("a mixed sold and available bulk delete is rejected without partial deletion", async (t) => {
  const calls = setupDatabaseMocks(t, {
    selectedListings: [
      { id: "internal-active-1", status: "AVAILABLE" },
      { id: "internal-sold-1", status: "SOLD" },
    ],
  });

  const response = await fetch(`${apiUrl}/seller/listings`, {
    method: "DELETE",
    headers,
    body: JSON.stringify({ ids: ["public-active-1", "public-sold-1"] }),
  });

  assert.equal(response.status, 409);
  assert.match((await response.json()).message, /Sold listings cannot be deleted/);
  assert.equal(calls.some((call) => call.statement.startsWith("DELETE FROM ")), false);
  assert.ok(calls.some((call) => call.statement === "ROLLBACK"));
  assert.equal(calls.some((call) => call.statement === "COMMIT"), false);
});

test("a reference-cleanup failure rolls back the listing deletion", async (t) => {
  const calls = setupDatabaseMocks(t, {
    selectedListings: [{ id: "internal-active-1", status: "AVAILABLE" }],
    failOnSql: "DELETE FROM saved_vouchers",
  });

  const response = await fetch(`${apiUrl}/seller/listings`, {
    method: "DELETE",
    headers,
    body: JSON.stringify({ ids: ["public-active-1"] }),
  });

  assert.equal(response.status, 500);
  assert.match((await response.json()).message, /could not be deleted/);
  assert.ok(calls.some((call) => call.statement === "ROLLBACK"));
  assert.equal(calls.some((call) => call.statement.startsWith("DELETE FROM vouchers")), false);
  assert.equal(calls.some((call) => call.statement === "COMMIT"), false);
});

test("seller BIN pricing changes only that seller's active listings at an exact price", async (t) => {
  const calls = setupDatabaseMocks(t, { updatedCount: 2 });

  const response = await fetch(`${apiUrl}/seller/listings/pricing-by-bin`, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ bin: "411111", price: 39.95, sellerId: "another-seller" }),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { bin: "411111", price: 39.95, updatedCount: 2 });
  const update = findCall(calls, "UPDATE vouchers");
  assert.ok(update);
  assert.deepEqual(update.values, [39.95, sellerId, "411111"]);
  assert.match(update.statement, /seller_id = \$2/);
  assert.match(update.statement, /status = 'AVAILABLE'/);
  assert.match(update.statement, /REGEXP_REPLACE/);
});

test("seller BIN pricing rejects an invalid BIN or price before updating listings", async (t) => {
  const calls = setupDatabaseMocks(t);

  for (const input of [
    { bin: "41111", price: 12 },
    { bin: "411111", price: 0 },
    { bin: "411111", price: 12.345 },
  ]) {
    const response = await fetch(`${apiUrl}/seller/listings/pricing-by-bin`, {
      method: "PATCH",
      headers,
      body: JSON.stringify(input),
    });
    assert.equal(response.status, 400);
  }
  assert.equal(findCall(calls, "UPDATE vouchers"), undefined);
});

test("admin customer directory returns per-customer purchase and wallet statistics", async (t) => {
  const customer = {
    id: "customer-1",
    username: "Jordan",
    email: "jordan@example.test",
    created_at: new Date("2025-07-14T00:00:00.000Z"),
    order_count: 3,
    voucher_count: 5,
    lifetime_spend: "125.50",
    wallet_balance: "8.25",
    last_purchase_at: new Date("2026-02-03T10:00:00.000Z"),
  };
  const calls = setupAdminDatabaseMocks(t, { customerRows: [customer], total: 31 });

  const response = await fetch(`${apiUrl}/admin/customers?search=jor&page=2&pageSize=25`, {
    headers: adminHeaders,
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    customers: [{
      id: "customer-1",
      username: "Jordan",
      email: "jordan@example.test",
      createdAt: "2025-07-14T00:00:00.000Z",
      orderCount: 3,
      voucherCount: 5,
      lifetimeSpend: 125.5,
      walletBalance: 8.25,
      lastPurchaseAt: "2026-02-03T10:00:00.000Z",
    }],
    total: 31,
    page: 2,
    pageSize: 25,
  });
  const directoryQuery = calls.find(({ statement }) => statement.includes("JOIN purchased_vouchers p"));
  assert.ok(directoryQuery);
  assert.deepEqual(directoryQuery.values, ["jor", 25, 25]);
  assert.match(directoryQuery.statement, /u\.is_seller = FALSE/);
  assert.match(directoryQuery.statement, /u\.is_admin = FALSE/);
});

test("customer statistics are not available to a non-admin account", async (t) => {
  const calls = setupAdminDatabaseMocks(t, { isAdmin: false });

  const response = await fetch(`${apiUrl}/admin/customers`, { headers: adminHeaders });

  assert.equal(response.status, 403);
  assert.equal(calls.some(({ statement }) => statement.includes("JOIN purchased_vouchers p")), false);
});

test("same-seller voucher duplicates are rejected and recorded with a clear reason", async (t) => {
  const calls = setupDatabaseMocks(t, {
    duplicateRows: [{
      primary_id: "BRAND1001",
      voucher_date: "01/2026",
      pin: "ABCD",
    }],
  });

  const response = await fetch(`${apiUrl}/vouchers/bulk`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      price: 12.5,
      refundPolicy: "NON-REFUNDABLE",
      rows: [
        { primaryId: "BRAND1001", voucherDate: "01/2026", pin: "ABCD", rawLine: "BRAND1001|01/2026|ABCD" },
        { primaryId: "BRAND1002", voucherDate: "01/2026", pin: "EFGH", rawLine: "BRAND1002|01/2026|EFGH" },
      ],
    }),
  });

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.inserted, 1);
  assert.equal(body.rejected, 1);
  assert.equal(body.duplicates, 1);
  assert.match(body.message, /1 duplicate voucher/);

  const duplicateLookup = calls.find(({ statement }) => statement.startsWith("SELECT DISTINCT incoming.primary_id"));
  assert.ok(duplicateLookup);
  assert.equal(duplicateLookup.values[0], sellerId);
  assert.match(duplicateLookup.statement, /v\.seller_id = \$1/);
  const rejected = calls.find(({ statement }) => statement.startsWith("INSERT INTO rejected_vouchers"));
  assert.ok(rejected);
  assert.equal(JSON.parse(rejected.values[0])[0].reason, "Duplicate voucher.");
  const listing = calls.find(({ statement }) => statement.startsWith("INSERT INTO vouchers"));
  assert.ok(listing);
  const insertedRows = JSON.parse(listing.values[0]);
  assert.equal(insertedRows[0].token, "BRAND1002");
  assert.equal(insertedRows[0].seller_id, sellerId);
});

test("seller bulk intake accepts a 10,000-voucher batch in one insert", async (t) => {
  const calls = setupDatabaseMocks(t);
  const rows = Array.from({ length: 10_000 }, (_, index) => {
    const primaryId = `BRAND${String(index).padStart(6, "0")}`;
    return { primaryId, voucherDate: "03/2026", pin: `PIN${index}`, rawLine: `${primaryId}|03/2026|PIN${index}` };
  });

  const response = await fetch(`${apiUrl}/vouchers/bulk`, {
    method: "POST",
    headers,
    body: JSON.stringify({ price: 12.5, refundPolicy: "NON-REFUNDABLE", rows }),
  });

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.inserted, 10_000);
  const listing = calls.find(({ statement }) => statement.startsWith("INSERT INTO vouchers"));
  assert.ok(listing);
  assert.equal(JSON.parse(listing.values[0]).length, 10_000);
});

test("seller bulk intake rejects batches larger than 10,000 vouchers", async (t) => {
  const calls = setupDatabaseMocks(t);
  const rows = Array.from({ length: 10_001 }, () => ({ primaryId: "BRAND3001", rawLine: "BRAND3001" }));

  const response = await fetch(`${apiUrl}/vouchers/bulk`, {
    method: "POST",
    headers,
    body: JSON.stringify({ price: 12.5, refundPolicy: "NON-REFUNDABLE", rows }),
  });

  assert.equal(response.status, 400);
  assert.match((await response.json()).message, /Maximum 10,000 vouchers/);
  assert.equal(calls.some(({ statement }) => statement.startsWith("INSERT INTO vouchers")), false);
});

test("repeated identities in a single upload only create one listing", async (t) => {
  const calls = setupDatabaseMocks(t);
  const row = { primaryId: "BRAND2001", voucherDate: "02/2026", pin: "PIN2", rawLine: "BRAND2001|02/2026|PIN2" };

  const response = await fetch(`${apiUrl}/vouchers/bulk`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      price: 12.5,
      refundPolicy: "NON-REFUNDABLE",
      rows: [row, row],
    }),
  });

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.inserted, 1);
  assert.equal(body.rejected, 1);
  assert.equal(body.duplicates, 1);
  assert.equal(calls.filter(({ statement }) => statement.startsWith("INSERT INTO vouchers")).length, 1);
  assert.equal(calls.filter(({ statement }) => statement.startsWith("INSERT INTO rejected_vouchers")).length, 1);
});

test("seller can clear every rejected voucher, including rows beyond the visible page", async (t) => {
  const calls = setupDatabaseMocks(t);

  const response = await fetch(`${apiUrl}/seller/rejected-vouchers`, {
    method: "DELETE",
    headers,
    body: JSON.stringify({ all: true }),
  });

  assert.equal(response.status, 200);
  assert.equal((await response.json()).deleted, 3);
  const clear = findCall(calls, "DELETE FROM rejected_vouchers");
  assert.ok(clear);
  assert.deepEqual(clear.values, [sellerId]);
  assert.match(clear.statement, /WHERE seller_id = \$1/);
});