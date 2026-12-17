import "dotenv/config";
import { DEFAULT_APP_URL, runFeedChecks, type FeedCheckResult } from "../../script/feed-check-lib.mjs";

/**
 * Daily feed check that runs on Vercel instead of GitHub Actions.
 *
 * Generation is driven by a GitHub schedule. When GitHub disabled that
 * schedule for inactivity (December 2026) it disabled the GitHub-hosted feed
 * check with it, so the gap went unreported until days ran out. This runs the
 * same assertions from a platform that has no inactivity rule and posts to
 * ALERT_WEBHOOK_URL (a Slack-compatible incoming webhook) when a feed fails.
 *
 * The daily run generates five days ahead and this checks up to today+3, so a
 * stalled schedule trips the alert roughly two days before a consumer would
 * see a missing day.
 */

function alertText(appUrl: string, failures: FeedCheckResult[], total: number): string {
  const lines = failures.slice(0, 20).map((f) => `• ${f.name} (expected ${f.expectedStart}): ${f.problems.join("; ")}`);
  if (failures.length > 20) lines.push(`…and ${failures.length - 20} more`);
  return [
    `:warning: Horoscope feeds: ${failures.length} of ${total} checks failing on ${appUrl}`,
    ...lines,
    "Most likely cause: the Horoscope Generation workflow on GitHub has stopped running. " +
      "Check that it is still enabled under the repo's Actions tab, then run it manually with type=daily.",
  ].join("\n");
}

async function sendAlert(text: string): Promise<{ sent: boolean; detail: string }> {
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return { sent: false, detail: "ALERT_WEBHOOK_URL is not set" };
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    return res.ok ? { sent: true, detail: "ok" } : { sent: false, detail: `webhook returned HTTP ${res.status}` };
  } catch (err: any) {
    return { sent: false, detail: String(err?.message || err) };
  }
}

export default async function handler(req: any, res: any) {
  // Accept Vercel native cron header OR the manual CRON_SECRET
  const authorized = req.headers["x-vercel-cron"] === "true" || req.headers.authorization === `Bearer ${process.env.CRON_SECRET}`;
  if (!authorized) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    const appUrl = process.env.APP_URL || DEFAULT_APP_URL;
    const { results, failures } = await runFeedChecks({ appUrl });
    console.log(`[Cron] Feed check: ${results.length - failures.length}/${results.length} passed`);

    if (failures.length === 0) {
      return res.json({ ok: true, checked: results.length });
    }

    for (const f of failures) console.error(`[Cron] Feed check FAIL ${f.name}: ${f.problems.join("; ")}`);
    const alert = await sendAlert(alertText(appUrl, failures, results.length));
    if (!alert.sent) console.error(`[Cron] Feed check alert NOT delivered: ${alert.detail}`);

    // Non-2xx so the failure is also visible in Vercel's cron and function logs.
    return res.status(500).json({
      ok: false,
      checked: results.length,
      failures: failures.map((f) => ({ name: f.name, expectedStart: f.expectedStart, problems: f.problems })),
      alert,
    });
  } catch (error: any) {
    console.error("[Cron] Feed check crashed:", error);
    const alert = await sendAlert(`:warning: Horoscope feed check crashed: ${String(error?.message || error)}`);
    res.status(500).json({ error: "Internal server error", alert });
  }
}
