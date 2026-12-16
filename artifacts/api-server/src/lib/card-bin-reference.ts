import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { pool } from "@workspace/db";
import { logger } from "./logger";

const DATASET_VERSION = "techbuddie-binlist-data-2026-09-03-funding-normalized";
const BATCH_SIZE = 1000;

export type CardBinReference = {
  network: string;
  fundingType: string;
  cardTier: string;
  issuingBank: string;
  countryCode: string;
  countryName: string;
};

type CsvRow = {
  bin: string;
  brand: string;
  type: string;
  category: string;
  issuer: string;
  alpha2: string;
  country: string;
  source: string;
  seen: string;
};

const cache = new Map<string, CardBinReference | null>();

function parseCsvLine(line: string): string[] {
  const values: string[] = [];
  let value = "";
  let quoted = false;

  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    const nextCharacter = line[index + 1];

    if (character === '"' && quoted && nextCharacter === '"') {
      value += '"';
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (character === "," && !quoted) {
      values.push(value);
      value = "";
    } else {
      value += character;
    }
  }

  values.push(value);
  return values;
}

function normalizeFundingType(value: string) {
  const funding = value.trim().toUpperCase();
  if (funding.includes("PREPAID")) return "PREPAID";
  if (funding.includes("DEBIT")) return "DEBIT";
  if (funding.includes("CREDIT") || funding.includes("CHARGE")) return "CREDIT";
  return "";
}

function csvRow(values: string[]): CsvRow | null {
  const [bin, brand, type, category, issuer, , , alpha2, , country, source, seen] = values;
  if (!/^\d{6}$/.test(bin ?? "")) return null;
  return {
    bin,
    brand: brand?.trim() ?? "",
    type: normalizeFundingType(type ?? ""),
    category: category?.trim() ?? "",
    issuer: issuer?.trim() ?? "",
    alpha2: alpha2?.trim() ?? "",
    country: country?.trim() ?? "",
    source: source?.trim() ?? "",
    seen: seen?.trim() ?? "",
  };
}

async function datasetAlreadyImported() {
  const result = await pool.query<{ count: string; dataset_version: string | null }>(`
    SELECT
      (SELECT count(*)::text FROM card_bin_reference) AS count,
      (SELECT dataset_version FROM card_bin_reference_meta WHERE dataset_key = 'default') AS dataset_version
  `);
  return Number(result.rows[0]?.count ?? 0) > 0
    && result.rows[0]?.dataset_version === DATASET_VERSION;
}

type DbClient = Pick<typeof pool, "query">;

async function insertBatch(client: DbClient, rows: CsvRow[]) {
  if (rows.length === 0) return;
  const parameters: string[] = [];
  const values = rows.map((row, rowIndex) => {
    const offset = rowIndex * 9;
    parameters.push(
      row.bin,
      row.brand,
      row.type,
      row.category,
      row.issuer,
      row.alpha2,
      row.country,
      row.source,
      row.seen,
    );
    return `(${Array.from({ length: 9 }, (_, index) => `$${offset + index + 1}`).join(", ")})`;
  });

  await client.query(
    `INSERT INTO card_bin_reference
      (bin, network, funding_type, card_tier, issuing_bank, country_code, country_name, source, seen)
     VALUES ${values.join(", ")}
     ON CONFLICT (bin) DO UPDATE SET
       network = EXCLUDED.network,
       funding_type = EXCLUDED.funding_type,
       card_tier = EXCLUDED.card_tier,
       issuing_bank = EXCLUDED.issuing_bank,
       country_code = EXCLUDED.country_code,
       country_name = EXCLUDED.country_name,
       source = EXCLUDED.source,
       seen = EXCLUDED.seen`,
    parameters,
  );
}

export async function ensureCardBinReference(): Promise<void> {
  if (await datasetAlreadyImported()) {
    logger.info("Card BIN reference dataset already loaded");
    return;
  }

  const client = await pool.connect();
  let imported = 0;
  try {
    await client.query("BEGIN");
    await client.query("TRUNCATE TABLE card_bin_reference");

    const source = new URL("./db/bins.csv", import.meta.url);
    const input = createInterface({
      input: createReadStream(source, { encoding: "utf8" }),
      crlfDelay: Infinity,
    });
    let header = true;
    let batch: CsvRow[] = [];

    for await (const line of input) {
      if (header) {
        header = false;
        continue;
      }
      const row = csvRow(parseCsvLine(line));
      if (!row) continue;
      batch.push(row);
      if (batch.length >= BATCH_SIZE) {
        await insertBatch(client, batch);
        imported += batch.length;
        batch = [];
      }
    }
    await insertBatch(client, batch);
    imported += batch.length;

    await client.query(
      `INSERT INTO card_bin_reference_meta (dataset_key, dataset_version)
       VALUES ('default', $1)
       ON CONFLICT (dataset_key) DO UPDATE
       SET dataset_version = EXCLUDED.dataset_version, imported_at = now()`,
      [DATASET_VERSION],
    );
    await client.query("COMMIT");
    cache.clear();
    logger.info({ imported, datasetVersion: DATASET_VERSION }, "Card BIN reference dataset loaded");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function lookupCardBin(bin: string): Promise<CardBinReference | null> {
  const normalized = bin.replace(/\D/g, "").slice(0, 6);
  if (!/^\d{6}$/.test(normalized)) return null;
  if (cache.has(normalized)) return cache.get(normalized) ?? null;

  const result = await pool.query<CardBinReference>(
    `SELECT
       network,
       funding_type AS "fundingType",
       card_tier AS "cardTier",
       issuing_bank AS "issuingBank",
       country_code AS "countryCode",
       country_name AS "countryName"
     FROM card_bin_reference
     WHERE bin = $1`,
    [normalized],
  );
  const value = result.rows[0] ?? null;
  cache.set(normalized, value);
  return value;
}