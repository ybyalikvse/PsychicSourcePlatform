/**
 * The feed assertions, shared by the two places that run them:
 *   - script/check-feeds.mjs        (GitHub Actions, and `npm run check:feeds`)
 *   - server/api-entries/cron-feed-check.ts  (Vercel cron, alerts on failure)
 *
 * Two runners on two platforms on purpose. In December 2026 GitHub disabled
 * every scheduled workflow in this repo for inactivity, which stopped
 * generation and the GitHub-hosted check in the same moment, so nothing
 * reported the gap. The Vercel runner does not depend on GitHub being alive.
 *
 * Dependency-free (node's global fetch) so CI needs no install step, and it
 * deliberately does NOT cache-bust: we want to see exactly what a consumer
 * sees, stale edge copies included.
 */

export const DEFAULT_APP_URL = "https://psychic-source-platform.vercel.app";
export const SIGNS_PER_FEED = 12;

// Site/language pairs that have an active prompt. Spanish was retired in
// October 2026, so every pair is English.
export const COMBOS = [
  { site: "psychicsource", language: "en" },
  { site: "pathforward", language: "en" },
];

// The consumer requests today+3; -1..3 covers everything it asks for.
export const DAILY_OFFSETS = [-1, 0, 1, 2, 3];

const ymd = (d) => d.toISOString().slice(0, 10);

/** Period start the server should resolve to, computed in UTC to match it. */
export function expectedPeriodStart(type, now, offsetDays = 0) {
  const d = new Date(now);
  if (type === "daily") {
    d.setUTCDate(d.getUTCDate() + offsetDays);
    return ymd(d);
  }
  if (type === "weekly") {
    const dow = d.getUTCDay();
    d.setUTCDate(d.getUTCDate() - (dow === 0 ? 6 : dow - 1));
    return ymd(d);
  }
  if (type === "yearly") return ymd(new Date(Date.UTC(d.getUTCFullYear(), 0, 1)));
  return ymd(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)));
}

/** Pull the channel-level pubDate and item count out of a feed body. */
export function parseFeed(xml) {
  const pub = xml.match(/<pubDate>([^<]+)<\/pubDate>/);
  const parsed = pub ? new Date(pub[1]) : null;
  return {
    periodStart: parsed && !Number.isNaN(parsed.getTime()) ? ymd(parsed) : null,
    items: (xml.match(/<item>/g) || []).length,
    label: (xml.match(/<description>Horoscopes for ([^<]*)<\/description>/) || [])[1] || null,
  };
}

/** Compare a fetched feed against what it should have been. Pure, so testable. */
export function evaluate({ status, body, expectedStart }) {
  const problems = [];
  if (status !== 200) {
    problems.push(`HTTP ${status}` + (status === 404 ? " — not generated yet" : ""));
    return { ok: false, problems, parsed: null };
  }
  const parsed = parseFeed(body);
  if (parsed.periodStart !== expectedStart) {
    problems.push(`wrong period: asked for ${expectedStart}, got ${parsed.periodStart ?? "unparseable"}` +
      (parsed.periodStart && parsed.periodStart < expectedStart ? " (stale cache?)" : ""));
  }
  if (parsed.items !== SIGNS_PER_FEED) {
    problems.push(`${parsed.items}/${SIGNS_PER_FEED} signs`);
  }
  return { ok: problems.length === 0, problems, parsed };
}

async function fetchFeed(url, timeoutMs) {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { accept: "application/xml" } });
    const body = await res.text();
    return { status: res.status, body, ms: Date.now() - started };
  } catch (err) {
    return { status: 0, body: "", ms: Date.now() - started, error: err.name === "AbortError"
      ? `no response within ${timeoutMs}ms` : String(err.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

export function buildChecks(appUrl, now) {
  const checks = [];
  for (const { site, language } of COMBOS) {
    for (const off of DAILY_OFFSETS) {
      checks.push({
        name: `daily ${language}/${site} PCF=${off}`,
        url: `${appUrl}/api/horoscopes/feed/daily/${language}/${site}?PCF=${off}`,
        expectedStart: expectedPeriodStart("daily", now, off),
      });
    }
    for (const type of ["weekly", "monthly", "yearly"]) {
      checks.push({
        name: `${type} ${language}/${site}`,
        url: `${appUrl}/api/horoscopes/feed/${type}/${language}/${site}`,
        expectedStart: expectedPeriodStart(type, now),
      });
    }
  }
  return checks;
}

/**
 * Fetch and evaluate every feed. Never throws for a bad feed; a failed check
 * comes back as a result with ok=false. `onResult` fires per feed so a CLI
 * can print as it goes.
 */
export async function runFeedChecks({ appUrl = DEFAULT_APP_URL, timeoutMs = 20000, now = new Date(), onResult } = {}) {
  const base = appUrl.replace(/\/$/, "");
  // One timestamp for the whole run, so every expectation is internally
  // consistent. A run straddling UTC midnight could still disagree with the
  // server by a day; it reruns on the next schedule.
  const checks = buildChecks(base, now);
  const results = [];
  for (const check of checks) {
    const res = await fetchFeed(check.url, timeoutMs);
    const verdict = evaluate({ ...res, expectedStart: check.expectedStart });
    const problems = res.error ? [res.error, ...verdict.problems] : verdict.problems;
    const result = {
      name: check.name,
      url: check.url,
      expectedStart: check.expectedStart,
      ok: verdict.ok && !res.error,
      problems,
      items: verdict.parsed ? verdict.parsed.items : null,
      ms: res.ms,
    };
    results.push(result);
    if (onResult) onResult(result);
  }
  return { appUrl: base, now, results, failures: results.filter((r) => !r.ok) };
}
