import { createInsertSchema } from "drizzle-zod";
import { check, index, numeric, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const sellerWithdrawalsTable = pgTable(
  "seller_withdrawals",
  {
    id: text("id").primaryKey(),
    sellerId: text("seller_id").notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    payoutNetwork: text("payout_network").notNull(),
    payoutAddress: text("payout_address").notNull(),
    status: text("status").notNull().default("PENDING_REVIEW"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check("seller_withdrawals_amount_check", sql`${table.amount} > 0`),
    check(
      "seller_withdrawals_status_check",
      sql`${table.status} IN ('PENDING_REVIEW', 'PROCESSING', 'PAID', 'REJECTED')`,
    ),
    index("seller_withdrawals_seller_created_idx").on(
      table.sellerId,
      table.createdAt.desc(),
    ),
  ],
);

export const insertSellerWithdrawalSchema = createInsertSchema(
  sellerWithdrawalsTable,
).omit({ createdAt: true });
export type InsertSellerWithdrawal =
  typeof sellerWithdrawalsTable.$inferInsert;
export type SellerWithdrawal = typeof sellerWithdrawalsTable.$inferSelect;