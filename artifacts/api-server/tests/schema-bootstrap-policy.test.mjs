import assert from "node:assert/strict";
import test from "node:test";
import { shouldAutoPushSchema } from "../src/lib/schema-bootstrap-policy.ts";

test("auto-pushes the app schema only for an empty Supabase database", () => {
  assert.equal(shouldAutoPushSchema(["users", "vouchers"], [], true), true);
  assert.equal(shouldAutoPushSchema(["users"], ["unrelated_table"], true), false);
  assert.equal(shouldAutoPushSchema(["users"], [], false), false);
  assert.equal(shouldAutoPushSchema([], [], true), false);
});
