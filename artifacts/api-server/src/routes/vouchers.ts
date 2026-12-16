import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import {
  getAuthenticatedUser,
  requireMemberAuth,
  requireSelfUser,
} from "../middlewares/auth-session";
import { getSellerId, requireSellerAuth, requireSellerPostingAccess } from "../middlewares/seller-auth";
import creditCardType from "credit-card-type";
import { lookupCardBin } from "../lib/card-bin-reference";

const router: IRouter = Router();
const CART_TTL_MS = 30 * 60 * 1000;
const VOUCHER_PAGE_SIZE = 100;
const MAX_BULK_UPLOAD_VOUCHERS = 10_000;

export type SellerVoucherImportRow = {
  primaryId?: string;
  voucherDate?: string;
  pin?: string;
  holderName?: string;
  address?: string;
  city?: string;
  stateRegion?: string;
  country?: string;
  postal?: string;
  email?: string;
  phone?: string;
  ip?: string;
  userAgent?: string;
  rawLine?: string;
};

export async function processSellerVoucherBatch(
  client: Pick<PoolClient, "query">,
  sellerId: string,
  rows: SellerVoucherImportRow[],
  listingPrice: number,
  refundAllowed: boolean,
) {
  function rejectionReason(primaryId: string, rawLine: string): string | null {
    if (!primaryId || primaryId === "N/A") {
      return "Missing voucher number / Brand Identification Prefix (retailer prefix).";
    }
    const digits = primaryId.replace(/\D/g, "");
    if (digits.length < 4) {
      return "Missing or invalid Brand Identification Prefix (retailer identifier). Expected starting digits that identify the brand/retailer.";
    }
    if (primaryId.length > 64) return "Voucher number exceeds maximum length.";
    if (!rawLine || !rawLine.trim()) return "Empty or malformed line.";
    return null;
  }

  let inserted = 0;
  let rejected = 0;
  let duplicates = 0;
  const preparedRows = rows.map((row) => {
    const primaryId = String(row.primaryId ?? "").trim();
    const voucherDate = String(row.voucherDate ?? "").trim();
    const pin = String(row.pin ?? "").trim();
    const holderName = String(row.holderName ?? "").trim();
    const address = String(row.address ?? "").trim();
    const city = normalizeImportedCity(String(row.city ?? ""));
    const region = normalizeImportedRegion(String(row.stateRegion ?? ""));
    const country = normalizeCountryPrefix(String(row.country ?? ""));
    const postal = normalizeImportedPostal(String(row.postal ?? ""));
    const email = String(row.email ?? "").trim();
    const phone = String(row.phone ?? "").trim();
    const ip = String(row.ip ?? "").trim();
    const userAgent = String(row.userAgent ?? "").trim();
    const rawLine = String(row.rawLine ?? "").trim();
    return {
      primaryId, voucherDate, pin, holderName, address, city, region, country, postal,
      email, phone, ip, userAgent, rawLine,
      reason: rejectionReason(primaryId, rawLine),
    };
  });
  const validRows = preparedRows.filter((row) => !row.reason);
  const existingDuplicates = validRows.length
    ? await client.query(
        `SELECT DISTINCT incoming.primary_id, incoming.voucher_date, incoming.pin
         FROM jsonb_to_recordset($2::jsonb) AS incoming(
           primary_id text, voucher_date text, pin text
         )
         JOIN vouchers v
           ON v.seller_id = $1
          AND LOWER(BTRIM(v.token)) = LOWER(BTRIM(incoming.primary_id))
          AND LOWER(BTRIM(COALESCE(
            NULLIF(BTRIM(v.voucher_date), ''),
            NULLIF(BTRIM((v.seller_metadata::jsonb)->>'voucherDate'), ''),
            ''
          ))) = LOWER(BTRIM(COALESCE(incoming.voucher_date, '')))
          AND LOWER(BTRIM(COALESCE((v.seller_metadata::jsonb)->>'pin', '')))
            = LOWER(BTRIM(COALESCE(incoming.pin, '')))`,
        [
          sellerId,
          JSON.stringify(validRows.map(({ primaryId, voucherDate, pin }) => ({
            primary_id: primaryId,
            voucher_date: voucherDate,
            pin,
          }))),
        ],
      )
    : { rows: [] };
  const existingDuplicateKeys = new Set(
    existingDuplicates.rows.map((row: { primary_id: string; voucher_date: string; pin: string }) =>
      voucherIdentity(row.primary_id, row.voucher_date, row.pin),
    ),
  );
  const seenUploadKeys = new Set<string>();
  const rowsToReject: Array<{ row: (typeof preparedRows)[number]; reason: string }> = [];
  const rowsToInsert: Array<Record<string, unknown>> = [];

  for (const row of preparedRows) {
    const {
      primaryId, voucherDate, pin, holderName, address, city, region, country, postal,
      email, phone, ip, userAgent, rawLine,
    } = row;
    if (row.reason) {
      rowsToReject.push({ row, reason: row.reason });
      continue;
    }
    const identity = voucherIdentity(primaryId, voucherDate, pin);
    if (existingDuplicateKeys.has(identity) || seenUploadKeys.has(identity)) {
      rowsToReject.push({ row, reason: "Duplicate voucher." });
      continue;
    }
    seenUploadKeys.add(identity);
    const id = `seller-${randomUUID()}`;
    const token = primaryId;
    const bin = token.replace(/\D/g, "").slice(0, 6);
    const title = `BIN ${bin || "—"}`;
    const price = Number(listingPrice.toFixed(2));
    const cardNetwork = cardNetworkFromBin(bin) ?? "Other";
    const batch = listingReference(id);
    rowsToInsert.push({
      id,
      public_id: batch,
      title,
      token,
      price,
      country_prefix: country,
      city,
      state_region: region,
      postal_code: postal,
      brand: cardNetwork,
      voucher_type: "",
      voucher_level: "",
      issuing_institution: "",
      base_batch_number: batch,
      refund_allowed: refundAllowed,
      voucher_date: voucherDate || null,
      seller_metadata: JSON.stringify({
        voucherDate,
        pin,
        holderName,
        address,
        email,
        phone,
        ip,
        userAgent,
        network: cardNetwork,
        rawLine: rawLine || undefined,
      }),
      seller_id: sellerId,
    });
  }

  if (rowsToReject.length) {
    const rejectedResult = await client.query(
      `INSERT INTO rejected_vouchers
        (id, seller_id, raw_line, reason, primary_id, voucher_date, pin, holder_name, address, city, state_region, postal, country, email, phone, ip, user_agent)
       SELECT incoming.id, $2, incoming.raw_line, incoming.reason, incoming.primary_id,
              incoming.voucher_date, incoming.pin, incoming.holder_name, incoming.address,
              incoming.city, incoming.state_region, incoming.postal, incoming.country,
              incoming.email, incoming.phone, incoming.ip, incoming.user_agent
       FROM jsonb_to_recordset($1::jsonb) AS incoming(
         id text, raw_line text, reason text, primary_id text, voucher_date text, pin text,
         holder_name text, address text, city text, state_region text, postal text, country text,
         email text, phone text, ip text, user_agent text
       )`,
      [
        JSON.stringify(rowsToReject.map(({ row, reason }) => ({
          id: `rej-${randomUUID()}`,
          raw_line: row.rawLine || row.primaryId,
          reason,
          primary_id: row.primaryId || null,
          voucher_date: row.voucherDate || null,
          pin: row.pin || null,
          holder_name: row.holderName || null,
          address: row.address || null,
          city: row.city || null,
          state_region: row.region || null,
          postal: row.postal || null,
          country: row.country || null,
          email: row.email || null,
          phone: row.phone || null,
          ip: row.ip || null,
          user_agent: row.userAgent || null,
        }))),
        sellerId,
      ],
    );
    rejected = rejectedResult.rowCount ?? rowsToReject.length;
    duplicates = rowsToReject.filter(({ reason }) => reason === "Duplicate voucher.").length;
  }

  if (rowsToInsert.length) {
    const insertedResult = await client.query(
      `INSERT INTO vouchers
        (id, public_id, title, token, price, country_prefix, city, state_region, postal_code, brand,
         voucher_type, voucher_level, issuing_institution, base_batch_number, refund_allowed,
         voucher_date, seller_metadata, status, seller_id)
       SELECT incoming.id, incoming.public_id, incoming.title, incoming.token, incoming.price,
              incoming.country_prefix, incoming.city, incoming.state_region, incoming.postal_code,
              incoming.brand, incoming.voucher_type, incoming.voucher_level, incoming.issuing_institution,
              incoming.base_batch_number, incoming.refund_allowed, incoming.voucher_date,
              incoming.seller_metadata, 'AVAILABLE', incoming.seller_id
       FROM jsonb_to_recordset($1::jsonb) AS incoming(
         id text, public_id text, title text, token text, price numeric, country_prefix text,
         city text, state_region text, postal_code text, brand text, voucher_type text,
         voucher_level text, issuing_institution text, base_batch_number text, refund_allowed boolean,
         voucher_date text, seller_metadata text, seller_id text
       )
       ON CONFLICT (id) DO NOTHING`,
      [JSON.stringify(rowsToInsert)],
    );
    inserted = insertedResult.rowCount ?? rowsToInsert.length;
  }
  return { inserted, rejected, duplicates };
}

