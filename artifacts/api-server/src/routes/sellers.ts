import { randomUUID } from "node:crypto";
import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import { UpdateSellerPricesByBinBody } from "@workspace/api-zod";
import {
  getSellerEmail,
  getSellerId,
  requireSellerAuth,
  requireSellerPostingAccess,
} from "../middlewares/seller-auth";
import { cardNetworkFromToken } from "../lib/card-network";
import { MAX_SELLER_IMPORT_VOUCHERS } from "../lib/seller-import-constants";

const router: IRouter = Router();
const allowedNetworks = new Set([
  "Bitcoin", "Ethereum", "Base", "Polygon",
  "USDT-TRC20", "USDT-ERC20", "USDT-BEP20", "TRX", "LTC", "SOL",
]);
const LISTING_PAGE_SIZE = 10;
const MAX_LISTING_PAGE_SIZE = 50;
const MIN_SELLER_WITHDRAWAL_AMOUNT = 50;

type SellerListingRow = {
  internal_id: string;
  id: string;
  title: string;
  token: string;
  price: string | number;
  status: string;
  city: string;
  country_prefix: string;
  state_region: string;
  postal_code: string;
  brand: string;
  voucher_type: string;
  voucher_level: string;
  issuing_institution: string;
  base_batch_number: string;
  refund_allowed: boolean;
  voucher_date: string | null;
  seller_metadata: string | null;
};

function sellerListingFromRow(row: SellerListingRow) {
  let metadata: Record<string, string> = {};
  try {
    const parsed = row.seller_metadata ? JSON.parse(row.seller_metadata) as unknown : null;
    if (parsed && typeof parsed === "object") {
      metadata = Object.fromEntries(
        Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      );
    }
  } catch {
    metadata = {};
  }
  return {
    id: row.id,
    internalId: row.internal_id,
    title: row.title,
    token: row.token,
    price: Number(row.price),
    status: row.status,
    city: row.city,
    country: row.country_prefix,
    stateRegion: row.state_region,
    postalCode: row.postal_code,
    brand: row.brand,
    voucherType: row.voucher_type,
    voucherLevel: row.voucher_level,
    issuingInstitution: row.issuing_institution,
    baseBatchNumber: row.base_batch_number,
    refundAllowed: Boolean(row.refund_allowed),
    voucherDate: row.voucher_date ?? metadata.voucherDate ?? "",
    pin: metadata.pin ?? "",
    holderName: metadata.holderName ?? "",
    address: metadata.address ?? "",
    email: metadata.email ?? "",
    phone: metadata.phone ?? "",
    ip: metadata.ip ?? "",
    userAgent: metadata.userAgent ?? "",
    rawLine: metadata.rawLine ?? "",
    issuerNetwork: cardNetworkFromToken(row.token),
    binPrefix: row.token.replace(/\D/g, "").slice(0, 6),
  };
}

function listingValues(body: Record<string, unknown>) {
  const text = (key: string, maxLength: number) => {
    const value = typeof body[key] === "string" ? body[key].trim() : "";
    return value.length <= maxLength ? value : null;
  };
  const price = Number(body.price);
  const refundAllowed = body.refundAllowed;
  if (!Number.isFinite(price) || price <= 0 || price > 1000000) {
    return { error: "Enter a valid listing price." } as const;
  }
  if (refundAllowed !== true && refundAllowed !== false) {
    return { error: "Choose whether this voucher is refundable." } as const;
  }
  const values = {
    title: text("title", 160),
    token: text("token", 500),
    countryPrefix: text("countryPrefix", 80),
    city: text("city", 120),
    stateRegion: text("stateRegion", 120),
    postalCode: text("postalCode", 40),
    brand: text("brand", 120),
    voucherType: text("voucherType", 120),
    voucherLevel: text("voucherLevel", 120),
    issuingInstitution: text("issuingInstitution", 160),
    baseBatchNumber: text("baseBatchNumber", 160),
    voucherDate: text("voucherDate", 40),
    pin: text("pin", 80),
    holderName: text("holderName", 160),
    address: text("address", 320),
    email: text("email", 254),
    phone: text("phone", 80),
    ip: text("ip", 80),
    userAgent: text("userAgent", 320),
    rawLine: text("rawLine", 2000),
    price: Number(price.toFixed(2)),
    refundAllowed,
  };
  if (Object.values(values).some((value) => value === null)) {
    return { error: "One or more listing fields are too long." } as const;
  }
  if (!values.title || !values.token) {
    return { error: "Title and voucher number are required." } as const;
  }
  return { values } as const;
}

async function sellerAlreadyHasVoucher(
  client: Pick<typeof pool, "query">,
  sellerId: string,
  primaryId: string,
  voucherDate: string,
  pin: string,
  exceptId?: string,
) {
  const result = await client.query(
    `SELECT 1
     FROM vouchers v
     WHERE v.seller_id = $1
       AND ($5::text IS NULL OR v.id <> $5)
       AND LOWER(BTRIM(v.token)) = LOWER(BTRIM($2))
       AND LOWER(BTRIM(COALESCE(
         NULLIF(BTRIM(v.voucher_date), ''),
         NULLIF(BTRIM((v.seller_metadata::jsonb)->>'voucherDate'), ''),
         ''
       ))) = LOWER(BTRIM($3))
       AND LOWER(BTRIM(COALESCE((v.seller_metadata::jsonb)->>'pin', '')))
         = LOWER(BTRIM($4))
     LIMIT 1`,
    [sellerId, primaryId, voucherDate, pin, exceptId ?? null],
  );
  return Boolean(result.rowCount);
}

router.use("/seller", requireSellerAuth);

function sellerImportPayload(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    totalVouchers: Number(row.total_vouchers),
    receivedVouchers: Number(row.received_vouchers),
    processedVouchers: Number(row.processed_vouchers),
    inserted: Number(row.inserted),
    rejected: Number(row.rejected),
    duplicates: Number(row.duplicates),
    status: String(row.status),
    lastError: typeof row.last_error === "string" ? row.last_error : null,
    createdAt: new Date(row.created_at as string | Date).toISOString(),
  };
}

