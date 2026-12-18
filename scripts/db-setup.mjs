import { readFileSync } from "node:fs";
import net from "node:net";
import pg from "pg";
import dotenv from "dotenv";
import { finishSeed } from "../lib/seed-finish.ts";
dotenv.config({ path: [".env.local", ".env"], quiet: true });

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

net.setDefaultAutoSelectFamilyAttemptTimeout(2000);
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
for (const file of ["db/schema.sql", "db/seed.sql"]) {
  await client.query(readFileSync(file, "utf8"));
  console.log(`ran ${file}`);
}
await finishSeed(client);
console.log("encrypted demo secrets and indexed documents");
await client.end();
