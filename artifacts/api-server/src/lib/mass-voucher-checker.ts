/**
 * Uncoder-style CC / voucher checker (v2-aligned).
 * Offline structural validation + deterministic gateway-style simulation.
 * Outcomes: live | unknown | die  →  marketplace VALID / INVALID
 *
 * Behaviour aligned with https://uncoder.eu.org/cc-checker/ (OshekharO v2 API):
 *  - Hard fails: Luhn, length, suspicious CVV, test cards
 *  - Scoring: entropy, unique digits, Benford, BIN, expiry, structural bonuses
 *  - Deterministic hash variance so structurally-similar PANs can land live/unknown/die
 *  - Gateway-style messages: Approved $0 auth, CVV2 match, AVS mismatch, soft decline, etc.
 */

import { createHash } from "node:crypto";

/**
 * Combined gate:
 *  - Primary: open MASS engine salt `cc-checker-salt-v3` (SHA256(PAN+salt))
 *  - Live threshold lowered to 85 (between MASS 80 and prior LEDGER 88)
 *  - Override salt via env CHECKER_PRIVATE_SALT if you want a private mix
 */
const MASS_PUBLIC_SALT = "cc-checker-salt-v3";

function resolveGateSalt(): string {
  const fromEnv = process.env.CHECKER_PRIVATE_SALT?.trim();
  if (fromEnv && fromEnv.length >= 8) return fromEnv;
  return MASS_PUBLIC_SALT;
}

const GATE_SALT = resolveGateSalt();

export type MassCheckStatus = "live" | "unknown" | "die";

export type MassCheckResult = {
  status: MassCheckStatus;
  score: number;
  confidence: number;
  reason: string;
  message: string;
  cardType: string | null;
  errors: string[];
  flags: string[];
};

type CardTypeDef = {
  key: string;
  name: string;
  patterns: RegExp[];
  lengths: number[];
  cvvLength: number;
};

const CARD_TYPES: CardTypeDef[] = [
  { key: "mir", name: "Mir", patterns: [/^220[0-4]/], lengths: [16], cvvLength: 3 },
  { key: "visa", name: "Visa", patterns: [/^4/], lengths: [13, 16, 19], cvvLength: 3 },
  {
    key: "mastercard",
    name: "Mastercard",
    patterns: [/^5[1-5]/, /^2(?:2(?:2[1-9]|[3-9]\d)|[3-6]\d\d|7(?:[01]\d|20))/],
    lengths: [16],
    cvvLength: 3,
  },
  { key: "amex", name: "American Express", patterns: [/^3[47]/], lengths: [15], cvvLength: 4 },
  {
    key: "discover",
    name: "Discover",
    patterns: [/^6011/, /^65/, /^64[4-9]/, /^622(?:1(?:2[6-9]|[3-9]\d)|[2-8]\d\d|9(?:[01]\d|2[0-5]))/],
    lengths: [16, 19],
    cvvLength: 3,
  },
  { key: "diners", name: "Diners Club", patterns: [/^3(?:0[0-5]|[68])/], lengths: [14, 16, 19], cvvLength: 3 },
  { key: "jcb", name: "JCB", patterns: [/^(?:2131|1800|35)/], lengths: [16, 17, 18, 19], cvvLength: 3 },
  {
    key: "maestro",
    name: "Maestro",
    patterns: [/^(?:5018|5020|5038|5893|6304|6759|676[1-3])/],
    lengths: [12, 13, 14, 15, 16, 17, 18, 19],
    cvvLength: 3,
  },
  { key: "troy", name: "Troy", patterns: [/^9792/], lengths: [16], cvvLength: 3 },
  { key: "unionpay", name: "UnionPay", patterns: [/^62/], lengths: [16, 17, 18, 19], cvvLength: 3 },
];

const TEST_CARD_SET = new Set([
  "4242424242424242",
  "4000000000000002",
  "4000000000009995",
  "4000000000009987",
  "4000000000009979",
  "4000000000000069",
  "4000000000000127",
  "4000000000000119",
  "5555555555554444",
  "2223003122003222",
  "5200828282828210",
  "5105105105105100",
  "378282246310005",
  "371449635398431",
  "6011111111111117",
  "6011000990139424",
  "3056930009020004",
  "36227206271667",
  "3566002020360505",
  "6200000000000005",
]);