router.get("/seller/imports", async (req, res): Promise<void> => {
  try {
    const result = await pool.query(
      `SELECT id, total_vouchers, received_vouchers, processed_vouchers,
              inserted, rejected, duplicates, status, last_error, created_at
       FROM seller_import_jobs
       WHERE seller_id = $1
       ORDER BY created_at DESC
       LIMIT 10`,
      [getSellerId(req)],
    );
    res.json({ imports: result.rows.map(sellerImportPayload) });
  } catch (error) {
    req.log.error({ err: error }, "seller imports list failed");
    res.status(500).json({ message: "Upload history could not be loaded." });
  }
});

router.get("/seller/imports/:id", async (req, res): Promise<void> => {
  try {
    const result = await pool.query(
      `SELECT id, total_vouchers, received_vouchers, processed_vouchers,
              inserted, rejected, duplicates, status, last_error, created_at
       FROM seller_import_jobs
       WHERE id = $1 AND seller_id = $2`,
      [req.params.id, getSellerId(req)],
    );
    if (!result.rowCount) {
      res.status(404).json({ message: "Upload job not found." });
      return;
    }
    res.json({ import: sellerImportPayload(result.rows[0]) });
  } catch (error) {
    req.log.error({ err: error }, "seller import status load failed");
    res.status(500).json({ message: "Upload status could not be loaded." });
  }
});

router.post(
  "/seller/imports",
  requireSellerPostingAccess,
  async (req, res): Promise<void> => {
    const totalVouchers = Number(req.body?.totalVouchers);
    const price = Number(req.body?.price);
    const refundPolicy = req.body?.refundPolicy;
    if (
      !Number.isInteger(totalVouchers) ||
      totalVouchers < 1 ||
      totalVouchers > MAX_SELLER_IMPORT_VOUCHERS
    ) {
      res.status(400).json({ message: `Upload between 1 and ${MAX_SELLER_IMPORT_VOUCHERS.toLocaleString()} vouchers.` });
      return;
    }
    if (!Number.isFinite(price) || price <= 0 || price > 1_000_000) {
      res.status(400).json({ message: "Enter a valid listing price." });
      return;
    }
    if (refundPolicy !== "REFUNDABLE" && refundPolicy !== "NON-REFUNDABLE") {
      res.status(400).json({ message: "Choose refundable or non-refundable before listing." });
      return;
    }
    try {
      const id = randomUUID();
      const result = await pool.query(
        `INSERT INTO seller_import_jobs (id, seller_id, total_vouchers, price, refund_policy)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, total_vouchers, received_vouchers, processed_vouchers,
                   inserted, rejected, duplicates, status, last_error, created_at`,
        [id, getSellerId(req), totalVouchers, Number(price.toFixed(2)), refundPolicy],
      );
      res.status(201).json({ import: sellerImportPayload(result.rows[0]) });
    } catch (error) {
      req.log.error({ err: error }, "seller import create failed");
      res.status(500).json({ message: "Upload job could not be created." });
    }
  },
);

router.post(
  "/seller/imports/:id/batches",
  requireSellerPostingAccess,
  async (req, res): Promise<void> => {
    const startIndex = Number(req.body?.startIndex);
    const rows = req.body?.rows;
    if (
      !Number.isInteger(startIndex) ||
      startIndex < 0 ||
      !Array.isArray(rows) ||
      rows.length < 1 ||
      rows.length > 10_000 ||
      rows.some((row) => !row || typeof row !== "object" || Array.isArray(row))
    ) {
      res.status(400).json({ message: "Send between 1 and 10,000 voucher records with a valid starting position." });
      return;
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const selected = await client.query(
        `SELECT total_vouchers, received_vouchers, status
         FROM seller_import_jobs
         WHERE id = $1 AND seller_id = $2
         FOR UPDATE`,
        [req.params.id, getSellerId(req)],
      );
      if (!selected.rowCount) {
        await client.query("ROLLBACK");
        res.status(404).json({ message: "Upload job not found." });
        return;
      }
      const job = selected.rows[0] as {
        total_vouchers: number;
        received_vouchers: number;
        status: string;
      };
      const received = Number(job.received_vouchers);
      const endIndex = startIndex + rows.length;
      if (startIndex < received && endIndex <= received) {
        await client.query("COMMIT");
        res.json({ receivedVouchers: received });
        return;
      }
      if (job.status !== "RECEIVING" || startIndex !== received || endIndex > Number(job.total_vouchers)) {
        await client.query("ROLLBACK");
        res.status(409).json({
          message: "This upload batch is out of sequence.",
          receivedVouchers: received,
        });
        return;
      }
      await client.query(
        `INSERT INTO seller_import_rows (job_id, sequence, row_data)
         SELECT $1, $2 + records.ordinality - 1, records.row_data
         FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS records(row_data, ordinality)`,
        [req.params.id, startIndex, JSON.stringify(rows)],
      );
      const updated = await client.query(
        `UPDATE seller_import_jobs
         SET received_vouchers = $1, updated_at = NOW()
         WHERE id = $2 AND seller_id = $3 AND status = 'RECEIVING'
         RETURNING received_vouchers`,
        [endIndex, req.params.id, getSellerId(req)],
      );
      if (!updated.rowCount) {
        throw new Error("Upload job changed while storing a batch.");
      }
      await client.query("COMMIT");
      res.json({ receivedVouchers: Number(updated.rows[0].received_vouchers) });
    } catch (error) {
      await client.query("ROLLBACK");
      req.log.error({ err: error }, "seller import batch persist failed");
      res.status(500).json({ message: "This voucher batch could not be saved. It is safe to retry." });
    } finally {
      client.release();
    }
  },
);

