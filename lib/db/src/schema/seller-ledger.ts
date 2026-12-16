import { createInsertSchema } from "drizzle-zod";
import { char, check, index, numeric, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const sellerLedgerTable = pgTable(
  "seller_ledger",
  {
    id: text("id").primaryKey(),
    sellerId: text("seller_id").notNull(),
    orderId: text("order_id"),
    voucherId: text("voucher_id"),
    withdrawalId: text("withdrawal_id"),
    entryType: text("entry_type").notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    currency: char("currency", { length: 3 }).notNull().default("USD"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "seller_ledger_entry_type_check",
      sql`${table.entryType} IN ('SALE_CREDIT', 'SALE_REVERSAL', 'WITHDRAWAL_RESERVED')`,
    ),
    index("seller_ledger_seller_created_idx").on(
      table.sellerId,
      table.createdAt.desc(),
    ),
  ],
);

export const insertSellerLedgerSchema = createInsertSchema(sellerLedgerTable).omit({
  createdAt: true,
});
export type InsertSellerLedger = typeof sellerLedgerTable.$inferInsert;
export type SellerLedgerEntry = typeof sellerLedgerTable.$inferSelect;