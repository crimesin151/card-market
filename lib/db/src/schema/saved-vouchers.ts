import { createInsertSchema } from "drizzle-zod";
import {
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { vouchersTable } from "./vouchers";

export const savedVouchersTable = pgTable(
  "saved_vouchers",
  {
    userId: text("user_id").notNull(),
    voucherId: text("voucher_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.voucherId] }),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [usersTable.id],
      name: "saved_vouchers_user_id_users_id_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.voucherId],
      foreignColumns: [vouchersTable.id],
      name: "saved_vouchers_voucher_id_vouchers_id_fk",
    }).onDelete("cascade"),
    index("saved_vouchers_user_created_idx").on(table.userId, table.createdAt),
  ],
);

export const insertSavedVoucherSchema = createInsertSchema(savedVouchersTable);
export type InsertSavedVoucher = typeof savedVouchersTable.$inferInsert;
export type SavedVoucher = typeof savedVouchersTable.$inferSelect;