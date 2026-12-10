/**
 * Mithi full-stack host (Render) + local history API.
 *
 *   GET  /api/health
 *   GET/POST /api/history/*
 *   /jalnetra-api/*  → JalNetra Railway
 *   /rivereye-api/*  → RiverEye Railway
 *   /*               → Vite dist SPA (when built)
 */
import "./loadEnv.js";
import express from "express";
import cors from "cors";
import compression from "compression";
import { ensureSchema, healthCheck, pool, dbConfigured } from "./db.js";
import { historyRouter } from "./routes/history.js";
import { startLiveRefreshSchedule } from "./liveRefresh.js";
import { floodRouter } from "./routes/flood.js";
import { siltRouter } from "./routes/silt.js";
import { startSiltSchedule } from "./siltStore.js";
import { mountProxies, mountSpa } from "./spaAndProxies.js";
import { handleRainfallApi } from "../scripts/rainfallApiMiddleware.mjs";

// Render injects PORT — always prefer it over local HISTORY_API_PORT.
const PORT = Number(
  process.env.PORT || process.env.HISTORY_API_PORT || 5181,
);
const HOST = process.env.HOST || "0.0.0.0";

const app = express();
// Skip proxies (they stream their own encoding); gzip the big JSON payloads from Postgres.
app.use(compression({
  threshold: 1024,
  filter: (req, res) =>
    !/^\/(jalnetra|rivereye|naditwin)-api|^\/osm-overpass/.test(req.path) && compression.filter(req, res),
}));
app.use(cors({ origin: true }));
app.use(express.json({ limit: "25mb" }));

/** Soft request budget — avoid hung clients holding pool connections. */
app.use((req, res, next) => {
  // Proxied satellite jobs need a longer budget than history reads.
  const isProxy =
    req.path.startsWith("/jalnetra-api") ||
    req.path.startsWith("/rivereye-api");
  const ms = isProxy
    ? Number(process.env.PROXY_REQUEST_TIMEOUT_MS) || 600_000
    : Number(process.env.HISTORY_REQUEST_TIMEOUT_MS) || 25_000;
  res.setTimeout(ms, () => {
    if (!res.headersSent) {
      res.status(504).json({ ok: false, error: "request_timeout" });
    }
  });
  next();
});

app.use(async (req, res, next) => {
  const url = new URL(req.originalUrl || req.url || "/", "http://localhost");
  if (!(await handleRainfallApi(req, res, url.pathname))) next();
});

app.get("/api/health", async (_req, res) => {
  // Always 200 when the process is up so Render Docker healthchecks stay green
  // even if Postgres is still linking / waking.
  let db = false;
  let dbError = null;
  if (!dbConfigured || !pool) {
    dbError = "DATABASE_URL_missing_or_localhost";
  } else {
    try {
      db = !!(await healthCheck());
    } catch (err) {
      dbError = err.message;
    }
  }
  res.json({
    ok: true,
    service: "mithi-river",
    db,
    dbConfigured,
    dbError,
    pool: pool
      ? {
          total: pool.totalCount,
          idle: pool.idleCount,
          waiting: pool.waitingCount,
        }
      : null,
    spa: process.env.SERVE_SPA !== "0",
    port: PORT,
  });
});

// Short-circuit history when DB is not wired (avoids ECONNREFUSED spam on Render).
app.use("/api/history", (req, res, next) => {
  if (!dbConfigured || !pool) {
    return res.status(503).json({
      ok: false,
      error: "database_not_configured",
      hint: "Set DATABASE_URL to your Render Postgres connection string (not localhost:5433).",
    });
  }
  next();
});

app.use("/api/history", historyRouter);

app.use("/api/flood-store", (req, res, next) => {
  if (!dbConfigured || !pool) {
    return res.status(503).json({ ok: false, error: "database_not_configured" });
  }
  next();
});
app.use("/api/flood-store", floodRouter);

app.use("/api/silt-store", (req, res, next) => {
  if (!dbConfigured || !pool) return res.status(503).json({ ok: false, error: "database_not_configured" });
  next();
});
app.use("/api/silt-store", siltRouter);

mountProxies(app);

const spaOn = process.env.SERVE_SPA !== "0";
if (spaOn) mountSpa(app);

async function main() {
  try {
    await ensureSchema();
  } catch (err) {
    // SPA + proxies still boot; history endpoints fail until DB is reachable.
    console.warn("[mithi] DB schema deferred:", err.message);
  }
  app.listen(PORT, HOST, () => {
    console.info(`[mithi] listening on http://${HOST}:${PORT}`);
    startLiveRefreshSchedule();
    startSiltSchedule();
  });
}

main().catch((err) => {
  console.error("[mithi] boot failed", err);
  process.exit(1);
});

process.on("SIGINT", async () => {
  await pool.end().catch(() => {});
  process.exit(0);
});
