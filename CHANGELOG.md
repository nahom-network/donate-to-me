# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.2.2] - 2026-12-16

### Changed

- Bot profile and `setMyCommands` sync now runs **once per deployed Worker
  version** (`CF_VERSION_METADATA.id`). The KV marker is keyed by that version
  so subsequent webhook updates and cron runs skip it; failed attempts retry.
  Added the `[version_metadata]` binding with `CF_VERSION_METADATA`.

## [1.2.1] - 2026-12-16

### Fixed

- Bot commands are synced with `setMyCommands` on the first webhook update
  after a deploy (in addition to the 15-minute cron) so `/stars`, `/phones`,
  and the rest of the menu appear immediately instead of waiting for the next
  cron run. `BOT_PROFILE_CACHE_KEY` bumped to `v5`.

## [1.2.0] - 2026-12-16

### Added

- **Telegram Stars donations.** `/stars` (and the **Pay with Stars** button on
  `/start`) offers `STAR_AMOUNTS` (default `10,50,100,250`), sends a `XTR`
  invoice via `sendInvoice`, approves `pre_checkout_query`, and records
  `successful_payment` as a completed donation with `gateway = 'stars'`,
  `currency = 'XTR'`, and the Telegram charge id as order reference. Stars are
  excluded from ETB totals, charts, donor leaderboards, and Hall of Fame, and
  shown in a separate Overview strip and in the ledger with ⭐ amounts.
- **Admin Announce page.** `/admin/announce` lists every release parsed from
  `CHANGELOG.md` with one-click **Announce latest** / **Announce** buttons, plus
  a custom message composer with optional Telegram HTML mode. Broadcasts are
  queued in KV (`admin:broadcast:job`), sent in rate-limited background
  batches, show live sent/failed/processed progress, and resume from the
  15-minute cron when unfinished. New APIs: `GET /admin/api/changelog`,
  `GET|POST /admin/api/broadcast`.
- Wrangler Text rule for `*.md` and `STAR_AMOUNTS` config var.

### Changed

- Webhook `allowed_updates` now includes `pre_checkout_query` (watchdog
  repairs stale registrations automatically).
- Dashboard write actions are limited to reconciliation and broadcasts; all
  ETB aggregate queries filter `currency = 'ETB'`.
- Docs updated in `README.md`, `DEPLOY.md`, and `AGENTS.md`.

## [1.1.0] - 2026-12-16

### Added

- **Saved-phone suggestions on the next checkout.** The bot stores each user's
  used numbers in D1 `user_phones` (migration `0004_user_phones.sql`, backfilled
  from existing `donations.phone` rows). When a user reaches the phone step for
  a gateway, up to three matching saved numbers are offered in a Telegram rich
  message (`sendRichMessage`) with phone-number links and callback buttons
  (`phone:use:<phone>`, `phone:hide:<phone>`). If rich messages are rejected,
  the bot falls back to a plain message with an inline keyboard.
- **Hide without deleting.** The **Don't suggest** button sets
  `user_phones.hidden_at` so the number is excluded from suggestions but stays
  in the database; reusing a hidden number manually does not unhide it.
- **`/phones` toggle command** (alias `/suggestions`, also in the bot command
  menu and `/help`) lists the user's saved numbers with Show/Hide buttons
  (`phone:toggle:<phone>`) so a previous hide can be reversed at any time.
- **Payer phone on the donation ledger.** The bot now saves the normalized
  payment phone number (`251XXXXXXXXX`) on `donations.phone` when a checkout is
  created, and carries it through KV session backfill. The admin Donations table
  has a new **Phone** column, the detail drawer shows a copyable phone row, and
  ledger search matches both local (`09…` / `07…`) and normalized (`251…`)
  forms.
- **Bot users page.** New admin nav row and dashboard page at `/admin/users`
  listing every Telegram account that started or interacted with the bot
  (not just donors), with first/last seen, interaction count, language code,
  completed-gift count and total, search (name, `@username`, or Telegram id),
  and pagination.
- **Admin users API.** `GET /admin/api/users?q=&limit=&offset=` behind the same
  Telegram OIDC session and allowlist as the rest of the dashboard API.
- **Database migration** `migrations/0003_donation_phone.sql` adding
  `donations.phone` and an index for lookups.

### Changed

- `AGENTS.md` now requires committing after every successful edit and updating
  `CHANGELOG.md` with each change.
- The checkout phone prompt now tells the payer the number is saved with the
  donation record instead of claiming it is not stored.
- README and `AGENTS.md` updated for the stored phone, the new API route, the
  dashboard bot-users view, and the new migration.
- Dashboard styles: phone cell styling and a non-interactive table variant for
  the bot users list.

### Migration

Run `pnpm run db:migrate` (or `pnpm run db:migrate:local` for local dev) before
deploying this version; the ledger API selects `donations.phone`, so the
migration must land before the new dashboard can load donations. Existing rows
show `—` / "not recorded" because the phone was not stored before this change.

## [1.0.0]

- Initial bot: amount picker widget, Telebirr / M-Pesa / CBE Birr checkout,
  signed payment webhooks, 15-minute reconciliation cron, settlement and Hall
  of Fame widgets, and the private Telegram OIDC admin dashboard (overview,
  donations, supporters, system health).
