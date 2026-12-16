import { createInsertSchema } from "drizzle-zod";
import { check, index, numeric, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";

export const walletLedgerTable = pgTable(
  "wallet_ledger",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    entryType: text("entry_type").notNull(),
    cryptoCurrency: text("crypto_currency"),
    grossAmount: numeric("gross_amount", { precision: 14, scale: 2 }).notNull(),
    feeAmount: numeric("fee_amount", { precision: 14, scale: 2 }).notNull(),
    netAmount: numeric("net_amount", { precision: 14, scale: 2 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "wallet_ledger_entry_type_check",
      sql`${table.entryType} IN ('DEPOSIT', 'VOUCHER_PURCHASE', 'VOUCHER_REFUND')`,
    ),
    index("wallet_ledger_user_created_idx").on(table.userId, table.createdAt),
  ],
);

export const insertWalletLedgerSchema = createInsertSchema(walletLedgerTable).omit({
  createdAt: true,
});
export type InsertWalletLedger = typeof walletLedgerTable.$inferInsert;
export type WalletLedgerEntry = typeof walletLedgerTable.$inferSelect;