router.post(
  "/seller/imports/:id/complete",
  requireSellerPostingAccess,
  async (req, res): Promise<void> => {
    try {
      const result = await pool.query(
        `UPDATE seller_import_jobs
         SET status = 'PROCESSING', updated_at = NOW(), last_error = NULL
         WHERE id = $1 AND seller_id = $2
           AND status = 'RECEIVING'
           AND received_vouchers = total_vouchers
         RETURNING id, total_vouchers, received_vouchers, processed_vouchers,
                   inserted, rejected, duplicates, status, last_error, created_at`,
        [req.params.id, getSellerId(req)],
      );
      if (result.rowCount) {
        res.json({ import: sellerImportPayload(result.rows[0]) });
        return;
      }
      const existing = await pool.query(
        `SELECT id, total_vouchers, received_vouchers, processed_vouchers,
                inserted, rejected, duplicates, status, last_error, created_at
         FROM seller_import_jobs
         WHERE id = $1 AND seller_id = $2`,
        [req.params.id, getSellerId(req)],
      );
      if (!existing.rowCount) {
        res.status(404).json({ message: "Upload job not found." });
        return;
      }
      const job = existing.rows[0];
      if (job.status === "FAILED" && Number(job.received_vouchers) === Number(job.total_vouchers)) {
        const resumed = await pool.query(
          `UPDATE seller_import_jobs
           SET status = 'PROCESSING',
               failure_count = 0,
               retry_after = NOW(),
               last_error = NULL,
               updated_at = NOW()
           WHERE id = $1 AND seller_id = $2 AND status = 'FAILED'
           RETURNING id, total_vouchers, received_vouchers, processed_vouchers,
                     inserted, rejected, duplicates, status, last_error, created_at`,
          [req.params.id, getSellerId(req)],
        );
        if (resumed.rowCount) {
          res.json({ import: sellerImportPayload(resumed.rows[0]) });
          return;
        }
      }
      if (job.status !== "RECEIVING" || Number(job.received_vouchers) !== Number(job.total_vouchers)) {
        res.status(409).json({ message: `Only fully received uploads can be queued. ${job.received_vouchers} of ${job.total_vouchers} vouchers are saved.` });
        return;
      }
      res.json({ import: sellerImportPayload(job) });
    } catch (error) {
      req.log.error({ err: error }, "seller import queue failed");
      res.status(500).json({ message: "Upload could not be queued." });
    }
  },
);

router.get("/seller/profile", async (req, res): Promise<void> => {
  try {
    const sellerId = getSellerId(req);
    const email = getSellerEmail(req);
    const result = await pool.query(
      `INSERT INTO seller_profiles (seller_id, email)
       VALUES ($1, $2)
       ON CONFLICT (seller_id) DO UPDATE SET
         email = CASE
           WHEN btrim(COALESCE(seller_profiles.email, '')) = '' THEN EXCLUDED.email
           ELSE seller_profiles.email
         END,
         updated_at = NOW()
       RETURNING seller_id, display_name, email, bio, payout_network, payout_address, created_at`,
      [sellerId, email],
    );
    res.json({ profile: result.rows[0] });
  } catch (error) {
    req.log.error({ err: error }, "seller profile load failed");
    res.status(500).json({ message: "Seller profile could not be loaded." });
  }
});

router.put("/seller/profile", async (req, res): Promise<void> => {
  const sellerId = getSellerId(req);
  const displayName = typeof req.body.displayName === "string" ? req.body.displayName.trim() : "";
  const email = getSellerEmail(req);
  const bio = typeof req.body.bio === "string" ? req.body.bio.trim() : "";
  const payoutNetwork = typeof req.body.payoutNetwork === "string" ? req.body.payoutNetwork : "";
  const payoutAddress = typeof req.body.payoutAddress === "string" ? req.body.payoutAddress.trim() : "";

  if (displayName.length > 80 || bio.length > 320) {
    res.status(400).json({ message: "Profile fields exceed the allowed length." });
    return;
  }
  if (payoutNetwork && !allowedNetworks.has(payoutNetwork)) {
    res.status(400).json({ message: "Choose a supported crypto network." });
    return;
  }
  if (payoutAddress.length > 160 || (payoutAddress && payoutAddress.length < 12)) {
    res.status(400).json({ message: "Enter a valid crypto wallet address." });
    return;
  }
  if (Boolean(payoutNetwork) !== Boolean(payoutAddress)) {
    res.status(400).json({ message: "Choose a network and wallet address together." });
    return;
  }

  try {
    const result = await pool.query(
      `INSERT INTO seller_profiles
        (seller_id, display_name, email, bio, payout_network, payout_address)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (seller_id) DO UPDATE SET
         display_name = EXCLUDED.display_name,
         email = EXCLUDED.email,
         bio = EXCLUDED.bio,
         payout_network = EXCLUDED.payout_network,
         payout_address = EXCLUDED.payout_address,
         updated_at = NOW()
       RETURNING seller_id, display_name, email, bio, payout_network, payout_address, created_at`,
      [
        sellerId,
        displayName || "Seller",
        email,
        bio,
        payoutNetwork || null,
        payoutAddress || null,
      ],
    );
    res.json({ profile: result.rows[0] });
  } catch (error) {
    req.log.error({ err: error }, "seller profile save failed");
    res.status(500).json({ message: "Seller profile could not be saved." });
  }
});

