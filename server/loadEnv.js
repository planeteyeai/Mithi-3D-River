/**
 * Load local env for the history API.
 * Priority: process env → server/.env → repo-root .env
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

// Root .env may point at Render + PGSSLMODE=require. Prefer server/.env for local
// Docker so localhost Postgres is not forced onto TLS.
const candidates = [
  path.join(root, ".env"),
  path.join(__dirname, ".env"),
];

for (const file of candidates) {
  if (!fs.existsSync(file)) continue;
  // Later files win — server/.env overrides root for local DATABASE_URL / PGSSLMODE.
  dotenv.config({ path: file, override: true });
  console.info(`[env] loaded ${path.relative(root, file)}`);
}
