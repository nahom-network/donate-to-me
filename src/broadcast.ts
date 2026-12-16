import type { Env } from "./types";
import { sendMessage } from "./telegram";
import { errorMessage, sleep, visibleHtmlLength } from "./util";

const JOB_KEY = "admin:broadcast:job";
const JOB_TTL_SECONDS = 7 * 24 * 60 * 60;
const BATCH_SIZE = 25;
const TIME_BUDGET_MS = 20_000;
const RATE_LIMIT_DELAY_MS = 35;

export type BroadcastJob = {
  id: string;
  status: "running" | "done" | "error";
  label: string;
  /** Outgoing Telegram HTML, stored with the job so cron can resume it. */
  html: string;
  total: number;
  processed: number;
  sent: number;
  failed: number;
  /** Last user id that was processed; the next batch reads `id > cursor`. */
  cursor: number;
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
  error?: string;
};

export type PublicBroadcastJob = Omit<BroadcastJob, "html" | "cursor">;

export function publicBroadcastJob(
  job: BroadcastJob | null,
): PublicBroadcastJob | null {
  if (!job) return null;
  const { html: _html, cursor: _cursor, ...rest } = job;
  return rest;
}

export async function getBroadcastJob(
  env: Env,
): Promise<BroadcastJob | null> {
  try {
    const raw = await env.SESSIONS.get(JOB_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BroadcastJob;
    if (
      parsed.status !== "running" &&
      parsed.status !== "done" &&
      parsed.status !== "error"
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function saveJob(env: Env, job: BroadcastJob): Promise<void> {
  try {
    await env.SESSIONS.put(JOB_KEY, JSON.stringify(job), {
      expirationTtl: JOB_TTL_SECONDS,
    });
  } catch (error) {
    console.error("Could not save broadcast job", errorMessage(error));
  }
}

export async function countRecipients(env: Env): Promise<number> {
  if (!env.DB) return 0;
  try {
    const row = await env.DB.prepare(
      `SELECT COUNT(*) AS total FROM users`,
    ).first<{ total: number }>();
    return Number(row?.total ?? 0);
  } catch (error) {
    console.error("Could not count broadcast recipients", errorMessage(error));
    return 0;
  }
}

export async function startBroadcast(
  env: Env,
  input: { html: string; label: string },
): Promise<{ job?: BroadcastJob; error?: string }> {
  const existing = await getBroadcastJob(env);
  if (existing?.status === "running") {
    return {
      error: "A broadcast is already running. Wait for it to finish first.",
    };
  }
  if (visibleHtmlLength(input.html) > 4096) {
    return {
      error:
        "Message is too long. Telegram allows at most 4,096 characters after formatting.",
    };
  }
  const total = await countRecipients(env);
  if (total === 0) {
    return { error: "There are no bot users to message yet." };
  }

  const now = Date.now();
  const job: BroadcastJob = {
    id: String(now),
    status: "running",
    label: input.label,
    html: input.html,
    total,
    processed: 0,
    sent: 0,
    failed: 0,
    cursor: 0,
    startedAt: now,
    updatedAt: now,
  };
  await saveJob(env, job);
  console.log(
    "Broadcast started",
    JSON.stringify({ id: job.id, label: job.label, total }),
  );
  return { job };
}

/**
 * Send the pending broadcast in small batches, respecting Telegram's rate
 * limit. Stops after a short time budget and saves its cursor so the next
 * admin request or the 15-minute cron can resume the rest.
 */
export async function processBroadcast(env: Env): Promise<void> {
  if (!env.DB) return;
  const job = await getBroadcastJob(env);
  if (!job || job.status !== "running") return;

  const started = Date.now();
  try {
    while (job.status === "running") {
      if (Date.now() - started >= TIME_BUDGET_MS) break;

      const { results } = await env.DB.prepare(
        `SELECT id FROM users WHERE id > ? ORDER BY id ASC LIMIT ?`,
      )
        .bind(job.cursor, BATCH_SIZE)
        .all<{ id: number }>();
      const recipients = results ?? [];
      if (!recipients.length) {
        job.status = "done";
        job.finishedAt = Date.now();
        job.updatedAt = Date.now();
        await saveJob(env, job);
        console.log(
          "Broadcast finished",
          JSON.stringify({
            id: job.id,
            sent: job.sent,
            failed: job.failed,
            total: job.total,
          }),
        );
        return;
      }

      for (const recipient of recipients) {
        try {
          await sendMessage(env, recipient.id, job.html);
          job.sent++;
        } catch {
          job.failed++;
        }
        job.cursor = recipient.id;
        job.processed++;
        if (Date.now() - started >= TIME_BUDGET_MS) break;
        await sleep(RATE_LIMIT_DELAY_MS);
      }

      job.updatedAt = Date.now();
      await saveJob(env, job);
    }
  } catch (error) {
    job.status = "error";
    job.error = errorMessage(error);
    job.updatedAt = Date.now();
    await saveJob(env, job);
    console.error("Broadcast failed", errorMessage(error));
  }
}

/** Cron entry point: continue a broadcast that was left unfinished. */
export async function resumeBroadcast(env: Env): Promise<void> {
  const job = await getBroadcastJob(env);
  if (!job || job.status !== "running") return;
  if (Date.now() - job.updatedAt < 30_000) return;
  await processBroadcast(env);
}
