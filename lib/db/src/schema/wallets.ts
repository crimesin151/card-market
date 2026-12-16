import { createInsertSchema } from "drizzle-zod";
import { numeric, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { usersTable } from "./users";

export const walletsTable = pgTable("wallets", {
  userId: text("user_id")
    .primaryKey()
    .references(() => usersTable.id, { onDelete: "cascade" }),
  balance: numeric("balance", { precision: 14, scale: 2 })
    .notNull()
    .default("0.00"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const insertWalletSchema = createInsertSchema(walletsTable).omit({
  updatedAt: true,
});
export type InsertWallet = typeof walletsTable.$inferInsert;
export type Wallet = typeof walletsTable.$inferSelect;