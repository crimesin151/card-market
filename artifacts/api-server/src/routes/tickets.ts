import { Router, type IRouter } from "express";
import {
  CreateSupportTicketBody,
  CreateSupportTicketResponse,
  GetMySupportTicketResponse,
  GetMyTicketsResponse,
  ReplyToMySupportTicketBody,
  ReplyToMySupportTicketResponse,
} from "@workspace/api-zod";
import { pool } from "@workspace/db";
import {
  getAuthenticatedUser,
  requireMemberAuth,
} from "../middlewares/auth-session";

const router: IRouter = Router();

router.use("/tickets", requireMemberAuth);

function ticketMessage(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    senderRole: String(row.sender_role),
    senderName: String(row.sender_name ?? "Support"),
    body: String(row.body),
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

function ticketSummary(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    subject: String(row.subject),
    status: String(row.status),
    createdAt: new Date(row.created_at as string | Date).toISOString(),
    updatedAt: new Date(row.updated_at as string | Date).toISOString(),
    lastMessagePreview: String(row.last_message_preview ?? ""),
    lastMessageAt: new Date(
      (row.last_message_at ?? row.updated_at) as string | Date,
    ).toISOString(),
    messageCount: Number(row.message_count ?? 0),
  };
}

async function loadThread(ticketId: string, customerId: string) {
  const ticketResult = await pool.query(
    `SELECT id, subject, status, created_at, updated_at
     FROM support_tickets
     WHERE id = $1 AND customer_id = $2`,
    [ticketId, customerId],
  );
  const ticket = ticketResult.rows[0] as Record<string, unknown> | undefined;
  if (!ticket) return null;

  const messages = await pool.query(
    `SELECT m.id, m.sender_role, m.body, m.created_at, u.username AS sender_name
     FROM support_ticket_messages m
     JOIN users u ON u.id = m.sender_id
     WHERE m.ticket_id = $1
     ORDER BY m.created_at ASC, m.id ASC`,
    [ticketId],
  );
  return GetMySupportTicketResponse.parse({
    id: String(ticket.id),
    subject: String(ticket.subject),
    status: String(ticket.status),
    createdAt: new Date(ticket.created_at as string | Date).toISOString(),
    updatedAt: new Date(ticket.updated_at as string | Date).toISOString(),
    messages: messages.rows.map((row: Record<string, unknown>) => ({
      ...ticketMessage(row),
      senderName: String(row.sender_name ?? "Customer"),
    })),
  });
}

router.get("/tickets", async (req, res): Promise<void> => {
  const customer = getAuthenticatedUser(req);
  try {
    const result = await pool.query(
      `SELECT t.id, t.subject, t.status, t.created_at, t.updated_at,
              last_message.body AS last_message_preview,
              last_message.created_at AS last_message_at,
              message_count.count AS message_count
       FROM support_tickets t
       LEFT JOIN LATERAL (
         SELECT body, created_at
         FROM support_ticket_messages
         WHERE ticket_id = t.id
         ORDER BY created_at DESC, id DESC
         LIMIT 1
       ) last_message ON TRUE
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS count
         FROM support_ticket_messages
         WHERE ticket_id = t.id
       ) message_count ON TRUE
       WHERE t.customer_id = $1
       ORDER BY t.updated_at DESC, t.id DESC
       LIMIT 200`,
      [customer.id],
    );
    const response = GetMyTicketsResponse.parse({
      tickets: result.rows.map((row: Record<string, unknown>) =>
        ticketSummary(row),
      ),
    });
    res.json(response);
  } catch (error) {
    req.log.error({ err: error }, "customer support tickets load failed");
    res.status(500).json({ message: "Support tickets could not be loaded." });
  }
});

router.post("/tickets", async (req, res): Promise<void> => {
  const customer = getAuthenticatedUser(req);
  const parsed = CreateSupportTicketBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: parsed.error.message });
    return;
  }
  const subject = parsed.data.subject.trim();
  const body = parsed.data.message.trim();
  if (!subject || !body) {
    res.status(400).json({ message: "Add a subject and message to open a ticket." });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const ticketResult = await client.query(
      `INSERT INTO support_tickets (customer_id, subject, status)
       VALUES ($1, $2, 'OPEN')
       RETURNING id, subject, status, created_at, updated_at`,
      [customer.id, subject],
    );
    const ticket = ticketResult.rows[0] as Record<string, unknown>;
    const messageResult = await client.query(
      `INSERT INTO support_ticket_messages
         (ticket_id, sender_id, sender_role, body)
       VALUES ($1, $2, 'CUSTOMER', $3)
       RETURNING id, sender_role, body, created_at`,
      [ticket.id, customer.id, body],
    );
    await client.query("COMMIT");
    res.status(201).json(
      CreateSupportTicketResponse.parse({
        id: String(ticket.id),
        subject: String(ticket.subject),
        status: String(ticket.status),
        createdAt: new Date(ticket.created_at as string | Date).toISOString(),
        updatedAt: new Date(ticket.updated_at as string | Date).toISOString(),
        messages: [
          {
            ...ticketMessage({
              ...messageResult.rows[0],
              sender_name: customer.username,
            }),
          },
        ],
      }),
    );
  } catch (error) {
    await client.query("ROLLBACK");
    req.log.error({ err: error }, "customer support ticket create failed");
    res.status(500).json({ message: "Support ticket could not be created." });
  } finally {
    client.release();
  }
});

router.get("/tickets/:ticketId", async (req, res): Promise<void> => {
  const customer = getAuthenticatedUser(req);
  const ticketId = String(req.params.ticketId ?? "").trim();
  if (!ticketId) {
    res.status(400).json({ message: "Ticket ID is required." });
    return;
  }
  try {
    const thread = await loadThread(ticketId, customer.id);
    if (!thread) {
      res.status(404).json({ message: "Support ticket not found." });
      return;
    }
    res.json(thread);
  } catch (error) {
    req.log.error({ err: error }, "customer support ticket load failed");
    res.status(500).json({ message: "Support ticket could not be loaded." });
  }
});

router.post("/tickets/:ticketId/messages", async (req, res): Promise<void> => {
  const customer = getAuthenticatedUser(req);
  const ticketId = String(req.params.ticketId ?? "").trim();
  const parsed = ReplyToMySupportTicketBody.safeParse(req.body);
  if (!ticketId || !parsed.success || !parsed.data.message.trim()) {
    res.status(400).json({
      message: parsed.success
        ? "Enter a reply before sending."
        : parsed.error.message,
    });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `WITH updated AS (
         UPDATE support_tickets
         SET status = 'OPEN', updated_at = NOW()
         WHERE id = $1 AND customer_id = $2
         RETURNING id
       )
       INSERT INTO support_ticket_messages
         (ticket_id, sender_id, sender_role, body)
       SELECT id, $2, 'CUSTOMER', $3
       FROM updated
       RETURNING id, sender_role, body, created_at`,
      [ticketId, customer.id, parsed.data.message.trim()],
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      res.status(404).json({ message: "Support ticket not found." });
      return;
    }
    await client.query("COMMIT");
    res.status(201).json(
      ReplyToMySupportTicketResponse.parse(
        ticketMessage({
          ...result.rows[0],
          sender_name: customer.username,
        }),
      ),
    );
  } catch (error) {
    await client.query("ROLLBACK");
    req.log.error({ err: error }, "customer support reply failed");
    res.status(500).json({ message: "Your reply could not be sent." });
  } finally {
    client.release();
  }
});

export default router;