import { createInsertSchema } from "drizzle-zod";
import { index, numeric, pgTable, text, boolean, timestamp } from "drizzle-orm/pg-core";

export const vouchersTable = pgTable(
  "vouchers",
  {
    id: text("id").primaryKey(),
    publicId: text("public_id").unique(),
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
    status: text("status").notNull().default("AVAILABLE"),
    ownerId: text("owner_id"),
    validationRefunded: boolean("validation_refunded").notNull().default(false),
    sellerId: text("seller_id"),
    listedAt: timestamp("listed_at", { withTimezone: true }).notNull().defaultNow(),
    voucherDate: text("voucher_date"),
    sellerMetadata: text("seller_metadata"),
  },
  (table) => [
    index("seller_vouchers_seller_status_idx").on(table.sellerId, table.status),
    index("vouchers_public_id_idx").on(table.publicId),
  ],
);

export const insertVoucherSchema = createInsertSchema(vouchersTable);
export type InsertVoucher = typeof vouchersTable.$inferInsert;
export type Voucher = typeof vouchersTable.$inferSelect;