import app from "./app";
import { pool } from "@workspace/db";
import { logger } from "./lib/logger";
import { ensureCardBinReference } from "./lib/card-bin-reference";
import { ensureAppSchema } from "./lib/schema-bootstrap";
import { startSellerImportWorker } from "./lib/seller-import-worker";

async function backfillSellerPublicIds(): Promise<void> {
  const result = await pool.query(
    `UPDATE vouchers
     SET public_id = 'SL-' || upper(substr(md5(id || random()::text), 1, 12))
     WHERE seller_id IS NOT NULL AND public_id IS NULL`,
  );
  if (result.rowCount) {
    logger.info({ updated: result.rowCount }, "Seller public IDs backfilled");
  }
}

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

async function startServer(): Promise<void> {
  try {
    await ensureAppSchema();
    await backfillSellerPublicIds();
    await ensureCardBinReference();
    startSellerImportWorker();
    app.listen(port, (err) => {
      if (err) {
        logger.error({ err }, "Error listening on port");
        process.exit(1);
      }

      logger.info({ port }, "Server listening");
    });
  } catch (error) {
    logger.error({ err: error }, "Failed to initialize coupon listings");
    process.exit(1);
  }
}

void startServer();
