/**
 * Deep-merge translation fragments into messages/<locale>.json.
 *
 *   node scripts/merge-messages.mjs <fragmentDir>
 *
 * The directory holds one file per locale named <anything>.<locale>.json (locale = en | id | pt | tet), each a nested
 * object using the SAME key paths as the message files. Existing keys are never overwritten: a fragment that tries to
 * redefine one is reported and skipped. A lock file keeps two concurrent merges from losing each other's work.
 */
import { closeSync, existsSync, openSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const messagesDir = join(root, "messages");
const fragmentDir = resolve(process.argv[2] ?? "");
const LOCALES = ["en", "id", "pt", "tet"];
const lockPath = join(messagesDir, ".merge.lock");

if (!process.argv[2] || !existsSync(fragmentDir)) {
  console.error("usage: node scripts/merge-messages.mjs <fragmentDir>");
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let attempt = 0; ; attempt++) {
  try {
    closeSync(openSync(lockPath, "wx"));
    break;
  } catch {
    if (attempt > 200) {
      console.error("could not take the merge lock");
      process.exit(1);
    }
    await sleep(100);
  }
}

const isObject = (v) => v && typeof v === "object" && !Array.isArray(v);
function merge(target, source, path, report) {
  for (const [key, value] of Object.entries(source)) {
    const here = path ? `${path}.${key}` : key;
    if (isObject(value)) {
      if (target[key] === undefined) target[key] = {};
      if (!isObject(target[key])) report.skipped.push(here);
      else merge(target[key], value, here, report);
    } else if (target[key] === undefined) {
      target[key] = value;
      report.added++;
    } else if (target[key] !== value) {
      report.skipped.push(here);
    }
  }
}

try {
  const files = readdirSync(fragmentDir).filter((f) => f.endsWith(".json"));
  for (const locale of LOCALES) {
    const target = join(messagesDir, `${locale}.json`);
    const messages = JSON.parse(readFileSync(target, "utf8"));
    const report = { added: 0, skipped: [] };
    for (const file of files.filter((f) => f.endsWith(`.${locale}.json`))) {
      merge(messages, JSON.parse(readFileSync(join(fragmentDir, file), "utf8")), "", report);
    }
    writeFileSync(target, `${JSON.stringify(messages, null, 2)}\n`, "utf8");
    console.log(`${locale}: ${report.added} keys added${report.skipped.length ? `, ${report.skipped.length} skipped (already defined differently): ${report.skipped.slice(0, 8).join(", ")}` : ""}`);
  }
} finally {
  unlinkSync(lockPath);
}
