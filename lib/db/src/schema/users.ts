import { createInsertSchema } from "drizzle-zod";
import { boolean, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const usersTable = pgTable(
  "users",
  {
    id: text("id").primaryKey(),
    username: text("username").notNull(),
    email: text("email").notNull(),
    passwordSalt: text("password_salt").notNull(),
    passwordHash: text("password_hash").notNull(),
    isSeller: boolean("is_seller").notNull().default(false),
    isAdmin: boolean("is_admin").notNull().default(false),
    binanceSubAccountEmail: text("binance_sub_account_email"),
    ltcDepositAddress: text("ltc_deposit_address"),
    usdtDepositAddress: text("usdt_deposit_address"),
    usdtErc20DepositAddress: text("usdt_erc20_deposit_address"),
    usdtBep20DepositAddress: text("usdt_bep20_deposit_address"),
    trxDepositAddress: text("trx_deposit_address"),
    ethDepositAddress: text("eth_deposit_address"),
    btcDepositAddress: text("btc_deposit_address"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("users_email_unique_idx").on(table.email),
    uniqueIndex("users_binance_sub_account_email_unique_idx")
      .on(table.binanceSubAccountEmail)
      .where(sql`${table.binanceSubAccountEmail} IS NOT NULL`),
  ],
);

export const insertUserSchema = createInsertSchema(usersTable).omit({
  createdAt: true,
  binanceSubAccountEmail: true,
  ltcDepositAddress: true,
  usdtDepositAddress: true,
  usdtErc20DepositAddress: true,
  usdtBep20DepositAddress: true,
  trxDepositAddress: true,
  ethDepositAddress: true,
  btcDepositAddress: true,
});
export type InsertUser = typeof usersTable.$inferInsert;
export type User = typeof usersTable.$inferSelect;