function parseMoney(value: string | number) {
  return Number(Number(value).toFixed(2));
}

function listingReference(publicId: string) {
  const suffix = publicId.replace(/[^a-zA-Z0-9]/g, "").slice(-8).toUpperCase();
  return `SL-${suffix || "LISTING"}`;
}

function voucherIdentity(primaryId: string, voucherDate: string, pin: string) {
  return JSON.stringify([primaryId, voucherDate, pin].map((value) => value.trim().toLowerCase()));
}

function hasMeaningfulListingValue(value: unknown, placeholders: string[] = []) {
  if (typeof value !== "string") return false;
  const normalized = value.trim().toLowerCase();
  return Boolean(normalized) && !placeholders.includes(normalized);
}

type SellerPrivateMetadata = {
  voucherDate?: string;
  pin?: string;
  holderName?: string;
  address?: string;
  email?: string;
  phone?: string;
  ip?: string;
  userAgent?: string;
  network?: string;
  rawLine?: string;
};

/** Rebuild the exact pipe-delimited line the seller keyed in (or closest equivalent). */
function reconstructSellerRawLine(
  token: string,
  countryPrefix: string,
  city: string,
  stateRegion: string,
  postalCode: string,
  meta: SellerPrivateMetadata | null,
): string {
  if (meta?.rawLine?.trim()) return meta.rawLine.trim();
  const date = (meta?.voucherDate ?? "").trim();
  // Seller UI splits date into month|year; stored as "MM/YYYY" or "MM|YYYY". Prefer original separators when present.
  const dateParts = date.includes("|")
    ? date.split("|")
    : date.includes("/")
      ? date.split("/")
      : [date, ""];
  const month = (dateParts[0] ?? "").trim();
  const year = (dateParts[1] ?? "").trim();
  const parts = [
    token,
    month,
    year,
    (meta?.pin ?? "").trim(),
    (meta?.holderName ?? "").trim(),
    (meta?.address ?? "").trim(),
    (city ?? "").trim(),
    (stateRegion ?? "").trim(),
    (postalCode ?? "").trim(),
    (countryPrefix ?? "").trim(),
    (meta?.email ?? "").trim(),
    (meta?.phone ?? "").trim(),
    (meta?.ip ?? "").trim(),
    (meta?.userAgent ?? "").trim(),
  ];
  return parts.join("|");
}

function buildRevealedDetails(
  row: Record<string, unknown>,
  token: string,
  meta: SellerPrivateMetadata | null,
) {
  const countryPrefix = String(row.country_prefix ?? "");
  const city = String(row.city ?? "");
  const stateRegion = String(row.state_region ?? "");
  const postalCode = String(row.postal_code ?? "");
  const rawLine = reconstructSellerRawLine(token, countryPrefix, city, stateRegion, postalCode, meta);
  return {
    title: row.title,
    token,
    countryPrefix,
    city,
    stateRegion,
    postalCode,
    brand: row.brand,
    voucherType: row.voucher_type,
    voucherLevel: row.voucher_level,
    issuingInstitution: row.issuing_institution,
    baseBatchNumber: row.base_batch_number,
    refundAllowed: row.refund_allowed,
    voucherDate: meta?.voucherDate ?? row.voucher_date ?? "",
    pin: meta?.pin ?? "",
    holderName: meta?.holderName ?? "",
    address: meta?.address ?? "",
    email: meta?.email ?? "",
    phone: meta?.phone ?? "",
    ip: meta?.ip ?? "",
    userAgent: meta?.userAgent ?? "",
    rawLine,
  };
}

function parseSellerPrivateMetadata(value: unknown): SellerPrivateMetadata | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    return parsed as SellerPrivateMetadata;
  } catch {
    return null;
  }
}

function cardNetworkFromBin(bin: string) {
  const prefix = bin.replace(/\D/g, "").slice(0, 6);
  if (!/^\d{6}$/.test(prefix)) return null;
  const matches = creditCardType(prefix);
  const brands = [...new Set(matches.map((match) => match.niceType))];
  return brands.length === 1 ? brands[0] : null;
}

function normalizeCountryPrefix(value: string) {
  const normalized = value.trim().toUpperCase();
  const countryCodes: Record<string, string> = {
    "UNITED STATES": "US",
    "UNITED STATES OF AMERICA": "US",
    "CANADA": "CA",
    "UNITED KINGDOM": "GB",
    "GREAT BRITAIN": "GB",
    "AUSTRALIA": "AU",
    "NEW ZEALAND": "NZ",
  };
  const supportedPrefixes = new Set([
    "US", "CA", "MX", "BR", "AR", "CL", "CO", "PE", "GB", "IE", "FR", "DE", "ES", "PT", "IT",
    "NL", "BE", "CH", "AT", "SE", "NO", "DK", "FI", "PL", "CZ", "GR", "RO", "UA", "TR", "EG",
    "MA", "NG", "GH", "KE", "UG", "TZ", "ZA", "ET", "RW", "AE", "SA", "IL", "IN", "PK", "BD",
    "LK", "TH", "VN", "MY", "SG", "ID", "PH", "CN", "HK", "TW", "KR", "JP", "AU", "NZ",
  ]);
  return countryCodes[normalized] ?? (supportedPrefixes.has(normalized) ? normalized : "");
}

