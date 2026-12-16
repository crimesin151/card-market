import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import {
  bigint,
  check,
  index,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { usersTable } from "./users";

export const cryptoDepositsTable = pgTable(
  "crypto_deposits",
  {
    transactionId: text("transaction_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    asset: text("asset").notNull(),
    network: text("network").notNull(),
    senderAddress: text("sender_address").notNull(),
    receiveAddress: text("receive_address").notNull(),
    depositAmount: numeric("deposit_amount", {
      precision: 38,
      scale: 18,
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
    primaryKey({
      name: "crypto_deposits_network_transaction_pk",
      columns: [table.network, table.transactionId],
    }),
    check(
      "crypto_deposits_asset_network_check",
      sql`(${table.asset} = 'BTC' AND ${table.network} = 'BITCOIN')
        OR (${table.asset} = 'USDT' AND ${table.network} IN ('BEP20', 'ERC20'))
        OR (${table.asset} = 'ETH' AND ${table.network} = 'ETHEREUM')
        OR (${table.asset} = 'LTC' AND ${table.network} = 'LITECOIN')
        OR (${table.asset} = 'SOL' AND ${table.network} = 'SOLANA')`,
    ),
    index("crypto_deposits_user_created_idx").on(table.userId, table.createdAt),
  ],
);

export const insertCryptoDepositSchema = createInsertSchema(
  cryptoDepositsTable,
).omit({ createdAt: true });
export type InsertCryptoDeposit = typeof cryptoDepositsTable.$inferInsert;
export type CryptoDeposit = typeof cryptoDepositsTable.$inferSelect;
