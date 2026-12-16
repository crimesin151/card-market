import { pool } from "@workspace/db";
import {
  processSellerVoucherBatch,
  type SellerVoucherImportRow,
} from "../routes/vouchers";
import { logger } from "./logger";
import {
  SELLER_IMPORT_PROCESSING_BATCH_SIZE,
  SELLER_IMPORT_RETRY_LIMIT,
} from "./seller-import-constants";

let timer: NodeJS.Timeout | null = null;
let isDraining = false;

async function processOneBatch(): Promise<boolean> {
  const client = await pool.connect();
  let jobId: string | null = null;
  try {
    await client.query("BEGIN");
    const selected = await client.query(
      `SELECT id, seller_id, total_vouchers, processed_vouchers, price, refund_policy
       FROM seller_import_jobs
       WHERE status = 'PROCESSING' AND retry_after <= NOW()
       ORDER BY created_at, id
       FOR UPDATE SKIP LOCKED
       LIMIT 1`,
    );
    if (!selected.rowCount) {
      await client.query("COMMIT");
      return false;
    }
    const job = selected.rows[0] as {
      id: string;
      seller_id: string;
      total_vouchers: number;
      processed_vouchers: number;
      price: string | number;
      refund_policy: "REFUNDABLE" | "NON-REFUNDABLE";
    };
    jobId = job.id;
    const processed = Number(job.processed_vouchers);
    const total = Number(job.total_vouchers);
    const staged = await client.query(
      `SELECT sequence, row_data
       FROM seller_import_rows
       WHERE job_id = $1 AND sequence >= $2
       ORDER BY sequence
       LIMIT $3
       FOR UPDATE`,
      [job.id, processed, SELLER_IMPORT_PROCESSING_BATCH_SIZE],
    );

    if (!staged.rowCount) {
      await client.query(
        `UPDATE seller_import_jobs
         SET status = 'FAILED',
             last_error = 'The saved upload is incomplete. Contact support to resume it.',
             updated_at = NOW()
         WHERE id = $1`,
        [job.id],
      );
      await client.query("COMMIT");
      return true;
    }

    const rows = staged.rows.map((row: { row_data: SellerVoucherImportRow }) => row.row_data);
    const counts = await processSellerVoucherBatch(
      client,
      job.seller_id,
      rows,
      Number(job.price),
      job.refund_policy === "REFUNDABLE",
    );
    const nextProcessed = processed + rows.length;
    await client.query(
      `DELETE FROM seller_import_rows
       WHERE job_id = $1 AND sequence >= $2 AND sequence < $3`,
      [job.id, processed, nextProcessed],
    );
    await client.query(
      `UPDATE seller_import_jobs
       SET processed_vouchers = $2,
           failure_count = 0,
           inserted = inserted + $3,
           rejected = rejected + $4,
           duplicates = duplicates + $5,
           status = CASE WHEN $2 >= total_vouchers THEN 'COMPLETED' ELSE 'PROCESSING' END,
           retry_after = NOW(),
           last_error = NULL,
           completed_at = CASE WHEN $2 >= total_vouchers THEN NOW() ELSE NULL END,
           updated_at = NOW()
       WHERE id = $1`,
      [job.id, nextProcessed, counts.inserted, counts.rejected, counts.duplicates],
    );
    await client.query("COMMIT");
    return true;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Keep the original batch failure.
    }
    if (jobId) {
      try {
        await pool.query(
          `UPDATE seller_import_jobs
           SET failure_count = failure_count + 1,
               status = CASE WHEN failure_count + 1 >= $2 THEN 'FAILED' ELSE 'PROCESSING' END,
               retry_after = CASE WHEN failure_count + 1 >= $2
                 THEN NOW() ELSE NOW() + INTERVAL '30 seconds' END,
               last_error = CASE WHEN failure_count + 1 >= $2
                 THEN 'Background processing stopped after repeated errors. Contact support to resume it.'
                 ELSE 'Processing hit a temporary error and will retry automatically.' END,
               updated_at = NOW()
           WHERE id = $1 AND status = 'PROCESSING'`,
          [jobId, SELLER_IMPORT_RETRY_LIMIT],
        );
      } catch {
        // The periodic worker will retry once the database is available again.
      }
      logger.error({ jobId, errorType: error instanceof Error ? error.name : "UnknownError" }, "Seller import batch failed");
    }
    return false;
  } finally {
    client.release();
  }
}

async function drainQueue() {
  if (isDraining) return;
  isDraining = true;
  try {
    // Bound each event-loop turn; the next timer tick resumes the queue.
    for (let index = 0; index < 4; index += 1) {
      if (!(await processOneBatch())) break;
    }
  } finally {
    isDraining = false;
  }
}

export function startSellerImportWorker() {
  if (timer) return;
  timer = setInterval(() => void drainQueue(), 1_000);
  timer.unref();
  void drainQueue();
}