function normalizeImportedCity(value: string) {
  const normalized = value.trim();
  return /^\p{L}(?:[\p{L} .'-]*\p{L})?$/u.test(normalized) ? normalized : "";
}

function normalizeImportedRegion(value: string) {
  const normalized = value.trim();
  return normalized.length <= 32 && !/\d/.test(normalized) ? normalized : "";
}

function normalizeImportedPostal(value: string) {
  const normalized = value.trim();
  return normalized !== "00000" && /^\d[\d -]{2,11}$/.test(normalized) ? normalized : "";
}

function sellerFieldAvailability(row: Record<string, unknown>) {
  const structuredMetadata = parseSellerPrivateMetadata(row.seller_metadata);
  if (structuredMetadata) {
    return {
      holder: Boolean(structuredMetadata.holderName?.trim()),
      address: Boolean(structuredMetadata.address?.trim()),
      postalCode: hasMeaningfulListingValue(row.postal_code, ["—", "00000", "n/a", "na"]),
      phone: Boolean(structuredMetadata.phone?.trim()),
      email: Boolean(structuredMetadata.email?.trim()),
      country: Boolean(normalizeCountryPrefix(String(row.country_prefix ?? ""))),
      cardDetails: Boolean(structuredMetadata.pin?.trim()),
    };
  }

  const privateMetadata = String(row.issuing_institution ?? "");
  const emailAvailable = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(privateMetadata);
  const phoneAvailable =
    /(?:phone|tel(?:ephone)?|mobile|cell)\s*[:=]/i.test(privateMetadata) ||
    /(?:\+?\d[\d\s().-]{7,}\d)/.test(privateMetadata);
  const holderAvailable = /(?:card\s*holder|holder|full\s*name|first\s*name|last\s*name|name)\s*[:=]/i.test(privateMetadata);
  const cardDetailsAvailable = /(?:cvv|cvc|security\s*code|expiry|expiration|exp(?:iry)?\s*date|track\s*data)/i.test(privateMetadata);

  return {
    holder: holderAvailable,
    address: hasMeaningfulListingValue(row.city, ["—", "n/a", "na"]) || hasMeaningfulListingValue(row.state_region, ["—", "n/a", "na"]),
    postalCode: hasMeaningfulListingValue(row.postal_code, ["—", "00000", "n/a", "na"]),
    phone: phoneAvailable,
    email: emailAvailable,
    country: Boolean(normalizeCountryPrefix(String(row.country_prefix ?? ""))),
    cardDetails: cardDetailsAvailable,
  };
}

type VoucherIdReference = { internalId: string; publicId: string };

async function resolveVoucherIdMap(
  client: Pick<typeof pool, "query">,
  requestedIds: string[],
) {
  const aliases = new Map<string, VoucherIdReference>();
  if (!requestedIds.length) return aliases;

  const result = await client.query(
    `SELECT id, public_id
     FROM vouchers
     WHERE id = ANY($1::text[]) OR public_id = ANY($1::text[])`,
    [requestedIds],
  );
  for (const row of result.rows as Array<{ id: string; public_id: string | null }>) {
    const reference = { internalId: row.id, publicId: row.public_id ?? row.id };
    aliases.set(reference.internalId, reference);
    aliases.set(reference.publicId, reference);
  }
  return aliases;
}

function luhnIsValid(token: string) {
  const digits = token.replace(/\D/g, "");
  let sum = 0;
  let shouldDouble = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = Number(digits[index]);
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return digits.length > 0 && sum % 10 === 0;
}

router.get("/users/:userId/state", requireMemberAuth, requireSelfUser, async (req, res) => {
  const userId = req.params.userId;
  try {
    await pool.query("DELETE FROM cart_items WHERE user_id = $1 AND expires_at <= NOW()", [userId]);
    const userResult = await pool.query(
      "SELECT id, username, email, created_at FROM users WHERE id = $1",
      [userId],
    );
    if (!userResult.rowCount) {
      res.status(404).json({ message: "Member not found." });
      return;
    }
    await pool.query(
      `UPDATE vouchers v
       SET status = 'SOLD', owner_id = p.user_id
       FROM purchased_vouchers p
       WHERE v.id = p.voucher_id`,
    );
    const [walletResult, ownedResult, savedResult, cartResult, unavailableSavedResult, validationResult] = await Promise.all([
      pool.query("SELECT balance FROM wallets WHERE user_id = $1", [userId]),
      pool.query(
        `SELECT COALESCE(v.public_id, p.voucher_id) AS id
         FROM purchased_vouchers p
         LEFT JOIN vouchers v ON v.id = p.voucher_id
         WHERE p.user_id = $1
         UNION
         SELECT COALESCE(public_id, id) AS id FROM vouchers WHERE owner_id = $1
         ORDER BY id`,
        [userId],
      ),
      pool.query(
        `SELECT COALESCE(v.public_id, s.voucher_id) AS voucher_id
         FROM saved_vouchers s JOIN vouchers v ON v.id = s.voucher_id
         WHERE s.user_id = $1
         ORDER BY s.created_at`,
        [userId],
      ),
      pool.query(
        `SELECT COALESCE(v.public_id, c.voucher_id) AS voucher_id, c.expires_at
         FROM cart_items c JOIN vouchers v ON v.id = c.voucher_id
         WHERE c.user_id = $1 AND c.expires_at > NOW()
         ORDER BY c.created_at`,
        [userId],
      ),
      pool.query(
        `SELECT COALESCE(v.public_id, s.voucher_id) AS voucher_id
         FROM saved_vouchers s
         JOIN vouchers v ON v.id = s.voucher_id
         WHERE s.user_id = $1 AND v.status <> 'AVAILABLE'`,
        [userId],
      ),
      pool.query(
        `SELECT COALESCE(v.public_id, v.id) AS id, v.status, v.token, v.validation_refunded AS refunded
         FROM vouchers v
         WHERE v.owner_id = $1 AND v.status IN ('VALID', 'INVALID')
         UNION ALL
         SELECT COALESCE(v.public_id, p.voucher_id) AS id, p.validation_status AS status, p.token, p.validation_refunded AS refunded
         FROM purchased_vouchers p
         LEFT JOIN vouchers v ON v.id = p.voucher_id
         WHERE p.user_id = $1 AND p.validation_status IS NOT NULL`,
        [userId],
      ),
    ]);
    const user = userResult.rows[0] as { id: string; username: string; email: string; created_at: string };
    res.json({
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        memberSince: new Date(user.created_at).toLocaleDateString("en-US", { month: "long", year: "numeric" }),
      },
      walletBalance: parseMoney(walletResult.rows[0]?.balance ?? 0),
      ownedVoucherIds: ownedResult.rows.map((row: { id: string }) => row.id),
      savedVoucherIds: savedResult.rows.map((row: { voucher_id: string }) => row.voucher_id),
      cartItems: cartResult.rows.map((row: { voucher_id: string; expires_at: string }) => ({ id: row.voucher_id, expiresAt: new Date(row.expires_at).getTime() })),
      unavailableSavedVoucherIds: unavailableSavedResult.rows.map((row: { voucher_id: string }) => row.voucher_id),
      validationResults: validationResult.rows.map((row: { id: string; status: "VALID" | "INVALID"; token: string; refunded: boolean }) => ({ voucherId: row.id, status: row.status, token: row.token, refunded: row.refunded })),
    });
  } catch (error) {
    req.log.error({ err: error }, "member state load failed");
    res.status(500).json({ message: "Member state could not be loaded." });
  }
});

router.get("/users/:userId/orders", requireMemberAuth, requireSelfUser, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT p.voucher_id, COALESCE(v.public_id, p.voucher_id) AS public_voucher_id, v.seller_id,
              p.order_id, p.title, p.token, p.price, p.country_prefix, p.city, p.state_region,
              p.postal_code, p.brand, p.voucher_type, p.voucher_level, p.issuing_institution,
              p.base_batch_number, p.refund_allowed, p.validation_status, p.validation_refunded, p.purchased_at,
              v.voucher_date, v.seller_metadata
       FROM purchased_vouchers p
       LEFT JOIN vouchers v ON v.id = p.voucher_id
       WHERE p.user_id = $1
       ORDER BY p.purchased_at DESC, p.voucher_id`,
      [req.params.userId],
    );
    const orders = new Map<string, {
      orderId: string;
      purchasedAt: string;
      total: number;
      count: number;
      vouchers: Array<Record<string, unknown>>;
    }>();
    for (const row of result.rows as Array<Record<string, unknown>>) {
      const orderId = typeof row.order_id === "string" && row.order_id ? row.order_id : String(row.public_voucher_id);
      const sellerListing = Boolean(row.seller_id);
      const binPrefix = sellerListing
        ? String(row.token ?? "").replace(/\D/g, "").slice(0, 6)
        : "";
      const cardBin = sellerListing ? await lookupCardBin(binPrefix) : null;
      const binCountryPrefix = normalizeCountryPrefix(cardBin?.countryCode ?? "");
      const binCountryName = cardBin?.countryName.trim() || null;
      const checked = row.validation_status === "VALID" || row.validation_status === "INVALID";
      const order = orders.get(orderId) ?? {
        orderId,
        purchasedAt: String(row.purchased_at),
        total: 0,
        count: 0,
        vouchers: [],
      };
      order.total = parseMoney(order.total + Number(row.price));
      order.count += 1;
      const voucher: Record<string, unknown> = {
        voucherId: sellerListing ? `BIN ${binPrefix || "—"}` : "Voucher",
        checkId: row.public_voucher_id,
        voucherNumber: sellerListing ? `BIN ${binPrefix || "—"}` : "Voucher",
        title: sellerListing ? `BIN ${binPrefix || "—"}` : "Voucher",
        binPrefix,
        date: row.purchased_at,
        price: parseMoney(Number(row.price)),
        countryPrefix: sellerListing ? binCountryPrefix : row.country_prefix,
        countryName: sellerListing ? binCountryName : null,
        city: row.city,
        validationStatus: row.validation_status,
        validationRefunded: row.validation_refunded,
      };
      if (checked) {
        const meta = parseSellerPrivateMetadata(row.seller_metadata);
        const details = buildRevealedDetails(row, String(row.token ?? ""), meta);
        voucher.details = sellerListing
          ? {
              ...details,
              countryPrefix: binCountryPrefix,
              countryName: binCountryName ?? undefined,
            }
          : details;
      }
      order.vouchers.push(voucher);
      orders.set(orderId, order);
    }
    res.json({ orders: [...orders.values()] });
  } catch (error) {
    req.log.error({ err: error }, "member orders load failed");
    res.status(500).json({ message: "Orders could not be loaded." });
  }
});

router.put("/users/:userId/state", requireMemberAuth, requireSelfUser, async (req, res) => {
  const userId = req.params.userId;
  const savedVoucherIds: string[] = Array.isArray(req.body?.savedVoucherIds)
    ? [...new Set((req.body.savedVoucherIds as unknown[]).filter((value): value is string => typeof value === "string"))]
    : [];
  const requestedCartItems: Array<{ id: string; expiresAt: number }> = Array.isArray(req.body?.cartItems)
    ? req.body.cartItems
      .filter((value: unknown): value is { id: string; expiresAt?: number } => Boolean(value) && typeof value === "object" && typeof (value as { id?: unknown }).id === "string")
      .map((value: { id: string; expiresAt?: number }) => ({ id: value.id, expiresAt: typeof value.expiresAt === "number" && Number.isFinite(value.expiresAt) ? Math.min(value.expiresAt, Date.now() + CART_TTL_MS) : Date.now() + CART_TTL_MS }))
    : Array.isArray(req.body?.cartVoucherIds)
      ? [...new Set(req.body.cartVoucherIds.filter((value: unknown): value is string => typeof value === "string"))].map((id) => ({ id, expiresAt: Date.now() + CART_TTL_MS }))
      : [];
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const userResult = await client.query("SELECT id FROM users WHERE id = $1", [userId]);
    if (!userResult.rowCount) {
      await client.query("ROLLBACK");
      res.status(404).json({ message: "Member not found." });
      return;
    }
    const voucherAliases = await resolveVoucherIdMap(
      client,
      [...new Set([...savedVoucherIds, ...requestedCartItems.map((item) => item.id)])],
    );
    await client.query("DELETE FROM saved_vouchers WHERE user_id = $1", [userId]);
    await client.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
    const acceptedSavedVoucherIds: string[] = [];
    if (savedVoucherIds.length) {
      for (const voucherId of savedVoucherIds) {
        const reference = voucherAliases.get(voucherId);
        if (!reference) continue;
        await client.query(
          "INSERT INTO saved_vouchers (user_id, voucher_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
          [userId, reference.internalId],
        );
        acceptedSavedVoucherIds.push(reference.publicId);
      }
    }
    const acceptedCartItems: Array<{ id: string; expiresAt: number }> = [];
    const seenCartIds = new Set<string>();
    for (const cartItem of requestedCartItems) {
      if (cartItem.expiresAt <= Date.now()) continue;
      const reference = voucherAliases.get(cartItem.id);
      if (!reference || seenCartIds.has(reference.publicId)) continue;
      const insertedCartItem = await client.query(
        `INSERT INTO cart_items (user_id, voucher_id, expires_at)
         SELECT $1, id, $3 FROM vouchers
         WHERE id = $2 AND status = 'AVAILABLE'
         ON CONFLICT (user_id, voucher_id) DO UPDATE SET expires_at = EXCLUDED.expires_at
         RETURNING voucher_id`,
        [userId, reference.internalId, new Date(cartItem.expiresAt)],
      );
      if (insertedCartItem.rowCount) {
        seenCartIds.add(reference.publicId);
        acceptedCartItems.push({ id: reference.publicId, expiresAt: cartItem.expiresAt });
      }
    }
    await client.query("COMMIT");
    res.json({ savedVoucherIds: [...new Set(acceptedSavedVoucherIds)], cartItems: acceptedCartItems });
  } catch (error) {
    await client.query("ROLLBACK");
    req.log.error({ err: error }, "member state save failed");
    res.status(500).json({ message: "Member state could not be saved." });
  } finally {
    client.release();
  }
});

router.put("/users/:userId/profile", requireMemberAuth, requireSelfUser, async (req, res) => {
  const userId = req.params.userId;
  const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  if (!username || !email.includes("@")) {
    res.status(400).json({ message: "A username and valid email are required." });
    return;
  }
  try {
    const result = await pool.query(
      "UPDATE users SET username = $1, email = $2 WHERE id = $3 RETURNING id, username, email",
      [username, email, userId],
    );
    if (!result.rowCount) {
      res.status(404).json({ message: "Member not found." });
      return;
    }
    if (getAuthenticatedUser(req).isSeller) {
      await pool.query(
        "UPDATE seller_profiles SET email = $1, updated_at = NOW() WHERE seller_id = $2",
        [email, userId],
      );
    }
    res.json(result.rows[0]);
  } catch (error) {
    req.log.error({ err: error }, "member profile save failed");
    res.status(409).json({
      message: "This email is already assigned to another account. Customer, seller, and admin accounts must use separate email addresses. Please use another email.",
    });
  }
});

router.post("/wallet/deposits", requireMemberAuth, (_req, res) => {
  res.status(410).json({
    message: "Send TRX over TRON or USDT over TRC20 to the shared receiving address shown on the Deposit page. After the transaction is confirmed, submit its transaction ID on that page so the transfer can be verified and credited to your wallet.",
  });
});

router.get("/users/:userId/deposits", requireMemberAuth, requireSelfUser, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, crypto_currency, gross_amount, fee_amount, net_amount, created_at
       FROM wallet_ledger
       WHERE user_id = $1 AND entry_type = 'DEPOSIT'
       ORDER BY created_at DESC`,
      [req.params.userId],
    );
    res.json({
      deposits: result.rows.map((row: {
        id: string;
        crypto_currency: string;
        gross_amount: string;
        fee_amount: string;
        net_amount: string;
        created_at: string;
      }) => ({
        id: row.id,
        cryptoCurrency: row.crypto_currency,
        grossAmount: parseMoney(row.gross_amount),
        processingFee: parseMoney(row.fee_amount),
        creditedAmount: parseMoney(row.net_amount),
        createdAt: row.created_at,
      })),
    });
  } catch (error) {
    req.log.error({ err: error }, "deposit history load failed");
    res.status(500).json({ message: "Deposit history could not be loaded." });
  }
});