router.get("/seller/dashboard", async (req, res): Promise<void> => {
  try {
    const sellerId = getSellerId(req);
    const [listingResult, balanceResult, recentResult] = await Promise.all([
      pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'AVAILABLE')::int AS active_listings,
           COUNT(*) FILTER (WHERE status IN ('SOLD', 'VALID'))::int AS sold_listings,
           COUNT(*) FILTER (WHERE status = 'INVALID')::int AS invalid_listings
         FROM vouchers
         WHERE seller_id = $1`,
        [sellerId],
      ),
      pool.query(
        `SELECT
           COALESCE(SUM(l.amount) FILTER (
             WHERE l.entry_type = 'SALE_CREDIT'
               AND EXISTS (SELECT 1 FROM vouchers v WHERE v.id = l.voucher_id AND v.status = 'VALID')
           ), 0) AS lifetime_sales,
           GREATEST(0, COALESCE(SUM(l.amount) FILTER (
             WHERE l.entry_type NOT IN ('SALE_CREDIT', 'SALE_REVERSAL')
                OR EXISTS (SELECT 1 FROM vouchers v WHERE v.id = l.voucher_id AND v.status = 'VALID')
           ), 0)) AS available_balance,
           COUNT(*) FILTER (
             WHERE l.entry_type = 'SALE_CREDIT'
               AND EXISTS (SELECT 1 FROM vouchers v WHERE v.id = l.voucher_id AND v.status = 'VALID')
           )::int AS sale_count
         FROM seller_ledger l
         WHERE l.seller_id = $1`,
        [sellerId],
      ),
      pool.query(
        `SELECT l.id, l.entry_type, l.amount, l.currency, l.created_at, v.title
         FROM seller_ledger l
         LEFT JOIN vouchers v ON v.id = l.voucher_id
          WHERE l.seller_id = $1
         ORDER BY l.created_at DESC
         LIMIT 6`,
        [sellerId],
      ),
    ]);
    const listings = listingResult.rows[0] ?? {};
    const balance = balanceResult.rows[0] ?? {};
    res.json({
      stats: {
        activeListings: Number(listings.active_listings ?? 0),
        soldListings: Number(listings.sold_listings ?? 0),
        invalidListings: Number(listings.invalid_listings ?? 0),
        lifetimeSales: Number(balance.lifetime_sales ?? 0),
        availableBalance: Number(balance.available_balance ?? 0),
        saleCount: Number(balance.sale_count ?? 0),
      },
      recentActivity: recentResult.rows,
    });
  } catch (error) {
    req.log.error({ err: error }, "seller dashboard load failed");
    res.status(500).json({ message: "Seller dashboard could not be loaded." });
  }
});

router.get("/seller/stats", async (req, res): Promise<void> => {
  try {
    const sellerId = getSellerId(req);
    const result = await pool.query(
      `SELECT
         date_trunc('day', created_at)::date::text AS day,
         COUNT(*)::int AS orders,
         COALESCE(SUM(amount), 0) AS sales
       FROM seller_ledger
       WHERE seller_id = $1
         AND entry_type = 'SALE_CREDIT'
         AND EXISTS (
           SELECT 1 FROM vouchers v
           WHERE v.id = seller_ledger.voucher_id AND v.status = 'VALID'
         )
         AND created_at >= NOW() - INTERVAL '30 days'
       GROUP BY date_trunc('day', created_at)::date
       ORDER BY day`,
      [sellerId],
    );
    res.json({
      dailySales: result.rows.map((row: { day: string; orders: number; sales: string | number }) => ({
        day: row.day,
        orders: Number(row.orders),
        sales: Number(row.sales),
      })),
    });
  } catch (error) {
    req.log.error({ err: error }, "seller statistics load failed");
    res.status(500).json({ message: "Sales statistics could not be loaded." });
  }
});

router.get("/seller/listings", async (req, res): Promise<void> => {
  try {
    const sellerId = getSellerId(req);
    const rawPage = Number(req.query.page ?? 1);
    const rawPageSize = Number(req.query.pageSize ?? LISTING_PAGE_SIZE);
    const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
    const pageSize = Number.isInteger(rawPageSize)
      ? Math.min(Math.max(rawPageSize, 1), MAX_LISTING_PAGE_SIZE)
      : LISTING_PAGE_SIZE;
    const filter =
      req.query.status === "AVAILABLE" ||
      req.query.status === "SOLD" ||
      req.query.status === "VALID" ||
      req.query.status === "INVALID"
        ? String(req.query.status)
        : "ALL";
    const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
    const offset = (page - 1) * pageSize;
    const result = await pool.query(
      `SELECT
          id AS internal_id,
          COALESCE(public_id, id) AS id,
          title, token, price, status, city, country_prefix, state_region, postal_code, brand,
          voucher_type, voucher_level, issuing_institution, base_batch_number, refund_allowed,
          voucher_date, seller_metadata,
          COUNT(*) OVER()::int AS total_count
       FROM vouchers
       WHERE seller_id = $1
         AND ($2 = 'ALL' OR status = $2)
         AND (
           $3 = ''
           OR COALESCE(public_id, id) ILIKE '%' || $3 || '%'
           OR title ILIKE '%' || $3 || '%'
           OR token ILIKE '%' || $3 || '%'
         )
       ORDER BY id DESC
       LIMIT $4 OFFSET $5`,
      [sellerId, filter, search, pageSize, offset],
    );
    const total = Number(result.rows[0]?.total_count ?? 0);
    res.json({
      listings: result.rows.map((row) => sellerListingFromRow(row as SellerListingRow)),
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
    });
  } catch (error) {
    req.log.error({ err: error }, "seller listing load failed");
    res.status(500).json({ message: "Seller listings could not be loaded." });
  }
});

router.patch("/seller/listings/pricing-by-bin", async (req, res): Promise<void> => {
  const parsed = UpdateSellerPricesByBinBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ message: "Enter a six-digit BIN and a price between $0.01 and $1,000,000." });
    return;
  }

  try {
    const sellerId = getSellerId(req);
    const { bin, price } = parsed.data;
    const result = await pool.query(
      `UPDATE vouchers
       SET price = $1
       WHERE seller_id = $2
         AND status = 'AVAILABLE'
         AND LEFT(REGEXP_REPLACE(COALESCE(token, ''), '[^0-9]', '', 'g'), 6) = $3
       RETURNING COALESCE(public_id, id) AS id`,
      [price, sellerId, bin],
    );
    res.json({ bin, price, updatedCount: result.rowCount ?? result.rows.length });
  } catch (error) {
    req.log.error({ err: error }, "seller BIN pricing update failed");
    res.status(500).json({ message: "Matching listing prices could not be updated." });
  }
});

router.put("/seller/listings/:listingId", async (req, res): Promise<void> => {
  const sellerId = getSellerId(req);
  const listingId = String(req.params.listingId ?? "").trim();
  const parsed = listingValues(req.body as Record<string, unknown>);
  if (!listingId || ("error" in parsed)) {
    res.status(400).json({ message: "error" in parsed ? parsed.error : "A listing ID is required." });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existingResult = await client.query(
      `SELECT id, public_id, status, seller_metadata
       FROM vouchers
       WHERE seller_id = $1 AND (id = $2 OR public_id = $2)
       FOR UPDATE`,
      [sellerId, listingId],
    );
    const existing = existingResult.rows[0] as
      | { id: string; public_id: string | null; status: string; seller_metadata: string | null }
      | undefined;
    if (!existing) {
      await client.query("ROLLBACK");
      res.status(404).json({ message: "Listing not found in your seller account." });
      return;
    }
    if (existing.status !== "AVAILABLE") {
      await client.query("ROLLBACK");
      res.status(409).json({ message: "Sold listings cannot be edited." });
      return;
    }

    if (await sellerAlreadyHasVoucher(
      client,
      sellerId,
      parsed.values.token ?? "",
      parsed.values.voucherDate ?? "",
      parsed.values.pin ?? "",
      existing.id,
    )) {
      const values = parsed.values;
      await client.query(
        `INSERT INTO rejected_vouchers
          (id, seller_id, raw_line, reason, primary_id, voucher_date, pin, holder_name, address, city, state_region, postal, country, email, phone, ip, user_agent)
         VALUES ($1, $2, $3, 'Duplicate voucher.', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [
          `rej-${randomUUID()}`, sellerId,
          values.rawLine || [values.token, values.voucherDate, values.pin].join("|"),
          values.token, values.voucherDate || null, values.pin || null, values.holderName || null,
          values.address || null, values.city || null, values.stateRegion || null,
          values.postalCode || null, values.countryPrefix || null, values.email || null,
          values.phone || null, values.ip || null, values.userAgent || null,
        ],
      );
      await client.query("COMMIT");
      res.status(409).json({ message: "Duplicate voucher. The attempted listing was sent to Rejected Vouchers." });
      return;
    }

    let previousMetadata: Record<string, unknown> = {};
    try {
      const parsedMetadata = existing.seller_metadata ? JSON.parse(existing.seller_metadata) as unknown : null;
      if (parsedMetadata && typeof parsedMetadata === "object") previousMetadata = parsedMetadata as Record<string, unknown>;
    } catch {
      previousMetadata = {};
    }
    const values = parsed.values;
    const metadata = JSON.stringify({
      ...previousMetadata,
      voucherDate: values.voucherDate,
      pin: values.pin,
      holderName: values.holderName,
      address: values.address,
      email: values.email,
      phone: values.phone,
      ip: values.ip,
      userAgent: values.userAgent,
      network: values.brand,
      rawLine: values.rawLine || undefined,
    });
    const updated = await client.query(
      `UPDATE vouchers
       SET title = $1, token = $2, price = $3, country_prefix = $4, city = $5,
           state_region = $6, postal_code = $7, brand = $8, voucher_type = $9,
           voucher_level = $10, issuing_institution = $11, base_batch_number = $12,
           refund_allowed = $13, voucher_date = $14, seller_metadata = $15
       WHERE id = $16 AND seller_id = $17
       RETURNING id AS internal_id, COALESCE(public_id, id) AS id, title, token, price, status,
                 city, country_prefix, state_region, postal_code, brand, voucher_type,
                 voucher_level, issuing_institution, base_batch_number, refund_allowed,
                 voucher_date, seller_metadata`,
      [
        values.title, values.token, values.price, values.countryPrefix, values.city,
        values.stateRegion, values.postalCode, values.brand, values.voucherType,
        values.voucherLevel, values.issuingInstitution, values.baseBatchNumber,
        values.refundAllowed, values.voucherDate || null, metadata, existing.id, sellerId,
      ],
    );
    await client.query("COMMIT");
    res.json({ listing: sellerListingFromRow(updated.rows[0] as SellerListingRow) });
  } catch (error) {
    await client.query("ROLLBACK");
    req.log.error({ err: error }, "seller listing update failed");
    res.status(500).json({ message: "Listing could not be updated." });
  } finally {
    client.release();
  }
});

