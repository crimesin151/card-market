import express, { type Express, type NextFunction, type Request, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { requireSameOrigin } from "./middlewares/auth-session";

const app: Express = express();
app.set("trust proxy", 1);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
// Large seller imports arrive as bounded JSON batches (up to 10,000 vouchers each).
app.use(express.json({ limit: "32mb" }));
app.use(express.urlencoded({ extended: true }));
app.use("/api", requireSameOrigin);
app.use("/api", router);

app.use("/api", (error: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  if (typeof error === "object" && error !== null && "type" in error && error.type === "entity.too.large") {
    res.status(413).json({ message: "This voucher batch exceeded the 32 MB request limit. The seller app will retry it in smaller batches." });
    return;
  }
  logger.error({ err: error }, "API request failed");
  res.status(500).json({ message: "The API request could not be completed." });
});

// Serve the Vite production build from the same origin so cookie auth keeps working.
const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const publicDirCandidates = [
  path.resolve(moduleDir, "../../card-marketplace/dist/public"),
  path.resolve(process.cwd(), "../card-marketplace/dist/public"),
  path.resolve(process.cwd(), "artifacts/card-marketplace/dist/public"),
];
const publicDir = publicDirCandidates.find((dir) => fs.existsSync(path.join(dir, "index.html")));

if (publicDir) {
  app.use(express.static(publicDir, { index: false, maxAge: "1d" }));
  app.get("/{*splat}", (req, res, next) => {
    if (req.path.startsWith("/api")) {
      next();
      return;
    }
    res.sendFile(path.join(publicDir, "index.html"), (err) => {
      if (err) next(err);
    });
  });
} else {
  logger.warn(
    { tried: publicDirCandidates },
    "Frontend build not found; API-only mode. Run the card-marketplace build first.",
  );
}

export default app;