router.post("/checkout", requireMemberAuth, async (req, res) => {
  const { voucherIds } = req.body as {
    voucherIds?: unknown;
  };
  const userId = getAuthenticatedUser(req).id;
  const ids = Array.isArray(voucherIds)
    ? [...new Set(voucherIds.filter((value): value is string => typeof value === "string"))]
    : [];
  if (ids.length === 0) {
    res.status(400).json({ message: "Select at least one Voucher before checkout." });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const walletResult = await client.query(
      "SELECT balance FROM wallets WHERE user_id = $1 FOR UPDATE",
      [userId],
    );
    if (!walletResult.rowCount) {
      throw new Error("Wallet not found for this member.");
    }
    const voucherResult = await client.query(
      `SELECT id, COALESCE(public_id, id) AS public_id, price, status, seller_id
       FROM vouchers
       WHERE (id = ANY($1::text[]) OR public_id = ANY($1::text[]))
         AND status IN ('AVAILABLE', 'OWNED')
       FOR UPDATE`,
      [ids],
    );
    const internalVoucherIds = voucherResult.rows.map((row: { id: string }) => row.id);
    if (voucherResult.rowCount !== ids.length || new Set(internalVoucherIds).size !== ids.length) {
      throw new Error("One or more selected Vouchers are no longer available.");
    }
    const total = voucherResult.rows.reduce(
      (sum: number, row: { price: string }) => sum + parseMoney(row.price),
      0,
    );
    const currentBalance = parseMoney(walletResult.rows[0].balance);
    if (currentBalance < total) {
      throw new Error(`Insufficient wallet balance. Add $${(total - currentBalance).toFixed(2)} USD.`);
    }
    const nextBalance = parseMoney(currentBalance - total);
    const orderId = randomUUID();
    await client.query(
      "UPDATE wallets SET balance = $1, updated_at = NOW() WHERE user_id = $2",
      [nextBalance.toFixed(2), userId],
    );
    await client.query(
      `INSERT INTO purchased_vouchers
        (voucher_id, user_id, order_id, title, token, price, country_prefix, city, state_region, postal_code, brand, voucher_type, voucher_level, issuing_institution, base_batch_number, refund_allowed)
       SELECT id, $1, $2, title, token, price, country_prefix, city, state_region, postal_code, brand, voucher_type, voucher_level, issuing_institution, base_batch_number, refund_allowed
       FROM vouchers
       WHERE id = ANY($3::text[])
       ON CONFLICT (voucher_id) DO NOTHING`,
      [userId, orderId, internalVoucherIds],
    );
    await client.query(
      "DELETE FROM cart_items WHERE user_id = $1 AND voucher_id = ANY($2::text[])",
      [userId, internalVoucherIds],
    );
    await client.query(
      `UPDATE vouchers
       SET status = 'SOLD', owner_id = $1
       WHERE id = ANY($2::text[])`,
      [userId, internalVoucherIds],
    );
    await client.query(
      `INSERT INTO wallet_ledger (id, user_id, entry_type, gross_amount, fee_amount, net_amount)
       VALUES ($1, $2, 'VOUCHER_PURCHASE', $3, 0.00, $4)`,
      [randomUUID(), userId, total.toFixed(2), (-total).toFixed(2)],
    );
    await client.query("COMMIT");
    res.json({
      purchasedVoucherIds: voucherResult.rows.map((row: { public_id: string }) => row.public_id),
      walletBalance: nextBalance,
      cartPurged: true,
      orderId,
    });
  } catch (error) {
    await client.query("ROLLBACK");
    const message = error instanceof Error ? error.message : "Checkout could not be completed.";
    res.status(400).json({ message });
  } finally {
    client.release();
  }
});

