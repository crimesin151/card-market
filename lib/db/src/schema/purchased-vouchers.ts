import { createInsertSchema } from "drizzle-zod";
import {
  boolean,
  foreignKey,
  index,
  numeric,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { vouchersTable } from "./vouchers";

export const purchasedVouchersTable = pgTable(
  "purchased_vouchers",
  {
    voucherId: text("voucher_id").primaryKey(),
    userId: text("user_id").notNull(),
    orderId: text("order_id").notNull(),
    title: text("title").notNull(),
    token: text("token").notNull(),
    price: numeric("price", { precision: 12, scale: 2 }).notNull(),
    countryPrefix: text("country_prefix").notNull(),
    city: text("city").notNull(),
    stateRegion: text("state_region").notNull(),
    postalCode: text("postal_code").notNull(),
    brand: text("brand").notNull(),
    voucherType: text("voucher_type").notNull(),
    voucherLevel: text("voucher_level").notNull(),
    issuingInstitution: text("issuing_institution").notNull(),
    baseBatchNumber: text("base_batch_number").notNull(),
    refundAllowed: boolean("refund_allowed").notNull().default(false),
    validationStatus: text("validation_status"),
    validationRefunded: boolean("validation_refunded").notNull().default(false),
    purchasedAt: timestamp("purchased_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.userId],
      foreignColumns: [usersTable.id],
      name: "purchased_vouchers_user_id_users_id_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.voucherId],
      foreignColumns: [vouchersTable.id],
      name: "purchased_vouchers_voucher_id_vouchers_id_fk",
    }),
    index("purchased_vouchers_user_purchased_idx").on(
      table.userId,
      table.purchasedAt,
    ),
  ],
);

export const insertPurchasedVoucherSchema = createInsertSchema(
  purchasedVouchersTable,
);
export type InsertPurchasedVoucher =
  typeof purchasedVouchersTable.$inferInsert;
export type PurchasedVoucher = typeof purchasedVouchersTable.$inferSelect;