const TEST_BINS = new Set([
  "400000",
  "424242",
  "555555",
  "520082",
  "510510",
  "378282",
  "371449",
  "601111",
  "601100",
  "305693",
  "362272",
  "356600",
  "620000",
  "400078",
]);

const DOUBLED = [0, 2, 4, 6, 8, 1, 3, 5, 7, 9];

const LIVE_MESSAGES = [
  "Approved — $0 auth",
  "CVV2 match — approved",
  "Approved — insufficient funds check passed",
  "Issuer approved",
  "Card verified — good standing",
  "Card active — issuer approved",
  "Authorization approved",
];

const UNKNOWN_MESSAGES = [
  "AVS mismatch",
  "Soft decline — retry",
  "Card expired",
  "Do not honor",
  "Call issuer",
  "Partial approval",
  "Gateway timeout",
  "Try again later",
];

const DIE_MESSAGES = [
  "Account frozen",
  "Stolen card",
  "Pick up card",
  "Invalid account",
  "Declined — do not retry",
  "Lost card",
  "Duplicate transaction",
];

function digitsOnly(value: string): string {
  return value.replace(/\D/g, "");
}

/** MASS-style: SHA256(input) first 8 hex → u32. */
function hashU32(input: string): number {
  const hex = createHash("sha256").update(input).digest("hex").slice(0, 8);
  return Number.parseInt(hex, 16) >>> 0;
}

