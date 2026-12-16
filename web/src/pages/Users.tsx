import { useMemo, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Search,
  UsersRound,
  X,
} from "lucide-react";
import { birr, count, dateTime, relativeTime } from "../format";
import { useDebounced, usePolling } from "../hooks";
import type { BotUsersResponse } from "../types";
import {
  Avatar,
  Card,
  CardHead,
  EmptyState,
  ErrorPanel,
  PageHeader,
  RefreshButton,
  Skeleton,
} from "../ui";

const PAGE_SIZE = 50;

export function UsersPage() {
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const debounced = useDebounced(query, 350);
  const path = useMemo(
    () =>
      `/admin/api/users?${new URLSearchParams({
        q: debounced,
        limit: String(PAGE_SIZE),
        offset: String(offset),
      }).toString()}`,
    [debounced, offset],
  );
  const { data, error, loading, refresh } = usePolling<BotUsersResponse>(
    path,
    30_000,
  );

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const limit = data?.limit ?? PAGE_SIZE;
  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(offset + limit, total);
  const hasPrev = offset > 0;
  const hasNext = offset + limit < total;

  return (
    <div className="page">
      <PageHeader
        eyebrow="Bot users"
        title="Everyone who said selam."
        subtitle="Every Telegram account that started the bot or sent it an update — not just donors. Newest activity first."
        actions={<RefreshButton onClick={refresh} loading={loading} />}
      />

      {error ? <ErrorPanel message={error} onRetry={refresh} /> : null}

      <Card className="table-card">
        <CardHead
          eyebrow="Audience"
          title="Bot interactions"
          action={
            <span className="muted-note">
              {count(total)} user{total === 1 ? "" : "s"}
            </span>
          }
        />

        <div className="toolbar">
          <label className="search-field">
            <Search size={16} />
            <input
              type="search"
              value={query}
              placeholder="Search name, @username, or Telegram id"
              onChange={(event) => {
                setQuery(event.target.value);
                setOffset(0);
              }}
              aria-label="Search bot users"
            />
            {query ? (
              <button
                type="button"
                className="search-clear"
                onClick={() => {
                  setQuery("");
                  setOffset(0);
                }}
                aria-label="Clear search"
              >
                <X size={14} />
              </button>
            ) : null}
          </label>
        </div>

        {!data && loading ? (
          <div className="table-loading" aria-busy="true">
            {[0, 1, 2, 3, 4, 5].map((row) => (
              <div className="table-skeleton" key={row}>
                <Skeleton className="sk-avatar" />
                <Skeleton className="sk-line sk-w-50" />
                <Skeleton className="sk-line sk-w-30" />
                <Skeleton className="sk-line sk-w-20" />
              </div>
            ))}
          </div>
        ) : items.length ? (
          <>
            <div className="table-scroll">
              <table className="table is-static">
                <thead>
                  <tr>
                    <th>User</th>
                    <th className="num">Interactions</th>
                    <th>Gifts</th>
                    <th>First seen</th>
                    <th>Last seen</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((user) => (
                    <tr key={user.userId}>
                      <td>
                        <div className="donor-cell">
                          <Avatar name={user.firstName} size={32} />
                          <div>
                            <strong>
                              {user.firstName ?? "Telegram user"}
                            </strong>
                            <span>
                              {user.username
                                ? `@${user.username}`
                                : `id ${user.userId}`}
                              {user.languageCode
                                ? ` · ${user.languageCode}`
                                : ""}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="num">
                        {count(user.interactions)}
                      </td>
                      <td>
                        <span className="cell-time">
                          {count(user.completedCount)} gift
                          {user.completedCount === 1 ? "" : "s"}
                        </span>
                        <span className="cell-sub">
                          {birr(user.totalMinor)} ETB
                        </span>
                      </td>
                      <td>
                        <span className="cell-time">
                          {relativeTime(user.firstSeenAt)}
                        </span>
                        <span className="cell-sub">
                          {dateTime(user.firstSeenAt)}
                        </span>
                      </td>
                      <td>
                        <span className="cell-time">
                          {relativeTime(user.lastSeenAt)}
                        </span>
                        <span className="cell-sub">
                          {dateTime(user.lastSeenAt)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <footer className="table-foot">
              <span>
                Showing {from}–{to} of {count(total)}
              </span>
              <div className="pager">
                <button
                  type="button"
                  className="btn btn-icon"
                  disabled={!hasPrev}
                  onClick={() =>
                    setOffset(Math.max(0, offset - limit))
                  }
                  aria-label="Previous page"
                >
                  <ChevronLeft size={15} />
                </button>
                <span className="pager-page">
                  {Math.floor(offset / limit) + 1}
                </span>
                <button
                  type="button"
                  className="btn btn-icon"
                  disabled={!hasNext}
                  onClick={() => setOffset(offset + limit)}
                  aria-label="Next page"
                >
                  <ChevronRight size={15} />
                </button>
              </div>
            </footer>
          </>
        ) : (
          <EmptyState
            title={
              query ? "No user matches that search" : "No bot users yet"
            }
            detail={
              query
                ? "Try a name, @username, or Telegram id."
                : "Anyone who sends /start or taps the bot appears here."
            }
            icon={<UsersRound size={20} />}
          />
        )}
      </Card>

      <p className="sync-note page-note">
        Counts include every message, button tap, and widget interaction the
        bot received. Gifts only count completed donations.
      </p>
    </div>
  );
}
