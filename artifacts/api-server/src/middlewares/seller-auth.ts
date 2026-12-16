import type { Request } from "express";
import type { RequestHandler } from "express";
import { pool } from "@workspace/db";
import { getAuthenticatedUser, requireSellerAuth } from "./auth-session";

export { requireSellerAuth };

export function getSellerId(req: Request): string {
  return getAuthenticatedUser(req).id;
}

export function getSellerEmail(req: Request): string {
  return getAuthenticatedUser(req).email;
}

export const requireSellerPostingAccess: RequestHandler = async (req, res, next) => {
  try {
    const sellerId = getAuthenticatedUser(req).id;
    const result = await pool.query(
      "SELECT posting_restricted FROM seller_profiles WHERE seller_id = $1",
      [sellerId],
    );
    if (Boolean(result.rows[0]?.posting_restricted)) {
      res.status(403).json({ message: "Your seller account is currently restricted from posting new listings. Contact marketplace support for review." });
      return;
    }
    next();
  } catch (error) {
    req.log.error({ err: error }, "seller posting permission lookup failed");
    res.status(503).json({ message: "Seller posting access could not be verified." });
  }
};