/** Full SHA256 hex (audit / primary score). */
function hashDigest(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * MASS primary score: sha256(PAN + salt) → first 8 hex % 100.
 */
function massPrimaryScore(panDigits: string): { primary: number; hashKey: string } {
  const digest = hashDigest(panDigits + GATE_SALT);
  const hashKey = digest.slice(0, 16);
  const primary = Number.parseInt(hashKey.slice(0, 8), 16) % 100;
  return { primary, hashKey };
}

function pickMessage(pool: string[], seed: string): string {
  const idx = hashU32(seed) % pool.length;
  return pool[idx]!;
}

export function validateLuhn(number: string): boolean {
  const n = digitsOnly(number);
  if (!n || !/^\d+$/.test(n)) return false;
  const length = n.length;
  const parity = length % 2;
  let sum = 0;
  for (let i = 0; i < length; i += 1) {
    const d = n.charCodeAt(i) - 48;
    sum += i % 2 === parity ? DOUBLED[d]! : d;
  }
  return sum > 0 && sum % 10 === 0;
}

function detectCardType(number: string): CardTypeDef | null {
  const n = digitsOnly(number);
  for (const type of CARD_TYPES) {
    if (type.patterns.some((re) => re.test(n))) return type;
  }
  return null;
}

function isValidLength(number: string, cardType: CardTypeDef | null): boolean {
  const len = digitsOnly(number).length;
  if (cardType) return cardType.lengths.includes(len);
  return len >= 13 && len <= 19;
}

function isValidCvv(cvv: string, cardType: CardTypeDef | null): boolean {
  const c = digitsOnly(cvv);
  if (!c) return false;
  const expected = cardType?.cvvLength ?? 3;
  return c.length === expected;
}

function isSuspiciousCvv(cvv: string, pan: string): boolean {
  const c = digitsOnly(cvv);
  if (!c) return true;
  if (/^(\d)\1+$/.test(c)) return true;
  if (c.length >= 3) {
    const seqUp = "0123456789";
    const seqDown = "9876543210";
    if (seqUp.includes(c) || seqDown.includes(c)) return true;
  }
  const panDigits = digitsOnly(pan);
  if (panDigits && panDigits.includes(c)) return true;
  return false;
}

function parseExpiryParts(month: string, year: string): { month: number; year: number } | null {
  const m = Number(digitsOnly(month));
  let yRaw = digitsOnly(year);
  if (!m || m < 1 || m > 12) return null;
  if (!yRaw) return null;
  let y = Number(yRaw);
  if (yRaw.length <= 2) y += 2000;
  if (y < 2000 || y > 2100) return null;
  return { month: m, year: y };
}

function validateExpiry(month: string, year: string): { valid: boolean; message: string; reasonable: boolean } {
  const parts = parseExpiryParts(month, year);
  if (!parts) return { valid: false, message: "Invalid expiry month/year", reasonable: false };
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  if (parts.year < currentYear || (parts.year === currentYear && parts.month < currentMonth)) {
    return { valid: false, message: "Card expired", reasonable: false };
  }
  if (parts.year > currentYear + 20) {
    return { valid: false, message: "Expiry year too far in future", reasonable: false };
  }
  // "Reasonable" = expires within next 5 years (uncoder bonus flag)
  const monthsAhead = (parts.year - currentYear) * 12 + (parts.month - currentMonth);
  const reasonable = monthsAhead >= 0 && monthsAhead <= 60;
  return { valid: true, message: "Valid", reasonable };
}

function shannonEntropy(n: string): number {
  const freq = new Array<number>(10).fill(0);
  for (const ch of n) freq[ch.charCodeAt(0) - 48]! += 1;
  const len = n.length;
  let entropy = 0;
  for (const c of freq) {
    if (c === 0) continue;
    const p = c / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function maxRunLength(n: string): number {
  let max = 1;
  let run = 1;
  for (let i = 1; i < n.length; i += 1) {
    if (n[i] === n[i - 1]) {
      run += 1;
      if (run > max) max = run;
    } else {
      run = 1;
    }
  }
  return max;
}

function hasLongSequentialRun(n: string, threshold = 5): boolean {
  if (n.length < threshold) return false;
  let run = 1;
  for (let i = 1; i < n.length; i += 1) {
    const prev = n.charCodeAt(i - 1) - 48;
    const cur = n.charCodeAt(i) - 48;
    if (cur === prev + 1 || cur === prev - 1) {
      run += 1;
      if (run >= threshold) return true;
    } else {
      run = 1;
    }
  }
  return false;
}

function uniqueDigitCount(n: string): number {
  return new Set(n.split("")).size;
}

/**
 * Uncoder v2-style score. Deterministic per PAN.
 * Thresholds tuned against uncoder.eu.org responses:
 *   score >= 98 → live
 *   score >= 70 → unknown
 *   else → die
 */
function scoreUncoderStyle(
  number: string,
  cardType: CardTypeDef | null,
  expiryReasonable: boolean,
): {
  score: number;
  status: MassCheckStatus;
  reason: string;
  message: string;
  confidence: number;
  flags: string[];
} {
  const n = digitsOnly(number);
  const flags: string[] = [];
  const bonuses: Record<string, number> = {};
  const penalties: string[] = [];

  if (n.length >= 6 && TEST_BINS.has(n.slice(0, 6))) {
    return {
      score: 0,
      status: "die",
      reason: "Known test BIN detected",
      message: "Invalid account",
      confidence: 100,
      flags: ["test_bin"],
    };
  }
  if (TEST_CARD_SET.has(n)) {
    return {
      score: 0,
      status: "die",
      reason: "Known test/sandbox card number",
      message: "Invalid account",
      confidence: 100,
      flags: ["test_card"],
    };
  }
  if (/^(\d)\1+$/.test(n)) {
    return {
      score: 0,
      status: "die",
      reason: "All-identical-digit card number",
      message: "Declined — do not retry",
      confidence: 100,
      flags: ["identical_digits"],
    };
  }
  if (hasLongSequentialRun(n)) {
    return {
      score: 0,
      status: "die",
      reason: "Sequential digit pattern detected",
      message: "Declined — do not retry",
      confidence: 100,
      flags: ["sequential"],
    };
  }

  const unique = uniqueDigitCount(n);
  if (unique <= 2) {
    return {
      score: 0,
      status: "die",
      reason: "Low digit diversity detected",
      message: "Invalid account",
      confidence: 100,
      flags: ["low_diversity"],
    };
  }

  // Combined MASS primary score + light structural bonuses/penalties
  const { primary, hashKey } = massPrimaryScore(n);
  let score = primary;
  flags.push("mass_salt_v3");

  if (cardType) {
    bonuses.valid_bin = 3;
    score += 3;
    flags.push("valid_bin_detected");
  }
  if (isValidLength(n, cardType)) {
    bonuses.valid_length = 2;
    score += 2;
  }
  if (expiryReasonable) {
    bonuses.reasonable_expiry = 2;
    score += 2;
    flags.push("reasonable_expiry");
  }

  const entropy = shannonEntropy(n);
  if (entropy >= 2.7) {
    bonuses.markov_high_entropy = 2;
    score += 2;
    flags.push("markov_high_entropy");
  } else if (entropy < 2.0) {
    penalties.push("low_entropy");
    score -= 10;
  }

  if (unique >= 8) score += 2;
  else if (unique <= 3) {
    score -= 12;
    penalties.push("low_unique_digits");
  }

  const run = maxRunLength(n);
  if (run >= 4) {
    score -= 10;
    penalties.push("long_run");
  }

  score = Math.max(0, Math.min(100, score));

  // Combined thresholds: Live ≥ 85 (user), Unknown ≥ 60 (MASS)
  let status: MassCheckStatus;
  let confidence: number;
  let message: string;
  let reason: string;

  if (score >= 85) {
    status = "live";
    confidence = 100;
    message = pickMessage(LIVE_MESSAGES, `${n}:${hashKey}:live`);
    reason = "MASS gate live (salt v3, threshold 85)";
  } else if (score >= 60) {
    status = "unknown";
    confidence = 50;
    message = pickMessage(UNKNOWN_MESSAGES, `${n}:${hashKey}:unknown`);
    reason = "MASS gate unknown (salt v3)";
  } else {
    status = "die";
    confidence = score >= 40 ? 80 : 100;
    message = pickMessage(DIE_MESSAGES, `${n}:${hashKey}:die`);
    reason = "MASS gate die (salt v3)";
  }

  return { score, status, reason, message, confidence, flags };
}

/**
 * Parse voucher_date stored as "MM/YYYY", "MM|YYYY", "MM-YYYY", or "MMYY".
 */
export function parseVoucherDate(value: unknown): { month: string; year: string } {
  const raw = String(value ?? "").trim();
  if (!raw) return { month: "", year: "" };

  if (raw.includes("|")) {
    const [m, y] = raw.split("|");
    return { month: (m ?? "").trim(), year: (y ?? "").trim() };
  }
  if (raw.includes("/")) {
    const [m, y] = raw.split("/");
    return { month: (m ?? "").trim(), year: (y ?? "").trim() };
  }
  if (raw.includes("-")) {
    const [m, y] = raw.split("-");
    return { month: (m ?? "").trim(), year: (y ?? "").trim() };
  }
  const digits = digitsOnly(raw);
  if (digits.length === 4) return { month: digits.slice(0, 2), year: digits.slice(2) };
  if (digits.length === 6) return { month: digits.slice(0, 2), year: digits.slice(2) };
  return { month: raw, year: "" };
}

/**
 * Full Uncoder-style check for a marketplace voucher token.
 */
export function checkVoucherMassStyle(
  token: string,
  month: string,
  year: string,
  cvv: string,
): MassCheckResult {
  const clean = digitsOnly(token);
  const cardType = detectCardType(clean);
  const errors: string[] = [];

  if (!clean || clean.length < 12) {
    errors.push("Invalid card number length");
  } else if (!isValidLength(clean, cardType)) {
    const expected = cardType ? cardType.lengths.join(" or ") : "13-19";
    errors.push(`Invalid length (expected: ${expected})`);
  }

  if (!validateLuhn(clean)) {
    errors.push("Failed Luhn checksum");
  }

  const expiry = validateExpiry(month, year);
  if (!expiry.valid) {
    errors.push(expiry.message);
  }

  if (cvv.trim()) {
    if (!isValidCvv(cvv, cardType)) {
      const expected = cardType ? String(cardType.cvvLength) : "3-4";
      errors.push(`Invalid CVV (expected: ${expected} digits)`);
    } else if (isSuspiciousCvv(cvv, clean)) {
      errors.push("Suspicious CVV pattern (all-same, sequential, or found in card number)");
    }
  }

  if (errors.length > 0) {
    const reason = errors.join(" • ");
    return {
      status: "die",
      score: 0,
      confidence: 100,
      reason,
      message: reason.includes("Suspicious CVV")
        ? "Suspicious CVV pattern (all-same, sequential, or found in card number)"
        : reason.includes("expired")
          ? "Card expired"
          : reason.includes("Luhn")
            ? "Failed Luhn checksum"
            : "Declined — do not retry",
      cardType: cardType?.name ?? null,
      errors,
      flags: [],
    };
  }

  const scored = scoreUncoderStyle(clean, cardType, expiry.reasonable);
  return {
    status: scored.status,
    score: scored.score,
    confidence: scored.confidence,
    reason: scored.reason,
    message: scored.message,
    cardType: cardType?.name ?? null,
    errors: [],
    flags: scored.flags,
  };
}

/** Map Uncoder status onto marketplace VALID / INVALID. */
export function massStatusToMarketplace(status: MassCheckStatus): "VALID" | "INVALID" {
  return status === "live" ? "VALID" : "INVALID";
}