/** List available vouchers (including seller bulk uploads) for the storefront */
router.get("/vouchers", async (req, res) => {
  try {
    const requestedLimit = Number(req.query.limit ?? VOUCHER_PAGE_SIZE);
    const limit = Number.isInteger(requestedLimit)
      ? Math.min(Math.max(requestedLimit, 1), VOUCHER_PAGE_SIZE)
      : VOUCHER_PAGE_SIZE;
    const beforeListedAt = typeof req.query.beforeListedAt === "string" ? req.query.beforeListedAt : "";
    const beforeId = typeof req.query.beforeId === "string" ? req.query.beforeId : "";
    const hasCursor = Boolean(beforeListedAt && beforeId);
    const [result, countResult] = await Promise.all([
      pool.query(
      `SELECT v.id, v.public_id, v.seller_id, v.token, v.price, v.country_prefix, v.city,
              v.state_region, v.postal_code, v.brand, v.voucher_type, v.voucher_level,
               v.base_batch_number, v.refund_allowed, v.issuing_institution, v.listed_at,
               v.voucher_date, v.seller_metadata,
               sp.created_at AS seller_created_at
       FROM vouchers v
       LEFT JOIN seller_profiles sp ON sp.seller_id = v.seller_id
        WHERE (v.status = 'AVAILABLE' OR v.status IS NULL)
         AND ($1::boolean = false OR (v.listed_at, v.id) < ($2::timestamptz, $3::text))
       ORDER BY v.listed_at DESC, v.id DESC
       LIMIT $4`,
        [hasCursor, hasCursor ? beforeListedAt : null, hasCursor ? beforeId : null, limit],
      ),
      pool.query(
        "SELECT COUNT(*)::int AS total FROM vouchers WHERE status = 'AVAILABLE' OR status IS NULL",
      ),
    ]);
    const lastRow = result.rows[result.rows.length - 1] as Record<string, unknown> | undefined;
    const hasMore = result.rows.length === limit;
    res.json({
      vouchers: await Promise.all(result.rows.map(async (row: Record<string, unknown>) => {
        const sellerListing = Boolean(row.seller_id);
        const publicId = sellerListing
          ? String(row.public_id ?? listingReference(String(row.id)))
          : String(row.id);
        const binPrefix = sellerListing
          ? String(row.token ?? "").replace(/\D/g, "").slice(0, 6)
          : undefined;
        const listedAtSource = row.listed_at ?? row.seller_created_at;
        const listedAt = sellerListing && listedAtSource
          ? new Date(String(listedAtSource)).toISOString().slice(0, 10)
          : null;
        const network = sellerListing ? cardNetworkFromBin(binPrefix ?? "") ?? "Other" : null;
        const cardBin = sellerListing ? await lookupCardBin(binPrefix ?? "") : null;
        const binCountryPrefix = normalizeCountryPrefix(cardBin?.countryCode ?? "");
        return {
          id: publicId,
          title: sellerListing ? `BIN ${binPrefix || "—"}` : "Voucher",
          price: parseMoney(row.price as string | number),
          binPrefix,
          listedAt,
          countryPrefix: sellerListing && binCountryPrefix ? binCountryPrefix : null,
          countryName: sellerListing ? cardBin?.countryName.trim() || null : null,
          city: sellerListing ? normalizeImportedCity(String(row.city ?? "")) : null,
          stateRegion: sellerListing ? normalizeImportedRegion(String(row.state_region ?? "")) : null,
          postalCode: sellerListing ? normalizeImportedPostal(String(row.postal_code ?? "")) : null,
          brand: sellerListing ? network : null,
          issuingBank: cardBin?.issuingBank || null,
          voucherDate: sellerListing ? row.voucher_date : null,
          voucherType: cardBin?.fundingType || null,
          voucherLevel: cardBin?.cardTier || null,
          baseBatchNumber: sellerListing ? row.base_batch_number : null,
          refundPolicy: sellerListing
            ? row.refund_allowed
              ? "REFUNDABLE"
              : "NON-REFUNDABLE"
            : null,
          network,
          availableFields: sellerListing
            ? { ...sellerFieldAvailability(row), country: Boolean(binCountryPrefix) }
            : null,
          source: sellerListing ? "seller" : "catalog",
        };
      })),
      pagination: {
        limit,
        total: Number(countResult.rows[0]?.total ?? 0),
        hasMore,
        nextCursor: hasMore && lastRow
          ? {
              beforeListedAt: new Date(String(lastRow.listed_at)).toISOString(),
              beforeId: String(lastRow.id),
            }
          : null,
      },
    });
  } catch (error) {
    req.log.error({ err: error }, "voucher list failed");
    res.status(500).json({ message: "Vouchers could not be loaded." });
  }
});