router.delete("/seller/listings", async (req, res): Promise<void> => {
  const sellerId = getSellerId(req);
  const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const ids = [...new Set(
    rawIds
      .filter((value: unknown): value is string => typeof value === "string" && Boolean(value.trim()))
      .map((value: string) => value.trim()),
  )].slice(0, 100);
  if (!ids.length) {
    res.status(400).json({ message: "Select at least one listing to delete." });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const selected = await client.query(
      `SELECT id, status
       FROM vouchers
       WHERE seller_id = $1 AND (id = ANY($2::text[]) OR public_id = ANY($2::text[]))
       FOR UPDATE`,
      [sellerId, ids],
    );
    if (!selected.rowCount) {
      await client.query("ROLLBACK");
      res.status(404).json({ message: "None of the selected listings were found." });
      return;
    }
    const sold = selected.rows.filter((row: { status: string }) => row.status !== "AVAILABLE");
    if (sold.length) {
      await client.query("ROLLBACK");
      res.status(409).json({ message: "Sold listings cannot be deleted. Deselect sold items and try again." });
      return;
    }
    const internalIds = selected.rows.map((row: { id: string }) => row.id);
    await client.query("DELETE FROM cart_items WHERE voucher_id = ANY($1::text[])", [internalIds]);
    await client.query("DELETE FROM saved_vouchers WHERE voucher_id = ANY($1::text[])", [internalIds]);
    const deleted = await client.query(
      `DELETE FROM vouchers
       WHERE seller_id = $1 AND id = ANY($2::text[])
       RETURNING id`,
      [sellerId, internalIds],
    );
    await client.query("COMMIT");
    res.json({ deleted: deleted.rowCount ?? 0, message: `${deleted.rowCount ?? 0} listing(s) deleted.` });
  } catch (error) {
    await client.query("ROLLBACK");
    req.log.error({ err: error }, "seller listing deletion failed");
    res.status(500).json({ message: "Listings could not be deleted." });
  } finally {
    client.release();
  }
});

