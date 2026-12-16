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

export const cartItemsTable = pgTable(
  "cart_items",
  {
    userId: text("user_id").notNull(),
    voucherId: text("voucher_id").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.voucherId] }),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [usersTable.id],
      name: "cart_items_user_id_users_id_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.voucherId],
      foreignColumns: [vouchersTable.id],
      name: "cart_items_voucher_id_vouchers_id_fk",
    }).onDelete("cascade"),
    index("cart_items_user_created_idx").on(table.userId, table.createdAt),
  ],
);

export const insertCartItemSchema = createInsertSchema(cartItemsTable).omit({
  createdAt: true,
});
export type InsertCartItem = typeof cartItemsTable.$inferInsert;
export type CartItem = typeof cartItemsTable.$inferSelect;