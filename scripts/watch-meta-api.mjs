// Meta API changelog watcher — run monthly by .github/workflows/meta-api-watch.yml.
// All sources go through Playwright: Meta's edge blocks plain fetches
// (verified — curl gets 400, a real browser gets 200).
//   graph-api        — Graph/Marketing versions table (JS-rendered)
//   threads          — Threads API changelog (dated entries)
//   instagram-platform — Instagram Platform changelog (dated entries, best-effort)
// Compares against .github/meta-api-watch.state.json; writes changed=true to
// $GITHUB_OUTPUT and a report to $GITHUB_STEP_SUMMARY. A source that can't be
// fetched is reported "unreachable" — never treated as a change.

import { chromium } from "playwright";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, appendFileSync } from "node:fs";

const STATE_PATH = process.env.STATE_PATH ?? ".github/meta-api-watch.state.json";
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MONTHS =
  "January|February|March|April|May|June|July|August|September|October|November|December";
const DATE_RE = new RegExp(`\\b(?:${MONTHS}) \\d{1,2}, ?\\d{4}\\b`, "g");

const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);

async function pageText(browser, url, { scroll = false } = {}) {
  const page = await browser.newPage({ userAgent: UA });
  try {
    const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
    if (!res || !res.ok()) throw new Error(`HTTP ${res?.status()}`);
    await page.waitForTimeout(2500);
    if (scroll) {
      for (let i = 0; i < 5; i++) {
        await page.mouse.wheel(0, 3000);
        await page.waitForTimeout(400);
      }
    }
    return await page.evaluate(() => document.body.innerText);
  } finally {
    await page.close();
  }
}

async function watchGraphVersions(browser) {
  const url = "https://developers.facebook.com/docs/graph-api/changelog/versions/";
  try {
    const text = await pageText(browser, url, { scroll: true });
    // Rows look like:  v26.0 \n July 29, 2026 \n TBD   (note: Meta sometimes
    // writes "July 29,2028" without a space — hence `, ?` in the regexes)
    const rowRe = new RegExp(
      `\\b(v\\d+\\.\\d+)\\s*\\n\\s*((?:${MONTHS}) \\d{1,2}, ?\\d{4})\\s*\\n\\s*((?:${MONTHS}) \\d{1,2}, ?\\d{4}|TBD)`,
      "g"
    );
    const rows = [...text.matchAll(rowRe)].map((m) => ({
      version: m[1],
      released: m[2],
      until: m[3],
    }));
    if (!rows.length) return { name: "graph-api", status: "parse-empty" };
    const latest = rows[0];
    return {
      name: "graph-api",
      status: "ok",
      latest_version: latest.version,
      latest_released: latest.released,
      latest_until: latest.until,
      versions_seen: rows.length,
      table_hash: sha(rows.map((r) => `${r.version}|${r.released}|${r.until}`).join(";")),
      top5: rows.slice(0, 5),
    };
  } catch (e) {
    return { name: "graph-api", status: `unreachable (${e.message})` };
  }
}

async function watchDatedChangelog(browser, name, url) {
  try {
    const text = await pageText(browser, url);
    const dates = text.match(DATE_RE) ?? [];
    if (!dates.length) return { name, status: "empty" };
    const unique = [...new Set(dates)].sort((a, b) => new Date(b) - new Date(a));
    return {
      name,
      status: "ok",
      latest_date: unique[0],
      entries_seen: dates.length,
      fingerprint: sha(unique.join("|") + "#" + dates.length),
    };
  } catch (e) {
    return { name, status: `unreachable (${e.message})` };
  }
}

const state = existsSync(STATE_PATH)
  ? JSON.parse(readFileSync(STATE_PATH, "utf8"))
  : null;

const browser = await chromium.launch({ headless: true });
let results;
try {
  results = [
    await watchGraphVersions(browser),
    await watchDatedChangelog(
      browser,
      "threads",
      "https://developers.facebook.com/documentation/threads/changelog"
    ),
    await watchDatedChangelog(
      browser,
      "instagram-platform",
      "https://developers.facebook.com/documentation/instagram-platform/changelog"
    ),
  ];
} finally {
  await browser.close();
}

const report = { checked_at: new Date().toISOString(), sources: results };
const summary = results
  .map((r) =>
    r.status === "ok"
      ? `- **${r.name}**: ${r.latest_version ?? r.latest_date} (released ${r.latest_released ?? r.latest_date})${r.latest_until ? `, until ${r.latest_until}` : ""}`
      : `- **${r.name}**: ${r.status}`
  )
  .join("\n");

let changed = false;
let seed = false;
if (state) {
  const diffs = [];
  for (const r of results) {
    if (r.status !== "ok") continue;
    const prev = state[r.name];
    if (!prev) {
      diffs.push(`${r.name}: first tracked reading`);
      changed = true;
      continue;
    }
    const now =
      r.name === "graph-api"
        ? `${r.latest_version}|${r.table_hash}`
        : `${r.latest_date}|${r.fingerprint}`;
    const was =
      r.name === "graph-api"
        ? `${prev.latest_version}|${prev.table_hash}`
        : `${prev.latest_date}|${prev.fingerprint}`;
    if (now !== was) {
      changed = true;
      diffs.push(
        `${r.name}: ${prev.latest_version ?? prev.latest_date} → ${r.latest_version ?? r.latest_date}`
      );
    }
  }
  report.diffs = diffs;
} else {
  report.note = "state file absent — seeding baseline, no issue will be opened";
  seed = true;
}

// Next state for the workflow to commit back.
const nextState = {};
for (const r of results) {
  if (r.status !== "ok") continue;
  nextState[r.name] =
    r.name === "graph-api"
      ? {
          latest_version: r.latest_version,
          latest_released: r.latest_released,
          latest_until: r.latest_until,
          table_hash: r.table_hash,
        }
      : { latest_date: r.latest_date, fingerprint: r.fingerprint };
}
writeFileSync("/tmp/meta-api-watch-next-state.json", JSON.stringify(nextState, null, 2));

const out =
  `## Meta API watch\n\n${summary}\n\n` +
  (changed
    ? `**Changed:** ${report.diffs.join("; ")}\n`
    : state
      ? "No changes since last run.\n"
      : "Baseline seeded — issues start on the next change.\n");
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, out);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\nseed=${seed}\n`);
console.log(JSON.stringify(report, null, 2));
