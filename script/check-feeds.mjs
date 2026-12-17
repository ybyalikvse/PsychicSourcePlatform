#!/usr/bin/env node
/**
 * Verifies the public horoscope feeds the way psychicsource.com's nightly job
 * consumes them, and fails loudly when the answer is wrong.
 *
 * This exists because both real outages returned HTTP 200 with valid XML:
 *   - the +3 day simply had not been generated yet, so the pull 404'd
 *   - a stale CDN copy served a previous day's feed under the wrong pubDate
 * Neither is an exception, so error tracking would not have caught either one.
 * The check that catches both is asserting the feed's own pubDate equals the
 * date we asked for.
 *
 * The assertions themselves live in feed-check-lib.mjs, which the Vercel
 * cron (server/api-entries/cron-feed-check.ts) also runs. Deliberately
 * dependency-free (node's global fetch) so CI needs no install, and
 * deliberately does NOT cache-bust: we want to see exactly what a consumer
 * sees, stale edge copies included.
 *
 * Covers daily (five offsets), weekly, monthly and yearly for every
 * configured site. English only since Spanish was retired.
 *
 * Usage:  node script/check-feeds.mjs [--self-test]
 * Env:    APP_URL (default: production), REQUEST_TIMEOUT_MS, SLOW_WARN_MS
 */

import { DEFAULT_APP_URL, evaluate, runFeedChecks } from "./feed-check-lib.mjs";

const APP_URL = (process.env.APP_URL || DEFAULT_APP_URL).replace(/\/$/, "");
const REQUEST_TIMEOUT_MS = Number(process.env.REQUEST_TIMEOUT_MS || 20000);
const SLOW_WARN_MS = Number(process.env.SLOW_WARN_MS || 3000);

async function main() {
  const now = new Date();
  console.log(`Checking feeds against ${APP_URL}`);
  console.log(`Run time: ${now.toISOString()} (all periods in UTC)\n`);

  let slow = 0;
  const { results, failures } = await runFeedChecks({
    appUrl: APP_URL,
    timeoutMs: REQUEST_TIMEOUT_MS,
    now,
    onResult: (r) => {
      const isSlow = r.ok && r.ms > SLOW_WARN_MS;
      if (isSlow) slow++;
      console.log(
        `${r.ok ? "ok  " : "FAIL"}  ${r.name.padEnd(34)} ` +
        `${String(r.ms).padStart(5)}ms  expected ${r.expectedStart}` +
        (r.ok ? `  ${r.items} signs${isSlow ? "  (slow)" : ""}`
              : `  <-- ${r.problems.join("; ")}`)
      );
    },
  });

  console.log(`\n${results.length - failures.length}/${results.length} passed` +
    (slow ? `, ${slow} slower than ${SLOW_WARN_MS}ms` : ""));

  if (failures.length) {
    console.log(`\n${failures.length} feed(s) would fail the consumer's nightly pull:`);
    for (const f of failures) console.log(`  - ${f.name}: ${f.problems.join("; ")}`);
    console.log(`\nA wrong period usually means either the day was never generated,`);
    console.log(`or a CDN entry outlived the day it described.`);
    process.exit(1);
  }
  console.log("\nAll feeds serve the period they were asked for, with a full set of signs.");
}

/** Proves the detector actually detects, without needing a broken deployment. */
function selfTest() {
  const feed = (date, items) =>
    `<rss><channel><description>Horoscopes for x</description><pubDate>${date}</pubDate>` +
    "<item></item>".repeat(items) + "</channel></rss>";
  const cases = [
    ["correct feed passes", { status: 200, body: feed("Thu, 10 Sep 2026 00:00:00 GMT", 12), expectedStart: "2026-09-10" }, true],
    ["stale day is caught", { status: 200, body: feed("Wed, 09 Sep 2026 00:00:00 GMT", 12), expectedStart: "2026-09-10" }, false],
    ["partial sign set is caught", { status: 200, body: feed("Thu, 10 Sep 2026 00:00:00 GMT", 7), expectedStart: "2026-09-10" }, false],
    ["404 is caught", { status: 404, body: "", expectedStart: "2026-09-10" }, false],
    ["future date is caught", { status: 200, body: feed("Fri, 11 Sep 2026 00:00:00 GMT", 12), expectedStart: "2026-09-10" }, false],
  ];
  let bad = 0;
  for (const [name, input, shouldPass] of cases) {
    const { ok, problems } = evaluate(input);
    const good = ok === shouldPass;
    if (!good) bad++;
    console.log(`${good ? "ok  " : "FAIL"}  ${name.padEnd(30)} -> ok=${ok}${problems.length ? ` (${problems.join("; ")})` : ""}`);
  }
  console.log(bad ? `\n${bad} self-test(s) failed` : "\nself-tests passed: the detector flags stale days, short sets and 404s");
  process.exit(bad ? 1 : 0);
}

if (process.argv.includes("--self-test")) selfTest();
else main().catch((err) => { console.error("check-feeds crashed:", err); process.exit(1); });