/**
 * Seller bulk intake — accepts rows from seller.html in this order:
 * voucher number | date month | date year | PIN | name | address | city | state |
 * ZIP | country | email | phone | IP | user agent
 * Private fields are stored only for seller-side availability indicators.
 */
router.post("/vouchers/bulk", requireSellerAuth, requireSellerPostingAccess, async (req, res) => {
  const sellerId = getSellerId(req);
  const { rows } = req.body as {
    price?: number;
    refundPolicy?: string;
    rows?: Array<{
      primaryId?: string;
      voucherDate?: string;
      pin?: string;
      holderName?: string;
      address?: string;
      city?: string;
      stateRegion?: string;
      country?: string;
      postal?: string;
      email?: string;
      phone?: string;
      ip?: string;
      userAgent?: string;
      rawLine?: string;
    }>;
  };

  if (!Array.isArray(rows) || rows.length === 0) {
    res.status(400).json({ message: "No rows provided. Parse voucher data first." });
    return;
  }
  // Keep each transaction bounded; the seller UI sends batches of complete vouchers.
  if (rows.length > MAX_BULK_UPLOAD_VOUCHERS) {
    res.status(400).json({ message: `Maximum ${MAX_BULK_UPLOAD_VOUCHERS.toLocaleString()} vouchers per request. Split large uploads into batches.` });
    return;
  }
  const listingPrice = Number(req.body.price ?? 48);
  if (!Number.isFinite(listingPrice) || listingPrice <= 0 || listingPrice > 1000000) {
    res.status(400).json({ message: "Enter a valid listing price." });
    return;
  }
  if (req.body.refundPolicy !== "REFUNDABLE" && req.body.refundPolicy !== "NON-REFUNDABLE") {
    res.status(400).json({ message: "Choose refundable or non-refundable before listing." });
    return;
  }
  const refundAllowed = req.body.refundPolicy === "REFUNDABLE";

  function rejectionReason(primaryId: string, rawLine: string): string | null {
    if (!primaryId || primaryId === "N/A") {
      return "Missing voucher number / Brand Identification Prefix (retailer prefix).";
    }
    const digits = primaryId.replace(/\D/g, "");
    // Brand Identification Prefix (BIN / retailer prefix): require a usable digit prefix.
    if (digits.length < 4) {
      return "Missing or invalid Brand Identification Prefix (retailer identifier). Expected starting digits that identify the brand/retailer.";
    }
    if (primaryId.length > 64) {
      return "Voucher number exceeds maximum length.";
    }
    if (!rawLine || !rawLine.trim()) {
      return "Empty or malformed line.";
    }
    return null;
  }

  const client = await pool.connect();
  let inserted = 0;
  let rejected = 0;
  let duplicates = 0;
  try {
    await client.query("BEGIN");
    const preparedRows = rows.map((row) => {
      const primaryId = String(row.primaryId ?? "").trim();
      const voucherDate = String(row.voucherDate ?? "").trim();
      const pin = String(row.pin ?? "").trim();
      const holderName = String(row.holderName ?? "").trim();
      const address = String(row.address ?? "").trim();
      const city = normalizeImportedCity(String(row.city ?? ""));
      const region = normalizeImportedRegion(String(row.stateRegion ?? ""));
      const country = normalizeCountryPrefix(String(row.country ?? ""));
      const postal = normalizeImportedPostal(String(row.postal ?? ""));
      const email = String(row.email ?? "").trim();
      const phone = String(row.phone ?? "").trim();
      const ip = String(row.ip ?? "").trim();
      const userAgent = String(row.userAgent ?? "").trim();
      const rawLine = String(row.rawLine ?? "").trim();
      return {
        primaryId, voucherDate, pin, holderName, address, city, region, country, postal,
        email, phone, ip, userAgent, rawLine,
        reason: rejectionReason(primaryId, rawLine),
      };
    });
    const validRows = preparedRows.filter((row) => !row.reason);
    const existingDuplicates = validRows.length
      ? await client.query(
          `SELECT DISTINCT incoming.primary_id, incoming.voucher_date, incoming.pin
           FROM jsonb_to_recordset($2::jsonb) AS incoming(
             primary_id text, voucher_date text, pin text
           )
           JOIN vouchers v
             ON v.seller_id = $1
            AND LOWER(BTRIM(v.token)) = LOWER(BTRIM(incoming.primary_id))
            AND LOWER(BTRIM(COALESCE(
              NULLIF(BTRIM(v.voucher_date), ''),
              NULLIF(BTRIM((v.seller_metadata::jsonb)->>'voucherDate'), ''),
              ''
            ))) = LOWER(BTRIM(COALESCE(incoming.voucher_date, '')))
            AND LOWER(BTRIM(COALESCE((v.seller_metadata::jsonb)->>'pin', '')))
              = LOWER(BTRIM(COALESCE(incoming.pin, '')))`,
          [
            sellerId,
            JSON.stringify(validRows.map(({ primaryId, voucherDate, pin }) => ({
              primary_id: primaryId,
              voucher_date: voucherDate,
              pin,
            }))),
          ],
        )
      : { rows: [] };
    const existingDuplicateKeys = new Set(
      existingDuplicates.rows.map((row: { primary_id: string; voucher_date: string; pin: string }) =>
        voucherIdentity(row.primary_id, row.voucher_date, row.pin),
      ),
    );
    const seenUploadKeys = new Set<string>();

    const rowsToReject: Array<{ row: (typeof preparedRows)[number]; reason: string }> = [];
    const rowsToInsert: Array<Record<string, unknown>> = [];
    for (const row of preparedRows) {
      const {
        primaryId, voucherDate, pin, holderName, address, city, region, country, postal,
        email, phone, ip, userAgent, rawLine,
      } = row;
      if (row.reason) {
        rowsToReject.push({ row, reason: row.reason });
        continue;
      }
      const identity = voucherIdentity(primaryId, voucherDate, pin);
      if (existingDuplicateKeys.has(identity) || seenUploadKeys.has(identity)) {
        rowsToReject.push({ row, reason: "Duplicate voucher." });
        continue;
      }
      seenUploadKeys.add(identity);

      // Keep the internal and public listing identifiers independent of seller-supplied data.
      const id = `seller-${randomUUID()}`;
      const token = primaryId;
      const bin = token.replace(/\D/g, "").slice(0, 6);
      const title = `BIN ${bin || "—"}`;
      const price = Number(listingPrice.toFixed(2));
      const cardNetwork = cardNetworkFromBin(bin) ?? "Other";
      const batch = listingReference(id);
      rowsToInsert.push({
        id,
        public_id: batch,
        title,
        token,
        price,
        country_prefix: country,
        city,
        state_region: region,
        postal_code: postal,
        brand: cardNetwork,
        voucher_type: "",
        voucher_level: "",
        issuing_institution: "",
        base_batch_number: batch,
        refund_allowed: refundAllowed,
        voucher_date: voucherDate || null,
        seller_metadata: JSON.stringify({
          voucherDate,
          pin,
          holderName,
          address,
          email,
          phone,
          ip,
          userAgent,
          network: cardNetwork,
          rawLine: rawLine || undefined,
        }),
        seller_id: sellerId,
      });
    }

    if (rowsToReject.length) {
      const rejectedResult = await client.query(
        `INSERT INTO rejected_vouchers
          (id, seller_id, raw_line, reason, primary_id, voucher_date, pin, holder_name, address, city, state_region, postal, country, email, phone, ip, user_agent)
         SELECT incoming.id, $2, incoming.raw_line, incoming.reason, incoming.primary_id,
                incoming.voucher_date, incoming.pin, incoming.holder_name, incoming.address,
                incoming.city, incoming.state_region, incoming.postal, incoming.country,
                incoming.email, incoming.phone, incoming.ip, incoming.user_agent
         FROM jsonb_to_recordset($1::jsonb) AS incoming(
           id text, raw_line text, reason text, primary_id text, voucher_date text, pin text,
           holder_name text, address text, city text, state_region text, postal text, country text,
           email text, phone text, ip text, user_agent text
         )`,
        [
          JSON.stringify(rowsToReject.map(({ row, reason }) => ({
            id: `rej-${randomUUID()}`,
            raw_line: row.rawLine || row.primaryId,
            reason,
            primary_id: row.primaryId || null,
            voucher_date: row.voucherDate || null,
            pin: row.pin || null,
            holder_name: row.holderName || null,
            address: row.address || null,
            city: row.city || null,
            state_region: row.region || null,
            postal: row.postal || null,
            country: row.country || null,
            email: row.email || null,
            phone: row.phone || null,
            ip: row.ip || null,
            user_agent: row.userAgent || null,
          }))),
          sellerId,
        ],
      );
      rejected = rejectedResult.rowCount ?? rowsToReject.length;
      duplicates = rowsToReject.filter(({ reason }) => reason === "Duplicate voucher.").length;
    }

    if (rowsToInsert.length) {
      const insertedResult = await client.query(
        `INSERT INTO vouchers
          (id, public_id, title, token, price, country_prefix, city, state_region, postal_code, brand,
           voucher_type, voucher_level, issuing_institution, base_batch_number, refund_allowed,
           voucher_date, seller_metadata, status, seller_id)
         SELECT incoming.id, incoming.public_id, incoming.title, incoming.token, incoming.price,
                incoming.country_prefix, incoming.city, incoming.state_region, incoming.postal_code,
                incoming.brand, incoming.voucher_type, incoming.voucher_level, incoming.issuing_institution,
                incoming.base_batch_number, incoming.refund_allowed, incoming.voucher_date,
                incoming.seller_metadata, 'AVAILABLE', incoming.seller_id
         FROM jsonb_to_recordset($1::jsonb) AS incoming(
           id text, public_id text, title text, token text, price numeric, country_prefix text,
           city text, state_region text, postal_code text, brand text, voucher_type text,
           voucher_level text, issuing_institution text, base_batch_number text, refund_allowed boolean,
           voucher_date text, seller_metadata text, seller_id text
         )
         ON CONFLICT (id) DO NOTHING`,
        [JSON.stringify(rowsToInsert)],
      );
      inserted = insertedResult.rowCount ?? rowsToInsert.length;
    }
    await client.query("COMMIT");
    res.json({
      inserted,
      rejected,
      duplicates,
      message: `${inserted} voucher(s) listed. ${duplicates} duplicate voucher(s) and ${rejected - duplicates} other row(s) routed to Rejected Vouchers.`,
    });
  } catch (error) {
    await client.query("ROLLBACK");
    req.log.error({ err: error }, "seller bulk upload failed");
    res.status(500).json({ message: "Bulk listing could not be completed." });
  } finally {
    client.release();
  }
});

