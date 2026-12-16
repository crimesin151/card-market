import { createInsertSchema } from "drizzle-zod";
import { numeric, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const corporateFeeLedgerTable = pgTable("corporate_fee_ledger", {
  id: text("id").primaryKey(),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  source: text("source").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const insertCorporateFeeLedgerSchema = createInsertSchema(
  corporateFeeLedgerTable,
).omit({ createdAt: true });
export type InsertCorporateFeeLedger =
  typeof corporateFeeLedgerTable.$inferInsert;
export type CorporateFeeLedgerEntry =
  typeof corporateFeeLedgerTable.$inferSelect;