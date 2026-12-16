import assert from "node:assert/strict";
import test from "node:test";
import { scanInventoryText } from "../src/lib/seller-inventory-parser.ts";

test("counts multi-line voucher blocks and keeps all fields with their voucher", () => {
  const text = [
    "voucher number | month | year | PIN",
    "VCHR1234|07|28|PIN-A|Alice",
    "One Main St|Town|CA|90210|US|alice@example.test|555-0100|192.0.2.1|Agent A",
    "",
    "VCHR5678|08|29|PIN-B|Bob|2 Oak St|City|NY|10001|US|bob@example.test|555-0101|192.0.2.2|Agent B",
  ].join("\r\n");

  const firstBatch = scanInventoryText(text, 0, 1);
  assert.equal(firstBatch.rows.length, 1);
  assert.deepEqual(
    {
      id: firstBatch.rows[0].id,
      voucherDate: firstBatch.rows[0].voucherDate,
      pin: firstBatch.rows[0].pin,
      holderName: firstBatch.rows[0].holderName,
      address: firstBatch.rows[0].address,
      city: firstBatch.rows[0].city,
      stateRegion: firstBatch.rows[0].stateRegion,
      postal: firstBatch.rows[0].postal,
      country: firstBatch.rows[0].country,
      email: firstBatch.rows[0].email,
    },
    {
      id: "VCHR1234",
      voucherDate: "07/28",
      pin: "PIN-A",
      holderName: "Alice",
      address: "One Main St",
      city: "Town",
      stateRegion: "CA",
      postal: "90210",
      country: "US",
      email: "alice@example.test",
    },
  );
  assert.equal(firstBatch.rows[0].rawLine.includes("\n"), true);
  assert.equal(text.slice(firstBatch.cursor).startsWith("VCHR5678"), true);

  const secondBatch = scanInventoryText(text, firstBatch.cursor, 1);
  assert.equal(secondBatch.rows.length, 1);
  assert.equal(secondBatch.rows[0].id, "VCHR5678");
  assert.equal(secondBatch.rows[0].holderName, "Bob");
  assert.equal(secondBatch.cursor, text.length);
});

test("continues scanning complete one-line vouchers across batch boundaries", () => {
  const text = [
    "ABC1234|07|28|PIN-A|Alice",
    "DEF5678|08|29|PIN-B|Bob",
    "GHI9012|09|30|PIN-C|Casey",
  ].join("\n");

  const first = scanInventoryText(text, 0, 2);
  assert.deepEqual(first.rows.map((row) => row.id), ["ABC1234", "DEF5678"]);
  assert.equal(text.slice(first.cursor).startsWith("GHI9012"), true);

  const second = scanInventoryText(text, first.cursor, 2);
  assert.deepEqual(second.rows.map((row) => row.id), ["GHI9012"]);
  assert.equal(second.cursor, text.length);
});