router.get("/seller/wallet", async (req, res): Promise<void> => {
  try {
    const sellerId = getSellerId(req);
    const [balanceResult, entriesResult, withdrawalsResult, entryCountResult, withdrawalCountResult] = await Promise.all([
      pool.query(
        `SELECT
           GREATEST(0, COALESCE(SUM(l.amount) FILTER (
             WHERE l.entry_type NOT IN ('SALE_CREDIT', 'SALE_REVERSAL')
                OR EXISTS (SELECT 1 FROM vouchers v WHERE v.id = l.voucher_id AND v.status = 'VALID')
           ), 0)) AS available_balance,
           COALESCE(SUM(l.amount) FILTER (
             WHERE l.entry_type = 'SALE_CREDIT'
               AND EXISTS (SELECT 1 FROM vouchers v WHERE v.id = l.voucher_id AND v.status = 'VALID')
           ), 0) AS lifetime_sales,
           COALESCE(-SUM(l.amount) FILTER (WHERE l.entry_type = 'WITHDRAWAL_RESERVED'), 0) AS requested_withdrawals
         FROM seller_ledger l
         WHERE l.seller_id = $1`,
        [sellerId],
      ),
      pool.query(
        `SELECT l.id, l.entry_type, l.amount, l.currency, l.created_at, v.title
         FROM seller_ledger l
         LEFT JOIN vouchers v ON v.id = l.voucher_id
          WHERE l.seller_id = $1
          ORDER BY l.created_at DESC, l.id DESC
         LIMIT 100`,
        [sellerId],
      ),
      pool.query(
        `SELECT id, amount, payout_network, payout_address, status, created_at
         FROM seller_withdrawals
         WHERE seller_id = $1
          ORDER BY created_at DESC, id DESC
          LIMIT 100`,
        [sellerId],
      ),
      pool.query(
        "SELECT COUNT(*)::int AS total FROM seller_ledger WHERE seller_id = $1",
        [sellerId],
      ),
      pool.query(
        "SELECT COUNT(*)::int AS total FROM seller_withdrawals WHERE seller_id = $1",
        [sellerId],
      ),
    ]);
    const balances = balanceResult.rows[0] ?? {};
    res.json({
      wallet: {
        availableBalance: Number(balances.available_balance ?? 0),
        lifetimeSales: Number(balances.lifetime_sales ?? 0),
        requestedWithdrawals: Number(balances.requested_withdrawals ?? 0),
      },
      entries: entriesResult.rows,
      withdrawals: withdrawalsResult.rows,
      history: {
        pageSize: 100,
        entryTotal: Number(entryCountResult.rows[0]?.total ?? 0),
        withdrawalTotal: Number(withdrawalCountResult.rows[0]?.total ?? 0),
        entryCursor: entriesResult.rows.length
          ? {
              beforeCreatedAt: new Date(String(entriesResult.rows[entriesResult.rows.length - 1].created_at)).toISOString(),
              beforeId: String(entriesResult.rows[entriesResult.rows.length - 1].id),
            }
          : null,
        withdrawalCursor: withdrawalsResult.rows.length
          ? {
              beforeCreatedAt: new Date(String(withdrawalsResult.rows[withdrawalsResult.rows.length - 1].created_at)).toISOString(),
              beforeId: String(withdrawalsResult.rows[withdrawalsResult.rows.length - 1].id),
            }
          : null,
      },
    });
  } catch (error) {
    req.log.error({ err: error }, "seller wallet load failed");
    res.status(500).json({ message: "Seller wallet could not be loaded." });
  }
});

router.get("/seller/wallet/history", async (req, res): Promise<void> => {
  const sellerId = getSellerId(req);
  const requestedLimit = Number(req.query.limit ?? 100);
  const limit = Number.isInteger(requestedLimit)
    ? Math.min(Math.max(requestedLimit, 1), 100)
    : 100;
  const entryBeforeCreatedAt = typeof req.query.entryBeforeCreatedAt === "string" ? req.query.entryBeforeCreatedAt : "";
  const entryBeforeId = typeof req.query.entryBeforeId === "string" ? req.query.entryBeforeId : "";
  const withdrawalBeforeCreatedAt = typeof req.query.withdrawalBeforeCreatedAt === "string" ? req.query.withdrawalBeforeCreatedAt : "";
  const withdrawalBeforeId = typeof req.query.withdrawalBeforeId === "string" ? req.query.withdrawalBeforeId : "";
  try {
    const [entries, withdrawals] = await Promise.all([
      pool.query(
        `SELECT l.id, l.entry_type, l.amount, l.currency, l.created_at, v.title
         FROM seller_ledger l
         LEFT JOIN vouchers v ON v.id = l.voucher_id
         WHERE l.seller_id = $1
           AND ($2::boolean = false OR (l.created_at, l.id) < ($3::timestamptz, $4::text))
         ORDER BY l.created_at DESC, l.id DESC
         LIMIT $5`,
        [
          sellerId,
          Boolean(entryBeforeCreatedAt && entryBeforeId),
          entryBeforeCreatedAt || null,
          entryBeforeId || null,
          limit,
        ],
      ),
      pool.query(
        `SELECT id, amount, payout_network, payout_address, status, created_at
         FROM seller_withdrawals
         WHERE seller_id = $1
           AND ($2::boolean = false OR (created_at, id) < ($3::timestamptz, $4::text))
         ORDER BY created_at DESC, id DESC
         LIMIT $5`,
        [
          sellerId,
          Boolean(withdrawalBeforeCreatedAt && withdrawalBeforeId),
          withdrawalBeforeCreatedAt || null,
          withdrawalBeforeId || null,
          limit,
        ],
      ),
    ]);
    const lastEntry = entries.rows[entries.rows.length - 1] as { id: string; created_at: string | Date } | undefined;
    const lastWithdrawal = withdrawals.rows[withdrawals.rows.length - 1] as { id: string; created_at: string | Date } | undefined;
    res.json({
      entries: entries.rows,
      withdrawals: withdrawals.rows,
      hasMoreEntries: entries.rows.length === limit,
      hasMoreWithdrawals: withdrawals.rows.length === limit,
      entryCursor: entries.rows.length === limit && lastEntry
        ? { beforeCreatedAt: new Date(lastEntry.created_at).toISOString(), beforeId: lastEntry.id }
        : null,
      withdrawalCursor: withdrawals.rows.length === limit && lastWithdrawal
        ? { beforeCreatedAt: new Date(lastWithdrawal.created_at).toISOString(), beforeId: lastWithdrawal.id }
        : null,
    });
  } catch (error) {
    req.log.error({ err: error }, "seller wallet history load failed");
    res.status(500).json({ message: "Seller wallet history could not be loaded." });
  }
});

