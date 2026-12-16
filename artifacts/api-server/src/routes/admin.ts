import { Router, type IRouter } from "express";
import {
  GetAdminTicketResponse,
  GetAdminTicketsResponse,
  ReplyToAdminTicketBody,
  ReplyToAdminTicketResponse,
} from "@workspace/api-zod";
import { pool } from "@workspace/db";
import {
  getAuthenticatedUser,
  requireAdminAuth,
} from "../middlewares/auth-session";

const router: IRouter = Router();
const ADMIN_LIST_LIMIT = 250;

function money(value: unknown) {
  const amount = Number(value ?? 0);
  return Number.isFinite(amount) ? Number(amount.toFixed(2)) : 0;
}

function parseSellerMetadata(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function sellerOriginalLine(row: Record<string, unknown>) {
  const metadata = parseSellerMetadata(row.seller_metadata);
  if (typeof metadata.rawLine === "string" && metadata.rawLine.trim()) {
    return metadata.rawLine.trim();
  }

  const date = String(metadata.voucherDate ?? row.voucher_date ?? "").trim();
  const dateParts = date.includes("|")
    ? date.split("|")
    : date.includes("/")
      ? date.split("/")
      : [date, ""];
  return [
    String(row.token ?? ""),
    (dateParts[0] ?? "").trim(),
    (dateParts[1] ?? "").trim(),
    String(metadata.pin ?? "").trim(),
    String(metadata.holderName ?? "").trim(),
    String(metadata.address ?? "").trim(),
    String(row.city ?? "").trim(),
    String(row.state_region ?? "").trim(),
    String(row.postal_code ?? "").trim(),
    String(row.country_prefix ?? "").trim(),
    String(metadata.email ?? "").trim(),
    String(metadata.phone ?? "").trim(),
    String(metadata.ip ?? "").trim(),
    String(metadata.userAgent ?? "").trim(),
  ].join("|");
}

router.use("/admin", requireAdminAuth);

router.get("/admin/overview", async (req, res) => {
  try {
    const [sellerResult, listingResult, salesResult, withdrawalResult] = await Promise.all([
      pool.query(
        "SELECT COUNT(*)::int AS seller_count FROM users WHERE is_seller = TRUE AND is_admin = FALSE",
      ),
      pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'AVAILABLE')::int AS active_listings,
           COUNT(*) FILTER (WHERE status IN ('SOLD', 'VALID'))::int AS sold_listings,
           COUNT(*) FILTER (WHERE status = 'INVALID')::int AS invalid_listings
         FROM vouchers
         WHERE seller_id IS NOT NULL`,
      ),
      pool.query(
        `SELECT COALESCE(SUM(l.amount), 0) AS lifetime_sales
         FROM seller_ledger l
         WHERE l.entry_type = 'SALE_CREDIT'
           AND EXISTS (
             SELECT 1 FROM vouchers v
             WHERE v.id = l.voucher_id AND v.status = 'VALID'
           )`,
      ),
      pool.query(
        `SELECT COUNT(*)::int AS pending_count,
                COALESCE(SUM(amount), 0) AS pending_amount
         FROM seller_withdrawals
         WHERE status IN ('PENDING_REVIEW', 'PROCESSING')`,
      ),
    ]);
    const listings = listingResult.rows[0] ?? {};
    const withdrawals = withdrawalResult.rows[0] ?? {};
    res.json({
      sellerCount: Number(sellerResult.rows[0]?.seller_count ?? 0),
      activeListings: Number(listings.active_listings ?? 0),
      soldListings: Number(listings.sold_listings ?? 0),
      invalidListings: Number(listings.invalid_listings ?? 0),
      lifetimeSales: money(salesResult.rows[0]?.lifetime_sales),
      pendingWithdrawals: Number(withdrawals.pending_count ?? 0),
      pendingWithdrawalAmount: money(withdrawals.pending_amount),
      // Deliberately false until an actual payout provider is integrated.
      transfersEnabled: false,
    });
  } catch (error) {
    req.log.error({ err: error }, "admin overview load failed");
    res.status(500).json({ message: "Admin overview could not be loaded." });
  }
});

router.get("/admin/market", async (req, res) => {
  const allowedStatuses = new Set(["AVAILABLE", "SOLD", "VALID", "INVALID"]);
  const requestedStatus = typeof req.query.status === "string" ? req.query.status : "ALL";
  const status = allowedStatuses.has(requestedStatus) ? requestedStatus : "ALL";
  const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
  const conditions = ["v.seller_id IS NOT NULL"];
  const params: Array<string | number> = [];

  if (status !== "ALL") {
    params.push(status);
    conditions.push(`v.status = $${params.length}`);
  }
  if (search) {
    params.push(`%${search}%`);
    conditions.push(`(
      COALESCE(v.public_id, v.id) ILIKE $${params.length}
      OR v.title ILIKE $${params.length}
      OR u.username ILIKE $${params.length}
      OR u.email ILIKE $${params.length}
    )`);
  }

  try {
    const result = await pool.query(
      `SELECT v.id, COALESCE(v.public_id, v.id) AS public_id,
              v.title, v.token, v.price, COALESCE(v.status, 'AVAILABLE') AS status,
              v.refund_allowed, v.listed_at, v.voucher_date, v.seller_metadata,
              v.country_prefix, v.city, v.state_region, v.postal_code,
              v.seller_id, u.username AS seller_name, u.email AS seller_email
       FROM vouchers v
       JOIN users u ON u.id = v.seller_id
       WHERE ${conditions.join(" AND ")}
       ORDER BY v.listed_at DESC NULLS LAST, v.id
       LIMIT ${ADMIN_LIST_LIMIT}`,
      params,
    );
    res.json({
      listings: result.rows.map((row: Record<string, unknown>) => ({
        id: String(row.public_id ?? row.id),
        sellerId: String(row.seller_id),
        sellerName: String(row.seller_name ?? "Seller"),
        sellerEmail: String(row.seller_email ?? ""),
        title: String(row.title ?? "Untitled listing"),
        price: money(row.price),
        status: String(row.status ?? "AVAILABLE"),
        originalLine: sellerOriginalLine(row),
        refundAllowed: Boolean(row.refund_allowed),
        createdAt: new Date(row.listed_at as string | Date).toISOString(),
      })),
    });
  } catch (error) {
    req.log.error({ err: error }, "admin marketplace review load failed");
    res.status(500).json({ message: "Seller listings could not be loaded." });
  }
});

router.get("/admin/sellers", async (req, res) => {
  try {
    const result = await pool.query(
      `WITH listing_stats AS (
         SELECT seller_id,
                COUNT(*) FILTER (WHERE status = 'AVAILABLE')::int AS active_listings,
                COUNT(*) FILTER (WHERE status IN ('SOLD', 'VALID'))::int AS sold_listings,
                COUNT(*) FILTER (WHERE status = 'INVALID')::int AS invalid_listings
         FROM vouchers
         WHERE seller_id IS NOT NULL
         GROUP BY seller_id
       ),
       ledger_stats AS (
         SELECT l.seller_id,
                COALESCE(SUM(l.amount) FILTER (
                  WHERE l.entry_type = 'SALE_CREDIT'
                    AND EXISTS (
                      SELECT 1 FROM vouchers v WHERE v.id = l.voucher_id AND v.status = 'VALID'
                    )
                ), 0) AS lifetime_sales,
                GREATEST(0, COALESCE(SUM(l.amount) FILTER (
                  WHERE l.entry_type NOT IN ('SALE_CREDIT', 'SALE_REVERSAL')
                     OR EXISTS (
                       SELECT 1 FROM vouchers v WHERE v.id = l.voucher_id AND v.status = 'VALID'
                     )
                ), 0)) AS available_balance,
                COUNT(*) FILTER (
                  WHERE l.entry_type = 'SALE_CREDIT'
                    AND EXISTS (
                      SELECT 1 FROM vouchers v WHERE v.id = l.voucher_id AND v.status = 'VALID'
                    )
                )::int AS sale_count
         FROM seller_ledger l
         GROUP BY l.seller_id
       ),
       withdrawal_stats AS (
         SELECT seller_id, COALESCE(SUM(amount), 0) AS pending_withdrawal_amount
         FROM seller_withdrawals
         WHERE status IN ('PENDING_REVIEW', 'PROCESSING')
         GROUP BY seller_id
       )
       SELECT u.id, COALESCE(sp.display_name, u.username) AS display_name, u.email,
              COALESCE(sp.posting_restricted, FALSE) AS posting_restricted,
              COALESCE(vs.active_listings, 0)::int AS active_listings,
              COALESCE(vs.sold_listings, 0)::int AS sold_listings,
              COALESCE(vs.invalid_listings, 0)::int AS invalid_listings,
              COALESCE(ls.lifetime_sales, 0) AS lifetime_sales,
              COALESCE(ls.available_balance, 0) AS available_balance,
              COALESCE(ws.pending_withdrawal_amount, 0) AS pending_withdrawal_amount,
              COALESCE(ls.sale_count, 0)::int AS sale_count
       FROM users u
       LEFT JOIN seller_profiles sp ON sp.seller_id = u.id
       LEFT JOIN listing_stats vs ON vs.seller_id = u.id
       LEFT JOIN ledger_stats ls ON ls.seller_id = u.id
       LEFT JOIN withdrawal_stats ws ON ws.seller_id = u.id
       WHERE u.is_seller = TRUE AND u.is_admin = FALSE
       ORDER BY u.created_at DESC, u.id`,
    );
    res.json({
      sellers: result.rows.map((row: Record<string, unknown>) => ({
        id: String(row.id),
        displayName: String(row.display_name ?? "Seller"),
        email: String(row.email ?? ""),
        postingRestricted: Boolean(row.posting_restricted),
        activeListings: Number(row.active_listings ?? 0),
        soldListings: Number(row.sold_listings ?? 0),
        invalidListings: Number(row.invalid_listings ?? 0),
        lifetimeSales: money(row.lifetime_sales),
        availableBalance: money(row.available_balance),
        pendingWithdrawalAmount: money(row.pending_withdrawal_amount),
        saleCount: Number(row.sale_count ?? 0),
      })),
    });
  } catch (error) {
    req.log.error({ err: error }, "admin seller directory load failed");
    res.status(500).json({ message: "Seller statistics could not be loaded." });
  }
});

router.get("/admin/customers", async (req, res) => {
  const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
  const requestedPage = Number(req.query.page ?? 1);
  const requestedPageSize = Number(req.query.pageSize ?? 25);
  const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const pageSize = Number.isInteger(requestedPageSize)
    ? Math.min(Math.max(requestedPageSize, 1), 100)
    : 25;
  const offset = (page - 1) * pageSize;
  try {
    const [result, totalResult] = await Promise.all([
      pool.query(
      `SELECT u.id, u.username, u.email, u.created_at,
              COUNT(DISTINCT p.order_id)::int AS order_count,
              COUNT(p.voucher_id)::int AS voucher_count,
              COALESCE(SUM(p.price) FILTER (WHERE p.validation_refunded = FALSE), 0) AS lifetime_spend,
              COALESCE(w.balance, 0) AS wallet_balance,
              MAX(p.purchased_at) AS last_purchase_at
       FROM users u
       LEFT JOIN purchased_vouchers p ON p.user_id = u.id
       LEFT JOIN wallets w ON w.user_id = u.id
       WHERE u.is_seller = FALSE
         AND u.is_admin = FALSE
         AND ($1 = '' OR u.username ILIKE '%' || $1 || '%' OR u.email ILIKE '%' || $1 || '%')
       GROUP BY u.id, w.balance
       ORDER BY u.created_at DESC, u.id
       LIMIT $2 OFFSET $3`,
      [search, pageSize, offset],
      ),
      pool.query(
        `SELECT COUNT(*)::int AS total
         FROM users
         WHERE is_seller = FALSE
           AND is_admin = FALSE
           AND ($1 = '' OR username ILIKE '%' || $1 || '%' OR email ILIKE '%' || $1 || '%')`,
        [search],
      ),
    ]);
    res.json({
      customers: result.rows.map((row: Record<string, unknown>) => ({
        id: String(row.id),
        username: String(row.username ?? "Customer"),
        email: String(row.email ?? ""),
        createdAt: new Date(row.created_at as string | Date).toISOString(),
        orderCount: Number(row.order_count ?? 0),
        voucherCount: Number(row.voucher_count ?? 0),
        lifetimeSpend: money(row.lifetime_spend),
        walletBalance: money(row.wallet_balance),
        lastPurchaseAt: row.last_purchase_at
          ? new Date(row.last_purchase_at as string | Date).toISOString()
          : null,
      })),
      total: Number(totalResult.rows[0]?.total ?? 0),
      page,
      pageSize,
    });
  } catch (error) {
    req.log.error({ err: error }, "admin customer directory load failed");
    res.status(500).json({ message: "Customer statistics could not be loaded." });
  }
});

router.patch("/admin/sellers/:sellerId/restriction", async (req, res) => {
  const sellerId = String(req.params.sellerId ?? "").trim();
  const restricted = req.body?.restricted;
  if (!sellerId || typeof restricted !== "boolean") {
    res.status(400).json({ message: "Choose whether posting should be restricted." });
    return;
  }

  try {
    const result = await pool.query(
      `INSERT INTO seller_profiles (seller_id, display_name, email, posting_restricted)
       SELECT id, username, email, $2
       FROM users
       WHERE id = $1 AND is_seller = TRUE AND is_admin = FALSE
       ON CONFLICT (seller_id) DO UPDATE SET
         posting_restricted = EXCLUDED.posting_restricted,
         updated_at = NOW()
       RETURNING seller_id, posting_restricted`,
      [sellerId, restricted],
    );
    if (!result.rowCount) {
      res.status(404).json({ message: "Seller account not found." });
      return;
    }
    res.json({
      sellerId: String(result.rows[0].seller_id),
      postingRestricted: Boolean(result.rows[0].posting_restricted),
    });
  } catch (error) {
    req.log.error({ err: error }, "admin seller posting restriction update failed");
    res.status(500).json({ message: "Seller posting access could not be updated." });
  }
});

router.get("/admin/withdrawals", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT w.id, w.seller_id, COALESCE(sp.display_name, u.username) AS seller_name,
              u.email AS seller_email, w.amount, w.payout_network, w.payout_address,
              w.status, w.created_at
       FROM seller_withdrawals w
       JOIN users u ON u.id = w.seller_id
       LEFT JOIN seller_profiles sp ON sp.seller_id = w.seller_id
       ORDER BY CASE w.status
                  WHEN 'PENDING_REVIEW' THEN 0
                  WHEN 'PROCESSING' THEN 1
                  WHEN 'PAID' THEN 2
                  ELSE 3
                END,
                w.created_at DESC
       LIMIT ${ADMIN_LIST_LIMIT}`,
    );
    res.json({
      withdrawals: result.rows.map((row: Record<string, unknown>) => ({
        id: String(row.id),
        sellerId: String(row.seller_id),
        sellerName: String(row.seller_name ?? "Seller"),
        sellerEmail: String(row.seller_email ?? ""),
        amount: money(row.amount),
        payoutNetwork: String(row.payout_network ?? ""),
        payoutAddress: String(row.payout_address ?? ""),
        status: String(row.status ?? "PENDING_REVIEW"),
        createdAt: new Date(row.created_at as string | Date).toISOString(),
      })),
      // No transfer provider is configured; request review is read-only for now.
      transfersEnabled: false,
    });
  } catch (error) {
    req.log.error({ err: error }, "admin payout queue load failed");
    res.status(500).json({ message: "Payout requests could not be loaded." });
  }
});

function supportTicketMessage(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    senderRole: String(row.sender_role),
    senderName: String(row.sender_name ?? "Support"),
    body: String(row.body),
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

router.get("/admin/tickets", async (req, res): Promise<void> => {
  const allowedStatuses = new Set(["OPEN", "WAITING_CUSTOMER"]);
  const requestedStatus = typeof req.query.status === "string"
    ? req.query.status
    : "ALL";
  const status = allowedStatuses.has(requestedStatus)
    ? requestedStatus
    : "ALL";
  const search = typeof req.query.search === "string"
    ? req.query.search.trim().slice(0, 100)
    : "";
  try {
    const result = await pool.query(
      `SELECT t.id, t.subject, t.status, t.created_at, t.updated_at,
              u.id AS customer_id, u.username AS customer_name,
              u.email AS customer_email,
              last_message.body AS last_message_preview,
              last_message.created_at AS last_message_at,
              message_count.count AS message_count
       FROM support_tickets t
       JOIN users u ON u.id = t.customer_id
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
       WHERE ($1 = 'ALL' OR t.status = $1)
         AND (
           $2 = ''
           OR t.subject ILIKE '%' || $2 || '%'
           OR u.username ILIKE '%' || $2 || '%'
           OR u.email ILIKE '%' || $2 || '%'
           OR t.id ILIKE '%' || $2 || '%'
         )
       ORDER BY CASE t.status WHEN 'OPEN' THEN 0 ELSE 1 END,
                t.updated_at DESC, t.id DESC
       LIMIT ${ADMIN_LIST_LIMIT}`,
      [status, search],
    );
    const response = GetAdminTicketsResponse.parse({
      tickets: result.rows.map((row: Record<string, unknown>) => ({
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
        customer: {
          id: String(row.customer_id),
          username: String(row.customer_name ?? "Customer"),
          email: String(row.customer_email ?? ""),
        },
      })),
    });
    res.json(response);
  } catch (error) {
    req.log.error({ err: error }, "admin support ticket queue load failed");
    res.status(500).json({ message: "Support tickets could not be loaded." });
  }
});

router.get("/admin/tickets/:ticketId", async (req, res): Promise<void> => {
  const ticketId = String(req.params.ticketId ?? "").trim();
  if (!ticketId) {
    res.status(400).json({ message: "Ticket ID is required." });
    return;
  }
  try {
    const ticketResult = await pool.query(
      `SELECT t.id, t.subject, t.status, t.created_at, t.updated_at,
              u.id AS customer_id, u.username AS customer_name,
              u.email AS customer_email
       FROM support_tickets t
       JOIN users u ON u.id = t.customer_id
       WHERE t.id = $1`,
      [ticketId],
    );
    const ticket = ticketResult.rows[0] as
      | Record<string, unknown>
      | undefined;
    if (!ticket) {
      res.status(404).json({ message: "Support ticket not found." });
      return;
    }
    const messages = await pool.query(
      `SELECT m.id, m.sender_role, m.body, m.created_at,
              u.username AS sender_name
       FROM support_ticket_messages m
       JOIN users u ON u.id = m.sender_id
       WHERE m.ticket_id = $1
       ORDER BY m.created_at ASC, m.id ASC`,
      [ticketId],
    );
    res.json(
      GetAdminTicketResponse.parse({
        id: String(ticket.id),
        subject: String(ticket.subject),
        status: String(ticket.status),
        createdAt: new Date(ticket.created_at as string | Date).toISOString(),
        updatedAt: new Date(ticket.updated_at as string | Date).toISOString(),
        customer: {
          id: String(ticket.customer_id),
          username: String(ticket.customer_name ?? "Customer"),
          email: String(ticket.customer_email ?? ""),
        },
        messages: messages.rows.map((row: Record<string, unknown>) =>
          supportTicketMessage(row),
        ),
      }),
    );
  } catch (error) {
    req.log.error({ err: error }, "admin support ticket load failed");
    res.status(500).json({ message: "Support ticket could not be loaded." });
  }
});

router.post(
  "/admin/tickets/:ticketId/messages",
  async (req, res): Promise<void> => {
    const admin = getAuthenticatedUser(req);
    const ticketId = String(req.params.ticketId ?? "").trim();
    const parsed = ReplyToAdminTicketBody.safeParse(req.body);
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
           SET status = 'WAITING_CUSTOMER', updated_at = NOW()
           WHERE id = $1
           RETURNING id
         )
         INSERT INTO support_ticket_messages
           (ticket_id, sender_id, sender_role, body)
         SELECT id, $2, 'ADMIN', $3
         FROM updated
         RETURNING id, sender_role, body, created_at`,
        [ticketId, admin.id, parsed.data.message.trim()],
      );
      if (!result.rowCount) {
        await client.query("ROLLBACK");
        res.status(404).json({ message: "Support ticket not found." });
        return;
      }
      await client.query("COMMIT");
      res.status(201).json(
        ReplyToAdminTicketResponse.parse(
          supportTicketMessage({
            ...result.rows[0],
            sender_name: admin.username,
          }),
        ),
      );
    } catch (error) {
      await client.query("ROLLBACK");
      req.log.error({ err: error }, "admin support ticket reply failed");
      res.status(500).json({ message: "Your reply could not be sent." });
    } finally {
      client.release();
    }
  },
);

export default router;