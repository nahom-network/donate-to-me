import { useCallback, useEffect, useState } from "react";
import { Megaphone, RefreshCw, Send, Star } from "lucide-react";
import { api } from "../api";
import { count, relativeTime } from "../format";
import { usePolling } from "../hooks";
import type {
  BroadcastInfo,
  BroadcastJob,
  ChangelogEntry,
} from "../types";
import {
  Card,
  CardHead,
  EmptyState,
  ErrorPanel,
  PageHeader,
  RefreshButton,
  Skeleton,
  useToast,
} from "../ui";

const MAX_CUSTOM_LENGTH = 4000;

export function AnnouncePage() {
  const toast = useToast();
  const [entries, setEntries] = useState<ChangelogEntry[] | null>(null);
  const [changelogError, setChangelogError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [htmlMode, setHtmlMode] = useState(false);
  const [sending, setSending] = useState<string | null>(null);

  const { data, error, loading, refresh } = usePolling<BroadcastInfo>(
    "/admin/api/broadcast",
    4000,
  );

  const loadChangelog = useCallback(() => {
    setChangelogError(null);
    api<{ entries: ChangelogEntry[] }>("/admin/api/changelog")
      .then((result) => setEntries(result.entries))
      .catch((caught) => {
        setChangelogError(
          caught instanceof Error
            ? caught.message
            : "Could not load the changelog.",
        );
      });
  }, []);

  useEffect(() => {
    loadChangelog();
  }, [loadChangelog]);

  const job = data?.job ?? null;
  const users = data?.users ?? 0;
  const running = job?.status === "running";
  const busy = running || sending !== null;
  const trimmed = message.trim();
  const customValid =
    trimmed.length > 0 &&
    trimmed.length <= MAX_CUSTOM_LENGTH &&
    !busy;

  const startBroadcast = async (
    payload: { version?: string; text?: string; format?: "plain" | "html" },
    key: string,
    confirmText: string,
  ) => {
    if (!window.confirm(confirmText)) return;
    setSending(key);
    try {
      await api("/admin/api/broadcast", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      toast(
        "info",
        "Broadcast started",
        "Messages are being delivered in the background.",
      );
      refresh();
    } catch (caught) {
      toast(
        "error",
        "Could not start broadcast",
        caught instanceof Error ? caught.message : undefined,
      );
    } finally {
      setSending(null);
    }
  };

  const refreshAll = () => {
    refresh();
    loadChangelog();
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow="Announce"
        title="Tell everyone what’s new."
        subtitle="Send a changelog release or a custom message to every Telegram user who has started the bot."
        actions={<RefreshButton onClick={refreshAll} loading={loading} />}
      />

      {error ? <ErrorPanel message={error} onRetry={refresh} /> : null}

      {job ? <BroadcastStatus job={job} users={users} /> : null}

      <Card className="announce-card">
        <CardHead
          eyebrow="Changelog"
          title="Announce a release"
          action={
            <span className="muted-note">
              {entries ? `${entries.length} versions` : "Loading…"}
            </span>
          }
        />
        {changelogError ? (
          <div className="inline-error" role="alert">
            <p>{changelogError}</p>
            <button type="button" className="btn" onClick={loadChangelog}>
              <RefreshCw size={14} /> Retry
            </button>
          </div>
        ) : !entries ? (
          <div className="announce-skeleton" aria-busy="true">
            <Skeleton className="sk-line sk-w-30" />
            <Skeleton className="sk-block" />
            <Skeleton className="sk-line sk-w-50" />
          </div>
        ) : entries.length === 0 ? (
          <EmptyState
            title="No changelog entries yet"
            detail="Add a release heading to CHANGELOG.md, deploy, and it appears here."
          />
        ) : (
          <div className="changelog-list">
            {entries.map((entry, index) => {
              const key = `changelog-${entry.version}`;
              return (
                <div className="changelog-row" key={entry.version}>
                  <div className="changelog-meta">
                    <span className="changelog-version">
                      v{entry.version}
                    </span>
                    <span className="muted-note">
                      {entry.date ?? "Undated"}
                      {index === 0 ? " · latest" : ""}
                    </span>
                  </div>
                  <p className="changelog-preview">{entry.preview}</p>
                  <div className="changelog-actions">
                    <span className="muted-note">
                      {count(entry.characters)} chars
                    </span>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy || users === 0}
                      onClick={() =>
                        startBroadcast(
                          { version: entry.version },
                          key,
                          `Send the v${entry.version} changelog to ${count(users)} bot user${users === 1 ? "" : "s"}?`,
                        )
                      }
                    >
                      <Megaphone size={14} />
                      {sending === key
                        ? "Starting…"
                        : index === 0
                          ? "Announce latest"
                          : "Announce"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card className="announce-card">
        <CardHead
          eyebrow="Custom message"
          title="Write your own"
          action={
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={htmlMode}
                onChange={(event) => setHtmlMode(event.target.checked)}
              />
              <span>Telegram HTML</span>
            </label>
          }
        />
        <textarea
          className="announce-input"
          value={message}
          maxLength={MAX_CUSTOM_LENGTH}
          rows={8}
          placeholder="Write a message to everyone who has started the bot…"
          onChange={(event) => setMessage(event.target.value)}
          aria-label="Custom broadcast message"
        />
        <div className="announce-foot">
          <span className="muted-note">
            {count(message.length)} / {count(MAX_CUSTOM_LENGTH)}
            {htmlMode
              ? " · HTML tags like <b>, <i>, <a href> and <code> allowed"
              : " · Sent as plain text"}
          </span>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!customValid || users === 0}
            onClick={() =>
              startBroadcast(
                {
                  text: message,
                  format: htmlMode ? "html" : "plain",
                },
                "custom",
                `Send this message to ${count(users)} bot user${users === 1 ? "" : "s"}?`,
              )
            }
          >
            <Send size={14} />
            {sending === "custom"
              ? "Starting…"
              : `Broadcast to ${count(users)} users`}
          </button>
        </div>
      </Card>

      <p className="sync-note page-note">
        Broadcasts go to everyone in the bot users table. Telegram rejects
        messages to users who blocked the bot; those are counted as failed.
        Large audiences continue in batches over the 15-minute cron.
      </p>
    </div>
  );
}

function BroadcastStatus({
  job,
  users,
}: {
  job: BroadcastJob;
  users: number;
}) {
  const percent =
    job.total > 0 ? Math.min(100, (job.processed / job.total) * 100) : 0;
  const stateLabel =
    job.status === "running"
      ? "Sending"
      : job.status === "done"
        ? "Delivered"
        : "Failed";
  return (
    <Card className="broadcast-card">
      <CardHead
        eyebrow="Last broadcast"
        title={job.label}
        action={
          <span className={`broadcast-state is-${job.status}`}>
            <Star size={12} />
            {stateLabel}
          </span>
        }
      />
      <div
        className="broadcast-progress"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={job.total}
        aria-valuenow={job.processed}
      >
        <span style={{ width: `${percent}%` }} />
      </div>
      <div className="broadcast-stats">
        <span>
          <strong>{count(job.sent)}</strong> sent
        </span>
        <span>
          <strong>{count(job.failed)}</strong> failed
        </span>
        <span>
          <strong>{count(job.processed)}</strong> / {count(job.total)}{" "}
          processed
        </span>
        <span>
          {job.status === "running"
            ? `updated ${relativeTime(job.updatedAt)}`
            : `${relativeTime(job.finishedAt ?? job.updatedAt)} · audience ${count(users)}`}
        </span>
      </div>
      {job.error ? <p className="broadcast-error">{job.error}</p> : null}
    </Card>
  );
}
