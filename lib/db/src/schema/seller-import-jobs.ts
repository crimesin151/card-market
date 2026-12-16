import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { usersTable } from "./users";

export const sellerImportJobsTable = pgTable(
  "seller_import_jobs",
  {
    id: text("id").primaryKey(),
    sellerId: text("seller_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    totalVouchers: integer("total_vouchers").notNull(),
    receivedVouchers: integer("received_vouchers").notNull().default(0),
    processedVouchers: integer("processed_vouchers").notNull().default(0),
    inserted: integer("inserted").notNull().default(0),
    rejected: integer("rejected").notNull().default(0),
    duplicates: integer("duplicates").notNull().default(0),
    price: numeric("price", { precision: 12, scale: 2 }).notNull(),
    refundPolicy: text("refund_policy").notNull(),
    status: text("status").notNull().default("RECEIVING"),
    failureCount: integer("failure_count").notNull().default(0),
    retryAfter: timestamp("retry_after", { withTimezone: true }).notNull().defaultNow(),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    index("seller_import_jobs_seller_created_idx").on(table.sellerId, table.createdAt),
    index("seller_import_jobs_worker_idx").on(table.status, table.retryAfter, table.createdAt),
  ],
);

export const sellerImportRowsTable = pgTable(
  "seller_import_rows",
  {
    jobId: text("job_id")
      .notNull()
      .references(() => sellerImportJobsTable.id, { onDelete: "cascade" }),
    sequence: integer("sequence").notNull(),
    rowData: jsonb("row_data").$type<Record<string, unknown>>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.jobId, table.sequence] }),
  ],
);

export const insertSellerImportJobSchema = createInsertSchema(sellerImportJobsTable).omit({
  id: true,
  sellerId: true,
  receivedVouchers: true,
  processedVouchers: true,
  inserted: true,
  rejected: true,
  duplicates: true,
  status: true,
  failureCount: true,
  retryAfter: true,
  lastError: true,
  createdAt: true,
  updatedAt: true,
  completedAt: true,
});
export const insertSellerImportRowSchema = createInsertSchema(sellerImportRowsTable);
export type InsertSellerImportJob = z.infer<typeof insertSellerImportJobSchema>;
export type InsertSellerImportRow = z.infer<typeof insertSellerImportRowSchema>;
export type SellerImportJob = typeof sellerImportJobsTable.$inferSelect;
export type SellerImportRow = typeof sellerImportRowsTable.$inferSelect;