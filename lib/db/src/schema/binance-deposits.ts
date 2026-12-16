import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import {
  bigint,
  check,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const processedTxidsTable = pgTable(
  "processed_txids",
  {
    id: text("id").primaryKey(),
    binanceDepositId: text("binance_deposit_id"),
    txId: text("tx_id").notNull(),
    userId: text("user_id").notNull(),
    subAccountEmail: text("sub_account_email").notNull(),
    asset: text("asset").notNull(),
    network: text("network").notNull(),
    depositAddress: text("deposit_address").notNull(),
    depositAmount: numeric("deposit_amount", { precision: 38, scale: 18 }).notNull(),
    binanceStatus: integer("binance_status").notNull(),
    processingStatus: text("processing_status").notNull(),
    usdExchangeRate: numeric("usd_exchange_rate", { precision: 38, scale: 18 }),
    creditedUsd: numeric("credited_usd", { precision: 14, scale: 2 }),
    clientTransferId: text("client_transfer_id").notNull(),
    binanceTransferId: text("binance_transfer_id"),
    depositInsertedAt: timestamp("deposit_inserted_at", { withTimezone: true }),
    creditedAt: timestamp("credited_at", { withTimezone: true }),
    sweptAt: timestamp("swept_at", { withTimezone: true }),
    sweepAttempts: integer("sweep_attempts").notNull().default(0),
    nextSweepAttemptAt: timestamp("next_sweep_attempt_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "processed_txids_processing_status_check",
      sql`${table.processingStatus} IN ('DEPOSIT_PENDING', 'SWEEP_PENDING', 'COMPLETED', 'REVIEW_REQUIRED', 'IGNORED')`,
    ),
    index("processed_txids_tx_id_idx").on(table.txId),
    index("processed_txids_user_created_idx").on(table.userId, table.createdAt),
    index("processed_txids_pending_sweep_idx").on(
      table.processingStatus,
      table.nextSweepAttemptAt,
    ),
    uniqueIndex("processed_txids_client_transfer_id_unique_idx").on(table.clientTransferId),
  ],
);

export const insertProcessedTxidSchema = createInsertSchema(processedTxidsTable).omit({
  creditedAt: true,
  sweptAt: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertProcessedTxid = typeof processedTxidsTable.$inferInsert;
export type ProcessedTxid = typeof processedTxidsTable.$inferSelect;

export const binanceDepositScanCursorsTable = pgTable("binance_deposit_scan_cursors", {
  subAccountEmail: text("sub_account_email").primaryKey(),
  lastScannedAtMs: bigint("last_scanned_at_ms", { mode: "number" }).notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const insertBinanceDepositScanCursorSchema = createInsertSchema(
  binanceDepositScanCursorsTable,
).omit({
  updatedAt: true,
});
export type InsertBinanceDepositScanCursor =
  typeof binanceDepositScanCursorsTable.$inferInsert;
export type BinanceDepositScanCursor =
  typeof binanceDepositScanCursorsTable.$inferSelect;