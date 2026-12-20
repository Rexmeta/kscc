import { readdirSync, readFileSync } from "node:fs";

// Migrations already applied in production that share a numeric prefix.
// Never rename them: Drizzle matches applied history by journal tag.
const FROZEN_DUPLICATE_PREFIXES = new Map([
  ["0002", ["0002_multi_survey_collection", "0002_post_translation_history"]],
  ["0003", ["0003_add_consent_evidence", "0003_wechat_oauth"]],
]);

// Legacy SQL file that was never registered in the journal. Drizzle never runs it,
// so it is frozen as-is; new unregistered files are still rejected.
const FROZEN_UNREGISTERED = new Set(["0002_post_translation_history"]);

const files = readdirSync("migrations")
  .filter((name) => name.endsWith(".sql"))
  .map((name) => name.replace(/\.sql$/, ""))
  .sort();
const journal = JSON.parse(readFileSync("migrations/meta/_journal.json", "utf8"));
const tags = journal.entries.map((entry) => entry.tag);
const errors = [];

for (const file of files) {
  if (!tags.includes(file) && !FROZEN_UNREGISTERED.has(file)) errors.push(`SQL file is not registered in the journal: ${file}`);
}
for (const tag of tags) {
  if (!files.includes(tag)) errors.push(`Journal tag has no SQL file: ${tag}`);
}
if (new Set(tags).size !== tags.length) errors.push("Journal contains duplicate tags");

const byPrefix = new Map();
for (const file of files) {
  const prefix = file.slice(0, 4);
  byPrefix.set(prefix, [...(byPrefix.get(prefix) ?? []), file]);
}
for (const [prefix, group] of byPrefix) {
  if (group.length < 2) continue;
  const allowed = FROZEN_DUPLICATE_PREFIXES.get(prefix);
  if (!allowed || group.length !== allowed.length || group.some((file) => !allowed.includes(file))) {
    errors.push(`New duplicate migration prefix ${prefix}: ${group.join(", ")}`);
  }
}

if (errors.length > 0) {
  console.error(`Migration check failed:\n- ${errors.join("\n- ")}`);
  process.exit(1);
}
console.log("Migration file/journal check passed.");
