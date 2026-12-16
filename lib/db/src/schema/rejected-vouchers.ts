import { createInsertSchema } from "drizzle-zod";
import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const rejectedVouchersTable = pgTable(
  "rejected_vouchers",
  {
    id: text("id").primaryKey(),
    sellerId: text("seller_id").notNull(),
    rawLine: text("raw_line").notNull().default(""),
    reason: text("reason").notNull(),
    primaryId: text("primary_id"),
    voucherDate: text("voucher_date"),
    pin: text("pin"),
    holderName: text("holder_name"),
    address: text("address"),
    city: text("city"),
    stateRegion: text("state_region"),
    postal: text("postal"),
    country: text("country"),
    email: text("email"),
    phone: text("phone"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("rejected_vouchers_seller_id_idx").on(table.sellerId)],
);

export const insertRejectedVoucherSchema = createInsertSchema(rejectedVouchersTable);
export type InsertRejectedVoucher = typeof rejectedVouchersTable.$inferInsert;
export type RejectedVoucher = typeof rejectedVouchersTable.$inferSelect;
