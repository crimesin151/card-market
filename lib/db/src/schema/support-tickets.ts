import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { usersTable } from "./users";

export const supportTicketsTable = pgTable(
  "support_tickets",
  {
    id: text("id").primaryKey().default(sql`gen_random_uuid()::text`),
    customerId: text("customer_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    subject: text("subject").notNull(),
    status: text("status").notNull().default("OPEN"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "support_tickets_status_check",
      sql`${table.status} IN ('OPEN', 'WAITING_CUSTOMER')`,
    ),
    index("support_tickets_customer_updated_idx").on(
      table.customerId,
      table.updatedAt,
    ),
    index("support_tickets_status_updated_idx").on(
      table.status,
      table.updatedAt,
    ),
  ],
);

export const supportTicketMessagesTable = pgTable(
  "support_ticket_messages",
  {
    id: text("id").primaryKey().default(sql`gen_random_uuid()::text`),
    ticketId: text("ticket_id")
      .notNull()
      .references(() => supportTicketsTable.id, { onDelete: "cascade" }),
    senderId: text("sender_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    senderRole: text("sender_role").notNull(),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "support_ticket_messages_sender_role_check",
      sql`${table.senderRole} IN ('CUSTOMER', 'ADMIN')`,
    ),
    index("support_ticket_messages_ticket_created_idx").on(
      table.ticketId,
      table.createdAt,
    ),
  ],
);

export const insertSupportTicketSchema = createInsertSchema(
  supportTicketsTable,
).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertSupportTicket = typeof supportTicketsTable.$inferInsert;
export type SupportTicket = typeof supportTicketsTable.$inferSelect;

export const insertSupportTicketMessageSchema = createInsertSchema(
  supportTicketMessagesTable,
).omit({ id: true, createdAt: true });
export type InsertSupportTicketMessage =
  typeof supportTicketMessagesTable.$inferInsert;
export type SupportTicketMessage =
  typeof supportTicketMessagesTable.$inferSelect;