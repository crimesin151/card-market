import { createInsertSchema } from "drizzle-zod";
import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const cardBinReferenceTable = pgTable("card_bin_reference", {
  bin: text("bin").primaryKey(),
  network: text("network").notNull().default(""),
  fundingType: text("funding_type").notNull().default(""),
  cardTier: text("card_tier").notNull().default(""),
  issuingBank: text("issuing_bank").notNull().default(""),
  countryCode: text("country_code").notNull().default(""),
  countryName: text("country_name").notNull().default(""),
  source: text("source").notNull().default(""),
  seen: text("seen").notNull().default(""),
});

export const insertCardBinReferenceSchema = createInsertSchema(cardBinReferenceTable);
export type InsertCardBinReference = typeof cardBinReferenceTable.$inferInsert;
export type CardBinReference = typeof cardBinReferenceTable.$inferSelect;

export const cardBinReferenceMetaTable = pgTable("card_bin_reference_meta", {
  datasetKey: text("dataset_key").primaryKey(),
  datasetVersion: text("dataset_version").notNull(),
  importedAt: timestamp("imported_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const insertCardBinReferenceMetaSchema = createInsertSchema(cardBinReferenceMetaTable);
export type InsertCardBinReferenceMeta = typeof cardBinReferenceMetaTable.$inferInsert;
export type CardBinReferenceMeta = typeof cardBinReferenceMetaTable.$inferSelect;