router.post("/seller/withdrawals", async (req, res): Promise<void> => {
  const sellerId = getSellerId(req);
  const amount = Number(req.body.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) {
    res.status(400).json({ message: "Enter a valid withdrawal amount." });
    return;
  }
  if (amount < MIN_SELLER_WITHDRAWAL_AMOUNT) {
    res.status(400).json({ message: "Minimum payout request is $50.00." });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const profileResult = await client.query(
      `SELECT payout_network, payout_address
       FROM seller_profiles
       WHERE seller_id = $1
       FOR UPDATE`,
      [sellerId],
    );
    const profile = profileResult.rows[0] as
      | { payout_network: string | null; payout_address: string | null }
      | undefined;
    if (!profile?.payout_network || !profile.payout_address) {
      throw new Error("Add a crypto network and wallet address in Profile before requesting a payout.");
    }

    const balanceResult = await client.query(
      `SELECT GREATEST(0, COALESCE(SUM(l.amount) FILTER (
         WHERE l.entry_type NOT IN ('SALE_CREDIT', 'SALE_REVERSAL')
            OR EXISTS (SELECT 1 FROM vouchers v WHERE v.id = l.voucher_id AND v.status = 'VALID')
       ), 0)) AS available_balance
       FROM seller_ledger l
       WHERE l.seller_id = $1`,
      [sellerId],
    );
    const availableBalance = Number(balanceResult.rows[0]?.available_balance ?? 0);
    const roundedAmount = Number(amount.toFixed(2));
    if (roundedAmount > availableBalance) {
      throw new Error("Withdrawal amount is greater than the available ledger balance.");
    }

    const withdrawalId = randomUUID();
    await client.query(
      `INSERT INTO seller_withdrawals
        (id, seller_id, amount, payout_network, payout_address, status)
       VALUES ($1, $2, $3, $4, $5, 'PENDING_REVIEW')`,
      [
        withdrawalId,
        sellerId,
        roundedAmount.toFixed(2),
        profile.payout_network,
        profile.payout_address,
      ],
    );
    await client.query(
      `INSERT INTO seller_ledger
        (id, seller_id, entry_type, amount, currency, withdrawal_id)
       VALUES ($1, $2, 'WITHDRAWAL_RESERVED', $3, 'USD', $4)`,
      [randomUUID(), sellerId, (-roundedAmount).toFixed(2), withdrawalId],
    );
    await client.query("COMMIT");
    res.status(201).json({
      message: "Withdrawal request recorded as pending review. No crypto has been sent.",
      withdrawalId,
      availableBalance: Number((availableBalance - roundedAmount).toFixed(2)),
    });
  } catch (error) {
    await client.query("ROLLBACK");
    const message = error instanceof Error ? error.message : "Withdrawal request could not be recorded.";
    res.status(400).json({ message });
  } finally {
    client.release();
  }
});


