import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import {
  bigint,
  check,
  index,
  numeric,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { usersTable } from "./users";

export const tronDepositsTable = pgTable(
  "tron_deposits",
  {
    transactionId: text("transaction_id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    asset: text("asset").notNull(),
    network: text("network").notNull(),
    senderAddress: text("sender_address").notNull(),
    receiveAddress: text("receive_address").notNull(),
    depositAmount: numeric("deposit_amount", {
      precision: 38,
      scale: 6,
    }).notNull(),
    usdExchangeRate: numeric("usd_exchange_rate", {
      precision: 38,
      scale: 18,
    }).notNull(),
    creditedUsd: numeric("credited_usd", { precision: 14, scale: 2 }).notNull(),
    blockNumber: bigint("block_number", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "tron_deposits_asset_network_check",
      sql`(${table.asset} = 'TRX' AND ${table.network} = 'TRON') OR (${table.asset} = 'USDT' AND ${table.network} = 'TRC20')`,
    ),
    index("tron_deposits_user_created_idx").on(table.userId, table.createdAt),
  ],
);

export const insertTronDepositSchema = createInsertSchema(tronDepositsTable).omit({
  createdAt: true,
});
export type InsertTronDeposit = typeof tronDepositsTable.$inferInsert;
export type TronDeposit = typeof tronDepositsTable.$inferSelect;