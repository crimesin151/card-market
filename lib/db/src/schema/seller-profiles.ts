import { createInsertSchema } from "drizzle-zod";
import { boolean, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const sellerProfilesTable = pgTable("seller_profiles", {
  sellerId: text("seller_id").primaryKey(),
  displayName: text("display_name").notNull().default("Seller"),
  email: text("email").notNull().default(""),
  bio: text("bio").notNull().default(""),
  payoutNetwork: text("payout_network"),
  payoutAddress: text("payout_address"),
  postingRestricted: boolean("posting_restricted").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const insertSellerProfileSchema = createInsertSchema(
  sellerProfilesTable,
).omit({ createdAt: true, updatedAt: true });
export type InsertSellerProfile = typeof sellerProfilesTable.$inferInsert;
export type SellerProfile = typeof sellerProfilesTable.$inferSelect;