/** Rejected vouchers queue — malformed bulk rows held for seller correction */
router.get("/seller/rejected-vouchers", async (req, res): Promise<void> => {
  try {
    const sellerId = getSellerId(req);
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const result = await pool.query(
      `SELECT id, raw_line, reason, primary_id, voucher_date, pin, holder_name, address,
              city, state_region, postal, country, email, phone, ip, user_agent, created_at, updated_at
       FROM rejected_vouchers
       WHERE seller_id = $1
       ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
      [sellerId, limit, offset],
    );
    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total FROM rejected_vouchers WHERE seller_id = $1`,
      [sellerId],
    );
    res.json({
      items: result.rows.map((row: Record<string, unknown>) => ({
        id: row.id,
        rawLine: row.raw_line,
        reason: row.reason,
        primaryId: row.primary_id ?? "",
        voucherDate: row.voucher_date ?? "",
        pin: row.pin ?? "",
        holderName: row.holder_name ?? "",
        address: row.address ?? "",
        city: row.city ?? "",
        stateRegion: row.state_region ?? "",
        postal: row.postal ?? "",
        country: row.country ?? "",
        email: row.email ?? "",
        phone: row.phone ?? "",
        ip: row.ip ?? "",
        userAgent: row.user_agent ?? "",
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
      total: countResult.rows[0]?.total ?? 0,
    });
  } catch (error) {
    req.log.error({ err: error }, "rejected vouchers list failed");
    res.status(500).json({ message: "Rejected vouchers could not be loaded." });
  }
});

router.put("/seller/rejected-vouchers/:id", async (req, res): Promise<void> => {
  const sellerId = getSellerId(req);
  const id = String(req.params.id || "").trim();
  if (!id) {
    res.status(400).json({ message: "Rejected item id required." });
    return;
  }
  const body = req.body ?? {};
  const primaryId = typeof body.primaryId === "string" ? body.primaryId.trim() : "";
  const voucherDate = typeof body.voucherDate === "string" ? body.voucherDate.trim() : "";
  const pin = typeof body.pin === "string" ? body.pin.trim() : "";
  const holderName = typeof body.holderName === "string" ? body.holderName.trim() : "";
  const address = typeof body.address === "string" ? body.address.trim() : "";
  const city = typeof body.city === "string" ? body.city.trim() : "";
  const stateRegion = typeof body.stateRegion === "string" ? body.stateRegion.trim() : "";
  const postal = typeof body.postal === "string" ? body.postal.trim() : "";
  const country = typeof body.country === "string" ? body.country.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim() : "";
  const phone = typeof body.phone === "string" ? body.phone.trim() : "";
  const ip = typeof body.ip === "string" ? body.ip.trim() : "";
  const userAgent = typeof body.userAgent === "string" ? body.userAgent.trim() : "";
  const rawLine = typeof body.rawLine === "string" ? body.rawLine.trim() : [
    primaryId, voucherDate, pin, holderName, address, city, stateRegion, postal, country, email, phone, ip, userAgent,
  ].filter(Boolean).join("|");

  const digits = primaryId.replace(/\D/g, "");
  if (!primaryId || digits.length < 4) {
    res.status(400).json({
      message: "Provide a valid voucher number with Brand Identification Prefix (retailer identifier digits).",
    });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query(
      `SELECT id FROM rejected_vouchers WHERE id = $1 AND seller_id = $2 FOR UPDATE`,
      [id, sellerId],
    );
    if (!existing.rowCount) {
      await client.query("ROLLBACK");
      res.status(404).json({ message: "Rejected item not found." });
      return;
    }

    // Publish: insert into live vouchers then remove from rejected queue.
    const listingId = `seller-${randomUUID()}`;
    const token = primaryId;
    const bin = token.replace(/\D/g, "").slice(0, 6);
    const title = `BIN ${bin || "—"}`;
    const price = Number(Number(body.price ?? 48).toFixed(2));
    if (!Number.isFinite(price) || price <= 0) {
      await client.query("ROLLBACK");
      res.status(400).json({ message: "Enter a valid listing price." });
      return;
    }
    if (await sellerAlreadyHasVoucher(client, sellerId, primaryId, voucherDate, pin)) {
      await client.query(
        `UPDATE rejected_vouchers
         SET raw_line = $1, reason = 'Duplicate voucher.', primary_id = $2,
             voucher_date = $3, pin = $4, updated_at = NOW()
         WHERE id = $5 AND seller_id = $6`,
        [rawLine || [primaryId, voucherDate, pin].join("|"), primaryId, voucherDate || null, pin || null, id, sellerId],
      );
      await client.query("COMMIT");
      res.status(409).json({ message: "Duplicate voucher. The item remains in Rejected Vouchers." });
      return;
    }
    const refundAllowed = body.refundPolicy === "REFUNDABLE";
    const cardNetwork = cardNetworkFromToken(token);
    const batch = `SL-${listingId.replace(/[^a-zA-Z0-9]/g, "").slice(-8).toUpperCase() || "LISTING"}`;
    const sellerMetadata = JSON.stringify({
      voucherDate, pin, holderName, address, email, phone, ip, userAgent,
      network: cardNetwork, rawLine: rawLine || undefined,
    });

    await client.query(
      `INSERT INTO vouchers
        (id, public_id, title, token, price, country_prefix, city, state_region, postal_code, brand,
         voucher_type, voucher_level, issuing_institution, base_batch_number, refund_allowed,
         voucher_date, seller_metadata, status, seller_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, '', '', '', $11, $12, $13, $14, 'AVAILABLE', $15)`,
      [
        listingId, batch, title, token, price, country, city, stateRegion, postal,
        cardNetwork, batch, refundAllowed, voucherDate || null, sellerMetadata, sellerId,
      ],
    );
    await client.query(`DELETE FROM rejected_vouchers WHERE id = $1 AND seller_id = $2`, [id, sellerId]);
    await client.query("COMMIT");
    res.json({ ok: true, message: "Corrected item published to live inventory.", listingId: batch });
  } catch (error) {
    await client.query("ROLLBACK");
    req.log.error({ err: error }, "rejected voucher publish failed");
    res.status(500).json({ message: "Could not publish corrected voucher." });
  } finally {
    client.release();
  }
});

router.delete("/seller/rejected-vouchers", async (req, res): Promise<void> => {
  const sellerId = getSellerId(req);
  if (req.body?.all === true) {
    try {
      const result = await pool.query(
        "DELETE FROM rejected_vouchers WHERE seller_id = $1 RETURNING id",
        [sellerId],
      );
      res.json({
        deleted: result.rowCount ?? 0,
        message: `${result.rowCount ?? 0} rejected item(s) deleted.`,
      });
    } catch (error) {
      req.log.error({ err: error }, "rejected voucher clear-all failed");
      res.status(500).json({ message: "Rejected items could not be cleared." });
    }
    return;
  }
  const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const ids = [...new Set(
    rawIds
      .filter((value: unknown): value is string => typeof value === "string" && Boolean(value.trim()))
      .map((value: string) => value.trim()),
  )].slice(0, 200);
  if (!ids.length) {
    res.status(400).json({ message: "Select at least one rejected item to delete." });
    return;
  }
  try {
    const result = await pool.query(
      `DELETE FROM rejected_vouchers WHERE seller_id = $1 AND id = ANY($2::text[]) RETURNING id`,
      [sellerId, ids],
    );
    res.json({ deleted: result.rowCount ?? 0, message: `${result.rowCount ?? 0} rejected item(s) deleted.` });
  } catch (error) {
    req.log.error({ err: error }, "rejected voucher delete failed");
    res.status(500).json({ message: "Rejected items could not be deleted." });
  }
});

export default router;
