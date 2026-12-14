/**
 * Git pre-commit & CI privacy/secret guard for BNLog.
 * Usage:
 *   node tools/pre-commit-guard.mjs             # Git pre-commit (staged changes)
 *   node tools/pre-commit-guard.mjs --ci        # Full tracked repo audit (GitHub Actions / manual)
 *   node tools/pre-commit-guard.mjs --self-test # Run built-in negative & positive self-tests
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BINARY_EXT_RE = /\.(png|jpe?g|webp|gif|ico|svg|woff2?|ttf|eot|exe|zip)$/i;

const FORBIDDEN_PATH_RES = [
  { re: /(^|\/)\.secrets($|\.)/i, allow: /\.(example|sample)$/i, label: "secrets file" },
  { re: /(^|\/)\.dev\.vars($|\.)/i, allow: /\.(example|sample)$/i, label: "dev vars file" },
  { re: /(^|\/)\.env($|\.)/i, allow: /\.(example|sample)$/i, label: "env file" },
  { re: /^server\/wrangler\.toml$/i, label: "private server/wrangler.toml" },
  { re: /^server\/assets\/local\//i, label: "local-only personal assets" },
  { re: /(^|\/)(sky\.jpg|kamitsubaki\.png|trance\.png)$/i, label: "personal image asset" },
  { re: /\.(sqlite|sqlite-wal|sqlite-shm|sqlite-journal|db|pem|key|p12|pfx)$/i, label: "database or private key binary" },
  { re: /^(backups|server\/backups|server\/public|server\/\.wrangler)\//i, label: "ignored build/backup artifact" }
];

// Construct needles dynamically so the guard file itself never matches its own static checks.
const LITERAL_NEEDLES = [
  "AKfy" + "cb",
  "m3TR" + "qXWXP0M8akPSncyXuR7fjo1Ibp6yCUTtFHOT",
  "tyhn" + "dm" + "@" + "gmail.com",
  ["f1a98598", "e857", "4fdd", "ac94", "9f91a64c0ab9"].join("-"),
  ["df04be8c", "4445", "48fe", "aebb", "a963c458fdb2"].join(""),
  "img." + "ttmnzk.space",
  "i." + "postimg.cc",
  "I:" + "\\" + "BNSITE"
];

const SECRET_REGEXES = [
  { re: /ghp_[A-Za-z0-9]{20,}/, label: "GitHub classic PAT" },
  { re: /gho_[A-Za-z0-9]{20,}/, label: "GitHub OAuth token" },
  { re: /github_pat_[A-Za-z0-9_]{20,}/, label: "GitHub fine-grained PAT" },
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, label: "PEM private key" },
  { re: new RegExp("AKfy" + "cb[A-Za-z0-9_-]{16,}"), label: "Google Apps Script deployment URL/ID" }
];

function runGit(args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 50 * 1024 * 1024 });
}

function loadLocalSecretValues() {
  const p = path.join(ROOT, "server", ".secrets");
  if (!fs.existsSync(p)) return [];
  const vals = [];
  for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*[A-Z0-9_]+=(.+)$/);
    if (!m) continue;
    const val = m[1].trim();
    if (val.length >= 8) vals.push(val);
  }
  return vals;
}

export function checkForbiddenPath(relPath) {
  const norm = String(relPath || "").replace(/\\/g, "/");
  for (const rule of FORBIDDEN_PATH_RES) {
    if (rule.re.test(norm) && !(rule.allow && rule.allow.test(norm))) {
      return `Blocked forbidden path (${rule.label}): ${norm}`;
    }
  }
  return null;
}

export function scanTextForLeaks(text, label, localSecrets = []) {
  const errors = [];
  for (const secretVal of localSecrets) {
    if (text.includes(secretVal)) {
      errors.push(`Matched a live secret value from server/.secrets in ${label}`);
      break;
    }
  }
  for (const needle of LITERAL_NEEDLES) {
    if (text.includes(needle)) {
      errors.push(`Blocked sensitive/infrastructure literal (${needle.slice(0, 6)}...) in ${label}`);
    }
  }
  for (const rule of SECRET_REGEXES) {
    if (rule.re.test(text)) {
      errors.push(`Blocked potential credential (${rule.label}) in ${label}`);
    }
  }
  return errors;
}

export function auditSeedSql(schemaSql, seedSql) {
  const errors = [];
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(schemaSql);
    db.exec(seedSql);

    const badMemos = db.prepare(
      "SELECT COUNT(*) AS n FROM cards WHERE length(trim(memo)) > 0 AND memo != 'Nominated by current user'"
    ).get().n;
    if (badMemos > 0) errors.push(`seed.sql contains ${badMemos} card(s) with private memo text`);

    const badState = db.prepare(
      "SELECT COUNT(*) AS n FROM cards WHERE column_id = '__PENDING__' OR deleted_at IS NOT NULL"
    ).get().n;
    if (badState > 0) errors.push(`seed.sql contains ${badState} pending/deleted card(s)`);

    const tokRows = db.prepare("SELECT COUNT(*) AS n FROM settings WHERE key = 'osu_app_token'").get().n;
    if (tokRows > 0) errors.push("seed.sql contains osu_app_token in settings");

    const allData = db.prepare("SELECT id, data FROM cards").all();
    for (const r of allData) {
      try {
        const d = JSON.parse(r.data || "{}");
        if (d && typeof d === "object" && (d.reqBy || d.reqUid || d.reqChannel)) {
          errors.push(`seed.sql card ${r.id} contains mapper request metadata (reqBy/reqUid/reqChannel)`);
          break;
        }
      } catch {}
    }
  } finally {
    db.close();
  }
  return errors;
}

function runGuard({ ci = false } = {}) {
  const errors = [];
  const localSecrets = loadLocalSecretValues();

  const files = (ci
    ? runGit(["ls-files"])
    : runGit(["diff", "--cached", "--name-only", "--diff-filter=ACMR"])
  ).split(/\r?\n/).map(s => s.trim()).filter(Boolean);

  for (const f of files) {
    const err = checkForbiddenPath(f);
    if (err) errors.push(err);
  }

  if (ci) {
    for (const f of files) {
      if (BINARY_EXT_RE.test(f)) continue;
      const abs = path.join(ROOT, f);
      if (!fs.existsSync(abs)) continue;
      const content = fs.readFileSync(abs, "utf8");
      errors.push(...scanTextForLeaks(content, f, localSecrets));
    }
    if (files.includes("server/seed.sql")) {
      const schemaSql = fs.readFileSync(path.join(ROOT, "server", "schema.sql"), "utf8");
      const seedSql = fs.readFileSync(path.join(ROOT, "server", "seed.sql"), "utf8");
      errors.push(...auditSeedSql(schemaSql, seedSql));
    }
  } else {
    const rawDiff = runGit(["diff", "--cached", "--no-color", "-U0"]);
    const addedLines = [];
    let currentFile = "(staged diff)";
    for (const line of rawDiff.split(/\r?\n/)) {
      if (line.startsWith("+++ b/")) {
        currentFile = line.slice(6);
      } else if (line.startsWith("+") && !line.startsWith("+++")) {
        addedLines.push({ file: currentFile, line: line.slice(1) });
      }
    }
    const grouped = new Map();
    for (const item of addedLines) {
      if (!grouped.has(item.file)) grouped.set(item.file, []);
      grouped.get(item.file).push(item.line);
    }
    for (const [file, lines] of grouped) {
      errors.push(...scanTextForLeaks(lines.join("\n"), file, localSecrets));
    }

    if (files.includes("server/seed.sql")) {
      if (process.env.ALLOW_SEED_COMMIT !== "1") {
        errors.push(
          "server/seed.sql is locked against accidental commits. " +
          "Use `npm run sync:local` without --write-seed for local debugging, or set ALLOW_SEED_COMMIT=1 if updating sample data intentionally."
        );
      } else {
        const schemaSql = runGit(["show", ":server/schema.sql"]);
        const seedSql = runGit(["show", ":server/seed.sql"]);
        errors.push(...auditSeedSql(schemaSql, seedSql));
      }
    }
  }

  if (errors.length) {
    console.error(`[guard] BLOCKED (${errors.length} issue${errors.length === 1 ? "" : "s"}):`);
    for (const e of errors) console.error("  - " + e);
    process.exit(1);
  }
  console.log(`[guard] OK (${ci ? "ci" : "pre-commit"} checked ${files.length} file${files.length === 1 ? "" : "s"}, 0 leaks)`);
}

function runSelfTest() {
  const assert = (cond, msg) => { if (!cond) throw new Error("Self-test failed: " + msg); };
  assert(checkForbiddenPath("server/.secrets") !== null, "blocks server/.secrets");
  assert(checkForbiddenPath("server/.secrets.example") === null, "allows server/.secrets.example");
  assert(checkForbiddenPath("server/wrangler.toml") !== null, "blocks server/wrangler.toml");
  assert(checkForbiddenPath("server/wrangler.example.toml") === null, "allows server/wrangler.example.toml");
  assert(checkForbiddenPath("server/assets/local/bg/sky.jpg") !== null, "blocks server/assets/local");
  assert(checkForbiddenPath("server/assets/bg/sky.jpg") !== null, "blocks sky.jpg");
  assert(checkForbiddenPath("server/assets/banner/kamitsubaki.png") !== null, "blocks kamitsubaki.png");
  assert(checkForbiddenPath("server/assets/banner/trance.png") !== null, "blocks trance.png");
  assert(checkForbiddenPath("server/assets/bg/dusk.jpg") === null, "allows built-in dusk.jpg");
  assert(checkForbiddenPath(".env.production") !== null, "blocks .env.production");
  assert(checkForbiddenPath("server/dev.sqlite") !== null, "blocks dev.sqlite");

  const secretHit = scanTextForLeaks("token = my-real-secret-value-1234", "test.js", ["my-real-secret-value-1234"]);
  assert(secretHit.length > 0, "blocks matched .secrets value");
  const patHit = scanTextForLeaks("ghp_" + "A".repeat(36), "test.js", []);
  assert(patHit.length > 0, "blocks PAT regex");
  const cleanHit = scanTextForLeaks("console.log('clean');", "test.js", ["my-real-secret-value-1234"]);
  assert(cleanHit.length === 0, "allows clean text");

  const schemaSql = fs.readFileSync(path.join(ROOT, "server", "schema.sql"), "utf8");
  const dirtyMemoSql = "INSERT INTO cards (id,title,memo) VALUES ('1','t','private note');";
  assert(auditSeedSql(schemaSql, dirtyMemoSql).length > 0, "blocks private memo in seed.sql");
  const dirtyPendingSql = "INSERT INTO cards (id,title,column_id,memo) VALUES ('1','t','__PENDING__','');";
  assert(auditSeedSql(schemaSql, dirtyPendingSql).length > 0, "blocks pending card in seed.sql");
  const dirtyReqSql = `INSERT INTO cards (id,title,data,memo) VALUES ('1','t','{"reqBy":"Someone"}','');`;
  assert(auditSeedSql(schemaSql, dirtyReqSql).length > 0, "blocks reqBy metadata in seed.sql");
  const dirtyTokenSql = "INSERT INTO settings (key,value) VALUES ('osu_app_token','{\"token\":\"abc\"}');";
  assert(auditSeedSql(schemaSql, dirtyTokenSql).length > 0, "blocks osu_app_token in seed.sql");

  const realSeedSql = fs.readFileSync(path.join(ROOT, "server", "seed.sql"), "utf8");
  assert(auditSeedSql(schemaSql, realSeedSql).length === 0, "accepts current sanitized seed.sql");
  console.log("[guard] self-test passed (all negative & positive assertions OK)");
}

if (process.argv.includes("--self-test")) runSelfTest();
else runGuard({ ci: process.argv.includes("--ci") });
