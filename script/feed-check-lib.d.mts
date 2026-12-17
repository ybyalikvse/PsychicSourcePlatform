export interface FeedCheckResult {
  name: string;
  url: string;
  expectedStart: string;
  ok: boolean;
  problems: string[];
  items: number | null;
  ms: number;
}

export interface FeedCheckRun {
  appUrl: string;
  now: Date;
  results: FeedCheckResult[];
  failures: FeedCheckResult[];
}

export const DEFAULT_APP_URL: string;
export const SIGNS_PER_FEED: number;

export function parseFeed(xml: string): { periodStart: string | null; items: number; label: string | null };

export function evaluate(input: { status: number; body: string; expectedStart: string }): {
  ok: boolean;
  problems: string[];
  parsed: { periodStart: string | null; items: number; label: string | null } | null;
};

export function runFeedChecks(options?: {
  appUrl?: string;
  timeoutMs?: number;
  now?: Date;
  onResult?: (result: FeedCheckResult) => void;
}): Promise<FeedCheckRun>;