router.post("/validate-vouchers", requireMemberAuth, async (req, res) => {
  const { voucherIds } = req.body as {
    voucherIds?: unknown;
  };
  const userId = getAuthenticatedUser(req).id;
  const ids = Array.isArray(voucherIds)
    ? [...new Set(voucherIds.filter((value): value is string => typeof value === "string"))]
    : undefined;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Owned / sold vouchers still on the vouchers table
    const vouchersResult = await client.query(
      `SELECT id, COALESCE(public_id, id) AS public_id, title, token, price,
              refund_allowed, status, seller_id,
              country_prefix, city, state_region, postal_code, brand,
              voucher_type, voucher_level, issuing_institution, base_batch_number,
              voucher_date, seller_metadata
       FROM vouchers
       WHERE owner_id = $1
         AND status IN ('OWNED', 'SOLD', 'VALID', 'INVALID')
         AND NOT EXISTS (
           SELECT 1
           FROM purchased_vouchers p
           WHERE p.voucher_id = vouchers.id AND p.user_id = $1
         )
         ${ids?.length ? "AND (id = ANY($2::text[]) OR public_id = ANY($2::text[]))" : ""}
       FOR UPDATE`,
      ids?.length ? [userId, ids] : [userId],
    );

    // Purchased-voucher mirror rows that have not been checked yet
    const purchasedResult = await client.query(
      `SELECT p.voucher_id AS internal_id, p.order_id,
              COALESCE(v.public_id, p.voucher_id) AS id,
              p.title, p.token, p.price, p.refund_allowed,
              p.country_prefix, p.city, p.state_region, p.postal_code,
              p.brand, p.voucher_type, p.voucher_level, p.issuing_institution,
              p.base_batch_number, v.voucher_date, v.seller_metadata,
              v.seller_id
       FROM purchased_vouchers p
       LEFT JOIN vouchers v ON v.id = p.voucher_id
       WHERE p.user_id = $1
         AND p.validation_status IS NULL
         ${ids?.length ? "AND (p.voucher_id = ANY($2::text[]) OR v.public_id = ANY($2::text[]))" : ""}
       FOR UPDATE OF p`,
      ids?.length ? [userId, ids] : [userId],
    );

    if (!vouchersResult.rowCount && !purchasedResult.rowCount) {
      await client.query("ROLLBACK");
      res.status(409).json({ message: "These Vouchers have already been checked." });
      return;
    }

    const results: Array<{
      voucherId: string;
      status: "VALID" | "INVALID";
      refunded: boolean;
      token: string;
      details: Record<string, unknown>;
    }> = [];

    let refundTotal = 0;

    // ---------- process rows that live on the vouchers table ----------
    for (const row of vouchersResult.rows as Array<Record<string, unknown>>) {
      // Skip already-checked rows when the client re-sends them
      if (row.status === "VALID" || row.status === "INVALID") {
        continue;
      }

      const token = String(row.token ?? "");
      const price = parseMoney(String(row.price ?? "0"));
      const status = luhnIsValid(token) ? "VALID" : "INVALID";
      const refundAllowed = Boolean(row.refund_allowed);
      const refunded = status === "INVALID" && refundAllowed;

      if (refunded) {
        refundTotal = parseMoney(refundTotal + price);
      }

      await client.query(
        `UPDATE vouchers
         SET status = $1, validation_refunded = $2
         WHERE id = $3 AND owner_id = $4`,
        [status, refunded, row.id, userId],
      );

      if (status === "VALID" && row.seller_id) {
        await client.query(
          `INSERT INTO seller_ledger
             (id, seller_id, voucher_id, entry_type, amount, currency)
           SELECT $1, $2, $3, 'SALE_CREDIT', $4, 'USD'
           WHERE NOT EXISTS (
             SELECT 1 FROM seller_ledger
             WHERE seller_id = $2 AND voucher_id = $3 AND entry_type = 'SALE_CREDIT'
           )`,
          [randomUUID(), row.seller_id, row.id, price.toFixed(2)],
        );
      }

      const meta = parseSellerPrivateMetadata(row.seller_metadata);
      results.push({
        voucherId: String(row.public_id),
        status,
        refunded,
        token,
        details: buildRevealedDetails(row, token, meta),
      });
    }

    // ---------- process purchased_vouchers rows ----------
    for (const row of purchasedResult.rows as Array<Record<string, unknown>>) {
      const token = String(row.token ?? "");
      const price = parseMoney(String(row.price ?? "0"));
      const status = luhnIsValid(token) ? "VALID" : "INVALID";
      const refundAllowed = Boolean(row.refund_allowed);
      const refunded = status === "INVALID" && refundAllowed;

      if (refunded) {
        refundTotal = parseMoney(refundTotal + price);
      }

      await client.query(
        `UPDATE purchased_vouchers
         SET validation_status = $1, validation_refunded = $2
         WHERE voucher_id = $3 AND user_id = $4`,
        [status, refunded, row.internal_id, userId],
      );

      // Keep the main vouchers row in sync so the seller sees INVALID / VALID
      await client.query(
        `UPDATE vouchers
         SET status = $1, validation_refunded = $2
         WHERE id = $3`,
        [status, refunded, row.internal_id],
      );

      if (status === "VALID" && row.seller_id) {
        await client.query(
          `INSERT INTO seller_ledger
             (id, seller_id, order_id, voucher_id, entry_type, amount, currency)
           SELECT $1, $2, $3, $4, 'SALE_CREDIT', $5, 'USD'
           WHERE NOT EXISTS (
             SELECT 1 FROM seller_ledger
             WHERE seller_id = $2 AND voucher_id = $4 AND entry_type = 'SALE_CREDIT'
           )`,
          [randomUUID(), row.seller_id, row.order_id, row.internal_id, price.toFixed(2)],
        );
      }

      const meta = parseSellerPrivateMetadata(row.seller_metadata);
      results.push({
        voucherId: String(row.id),
        status,
        refunded,
        token,
        details: buildRevealedDetails(row, token, meta),
      });
    }

    // ---------- credit buyer wallet for refundable invalids ----------
    const walletResult = await client.query(
      "SELECT balance FROM wallets WHERE user_id = $1 FOR UPDATE",
      [userId],
    );
    const currentBalance = walletResult.rowCount
      ? parseMoney(walletResult.rows[0].balance)
      : 0;
    const walletBalance = parseMoney(currentBalance + refundTotal);

    if (refundTotal > 0) {
      await client.query(
        "UPDATE wallets SET balance = $1, updated_at = NOW() WHERE user_id = $2",
        [walletBalance.toFixed(2), userId],
      );
      await client.query(
        `INSERT INTO wallet_ledger
           (id, user_id, entry_type, gross_amount, fee_amount, net_amount)
         VALUES ($1, $2, 'VOUCHER_REFUND', $3, 0.00, $4)`,
        [randomUUID(), userId, refundTotal.toFixed(2), refundTotal.toFixed(2)],
      );
    }

    await client.query("COMMIT");
    res.json({ results, walletBalance });
  } catch (error) {
    await client.query("ROLLBACK");
    req.log.error({ err: error }, "voucher validation failed");
    res.status(500).json({ message: "Voucher validation could not be completed." });
  } finally {
    client.release();
  }
});

export default router;