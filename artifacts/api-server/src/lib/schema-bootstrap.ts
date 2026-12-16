import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { pool } from "@workspace/db";
import { logger } from "./logger";
import { shouldAutoPushSchema } from "./schema-bootstrap-policy";

const APP_TABLES = [
  "auth_sessions",
  "binance_deposit_scan_cursors",
  "card_bin_reference",
  "card_bin_reference_meta",
  "cart_items",
  "corporate_fee_ledger",
  "coupon_listings",
  "crypto_deposits",
  "processed_txids",
  "purchased_vouchers",
  "rejected_vouchers",
  "saved_vouchers",
  "seller_import_jobs",
  "seller_ledger",
  "seller_profiles",
  "seller_withdrawals",
  "support_tickets",
  "tron_deposits",
  "users",
  "vouchers",
  "wallet_ledger",
  "wallets",
] as const;

interface SchemaState {
  publicTables: string[];
  missingTables: string[];
}

async function inspectSchema(): Promise<SchemaState> {
  const result = await pool.query<{ table_name: string }>(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
  );
  const publicTables = result.rows.map((row) => row.table_name);
  const available = new Set(publicTables);
  return {
    publicTables,
    missingTables: APP_TABLES.filter((table) => !available.has(table)),
  };
}

function workspaceRoot(): string {
  let current = process.cwd();
  while (!existsSync(path.join(current, "pnpm-workspace.yaml"))) {
    const parent = path.dirname(current);
    if (parent === current) {
      throw new Error("Could not locate the workspace root for schema setup.");
    }
    current = parent;
  }
  return current;
}

function pushSchema(): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "pnpm",
      ["--filter", "@workspace/db", "run", "push"],
      {
        cwd: workspaceRoot(),
        env: process.env,
        stdio: "ignore",
      },
    );
    child.once("error", () => {
      reject(new Error("Could not start the automatic schema push."));
    });
    child.once("exit", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Automatic schema push failed (exit ${code ?? "unknown"}).`));
      }
    });
  });
}

export async function ensureAppSchema(): Promise<void> {
  let state = await inspectSchema();
  if (state.missingTables.length === 0) return;

  if (!shouldAutoPushSchema(
    state.missingTables,
    state.publicTables,
    Boolean(process.env.SUPABASE_DATABASE_URL),
  )) {
    throw new Error(
      `Database schema is incomplete. Missing app tables: ${state.missingTables.join(", ")}. ` +
        "Automatic schema push only runs for an empty Supabase public schema; no existing tables were changed.",
    );
  }

  logger.warn(
    { missingTables: state.missingTables },
    "Empty Supabase schema detected; creating app tables",
  );
  await pushSchema();
  state = await inspectSchema();
  if (state.missingTables.length > 0) {
    throw new Error(
      `Automatic schema push did not create all app tables: ${state.missingTables.join(", ")}.`,
    );
  }
  logger.info("Supabase app schema is ready");
}
