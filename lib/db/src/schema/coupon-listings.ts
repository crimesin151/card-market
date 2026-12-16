import { createInsertSchema } from "drizzle-zod";
import { sql } from "drizzle-orm";
import {
  check,
  char,
  date,
  numeric,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const couponListingsTable = pgTable(
  "coupon_listings",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    issuer: text("issuer").notNull(),
    category: text("category").notNull(),
    faceValue: numeric("face_value", { precision: 10, scale: 2 }).notNull(),
    currency: char("currency", { length: 3 }).notNull().default("USD"),
    expiresOn: date("expires_on", { mode: "string" }),
    terms: text("terms").notNull().default(""),
    status: text("status").notNull().default("available"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "coupon_listings_face_value_check",
      sql`${table.faceValue} > 0`,
    ),
    check(
      "coupon_listings_status_check",
      sql`${table.status} IN ('draft', 'available', 'redeemed', 'expired')`,
    ),
  ],
);

export const insertCouponListingSchema = createInsertSchema(
  couponListingsTable,
).omit({ createdAt: true });

export type InsertCouponListing = typeof couponListingsTable.$inferInsert;
export type CouponListing = typeof couponListingsTable.$inferSelect;