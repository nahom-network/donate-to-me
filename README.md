# Donate to me

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/nahom-network/donate-to-me)
[![Telegram](https://img.shields.io/badge/Telegram-@donate__to__me__bot-26A5E4?logo=telegram&logoColor=white)](https://t.me/donate_to_me_bot)

**Support the project:** use the live bot at [@donate_to_me_bot](https://t.me/donate_to_me_bot).

A small Telegram bot that lets people choose a donation amount, select Telebirr, M-Pesa, or CBE Birr, or pay with Telegram Stars, and pay through a secure hosted checkout. It runs on Cloudflare Workers. It does not use OCR or collect transaction IDs.

**New here?** Follow [DEPLOY.md](DEPLOY.md) for the full from-zero setup: Cloudflare login, KV namespace, secrets, deploy, Telegram webhook, and verification.

The same Worker also serves a private admin dashboard at `/admin`: a React + Vite control room with Telegram OIDC login, an admin allowlist by Telegram user id, live revenue charts, checkout search, supporter lifetime value, and webhook/system health. See [Admin dashboard](#admin-dashboard).

## How a donation works

1. `/donate` — pick an amount from the amount picker, an HTML widget (Bot API 10.4). Telegram clients that can't draw widgets, or an API that rejects them, fall back to the colored inline buttons.
2. Pick Telebirr, M-Pesa, or CBE Birr inside the same picker.
3. Reply to the bot's prompt with the mobile number registered with that account (the prompt uses ForceReply; spaces and dashes are fine).
   - M-Pesa: a Safaricom number starting with `07` or `+2517` (e.g. `0712345678`).
   - Telebirr and CBE Birr: an Ethio Telecom number starting with `09` or `+2519` (e.g. `0912345678`).

   The payment provider requires the number to send the payment request. The bot forwards it for that checkout and saves the normalized number on the donation row and in the user's saved-number list so the owner can see which number paid in the admin dashboard. On the next checkout, matching saved numbers are offered as tappable suggestions in a rich message; each has a **Don't suggest** button that hides it from future suggestions without deleting it, and `/phones` lists saved numbers with Show/Hide toggles to reverse a hide.

4. Open the secure checkout (or approve the prompt on the phone). A signed webhook notifies the bot as soon as the payment completes, so it messages you automatically; you can also tap **I’ve paid — check status** or send `/status`.
5. `/halloffame` shows the top three people by total completed donations, aggregated across all their donations (first names only, no usernames), as a podium widget with **Share** and **Copy top 3** buttons. Telegram never lets a widget be forwarded (`protect_content` is forced in production), so Share posts a `t.me/…?start=fame` link that makes the bot send a fresh podium to whoever opens it.
6. `/stars` (or the **Pay with Stars** button on `/start`) opens Telegram Stars amounts from `STAR_AMOUNTS` (default `10,50,100,250`). The bot sends a Telegram invoice in `XTR` with an empty `provider_token`, approves the `pre_checkout_query`, and records `successful_payment` as a completed donation with `gateway = 'stars'` and `currency = 'XTR'` (amount in whole Stars). No phone number is needed. Stars are kept separate from ETB revenue, totals, donor leaderboards, and Hall of Fame.

The settlement message is a widget too: a check, the amount, the rail that paid (with its logo) and the receipt reference, personalised with the donor's first name when D1 has it. A declined, failed or timed-out payment gets the matching failure card — red cross or amber clock, the provider's reason, the amount, and a **Try again** button that reopens the amount picker.

Button colors use the `style` field added in Bot API 9.4 (blue = primary, green = success, red = danger). Older Telegram clients simply show their default button color.

The amount picker is a widget: one message with fixed HTML, redrawn from `chat_data` (`amount` → `gateway` → `phone sent`) as the bot answers each tap with `answerWidgetQuery` and pushes the next screen with `editMessageWidgetData`. The three payment logos are inlined `data:` PNGs (a widget can't load a URL), so the card draws instantly and never makes a request. Widgets have no text input and work only in private chats, so the phone number is still collected by a ForceReply message in the chat. If `sendWidget` fails for any reason, the bot logs it and sends the inline-keyboard version instead.

## Before running

1. In the payment provider dashboard, create a **pay-what-you-want** donation product and copy its product ID. Configure the receiving account there.
2. Create a Telegram bot with BotFather and copy its bot token.
3. Install Node.js 20 or later and run `pnpm install`.
4. Create a KV namespace and put its ID in `wrangler.toml` under `[[kv_namespaces]]`.
5. Create the D1 database and apply the schema:

   ```sh
   pnpm exec wrangler d1 create donate-to-me
   # copy the database_id into wrangler.toml under [[d1_databases]]
   pnpm run db:migrate
   ```

   The migration creates the `users` and `donations` tables. `db:migrate` targets the remote database; use `pnpm run db:migrate:local` for local development.

6. Set Worker secrets (do not paste these into source files):

   ```sh
   pnpm exec wrangler secret put JAMI_TOKEN
   pnpm exec wrangler secret put JAMI_PRODUCT_ID
   pnpm exec wrangler secret put JAMI_WEBHOOK_SECRET
   pnpm exec wrangler secret put TELEGRAM_BOT_TOKEN
   ```

   The API token should be a test token while testing. Use a long random string for `JAMI_WEBHOOK_SECRET`. `JAMI_PRODUCT_ID` is a secret on purpose: a `[vars]` entry would be overwritten by the blank template value on every deploy. Telegram Stars need no extra secret; the bot's Stars balance is managed by Telegram.

7. Adjust `DONATION_AMOUNTS` and `STAR_AMOUNTS` in `wrangler.toml` if desired. Donation amounts are ETB; Stars amounts are whole Telegram Stars. Set `START_IMAGE_URL` to use your own `/start` image (leave it empty for the bundled sticker).
8. Run locally with `pnpm run dev` or deploy with `pnpm run deploy`.
9. Register the Telegram webhook after deployment:

   ```sh
   curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
     --data-urlencode "url=https://<YOUR_WORKER_HOST>/telegram/webhook" \
     --data-urlencode "secret_token=<THE_SAME_TELEGRAM_WEBHOOK_SECRET>"
   ```

   This step changes the Telegram bot's webhook. Do it only for a bot you control and when you're ready to receive updates.

10. In the payment provider dashboard → **Automation → Webhooks**, add a new endpoint:

    ```
    https://<YOUR_WORKER_HOST>/webhooks/payments
    ```

    Subscribe it to `order.completed` and `checkout.session.expired`. Copy the endpoint secret and store it as a Worker secret:

    ```sh
    pnpm exec wrangler secret put JAMI_WEBHOOK_SECRET
    ```

    Secrets take effect immediately; no redeploy is needed.

## Admin dashboard

Open `https://<YOUR_WORKER_HOST>/admin` and sign in with Telegram. Nothing is public: the dashboard API refuses every request without a valid, allowlisted session cookie.

**What it shows**

- **Overview** — settled ETB revenue for the selected 7/30/90-day window, growth against the previous window, checkouts in flight, today and last-24-hour totals, settlement rate, a daily value/volume chart, payment-rail split, the newest checkouts, all-time top supporters, and a separate Telegram Stars strip (all-time and window totals in ⭐, excluded from ETB revenue).
- **Donations** — searchable, filterable ledger (status + rail, including Telegram Stars) with a detail drawer: supporter identity, payer phone number, timeline, amount (Stars show ⭐), rail, order id, session id, and Telegram id. Search matches phone numbers in both local (`09…`/`07…`) and normalized (`251…`) form.
- **Supporters** — lifetime ETB giving aggregated across completed donations, with a podium, search, and per-donor averages.
- **Bot users** — every Telegram account that started the bot or interacted with it, not just donors: first/last seen, interaction count, language code, and completed-gift totals, with search and pagination.
- **Announce** — one-click broadcasts of any `CHANGELOG.md` release (latest or older) or a custom text/HTML message to every user in the bot users table, with live progress (sent/failed/processed) and background batching.
- **System** — `/health` data, webhook registration and delivery state, configuration checklist, the allowlist (with a copyable `ADMIN_TELEGRAM_IDS` line), OIDC/session policy, and a background reconciliation runner that reports what it recovered.

**How access works**

1. Create a bot and open **BotFather → your bot → Login Widget**. Add `https://<YOUR_WORKER_HOST>` and the exact callback `https://<YOUR_WORKER_HOST>/admin/auth/callback` as allowed URLs. Copy the **Client ID** and **Client Secret**.
2. Put the client id and the allowed Telegram ids in `wrangler.toml`:

   ```toml
   [vars]
   TELEGRAM_OIDC_CLIENT_ID = "123456789"
   ADMIN_TELEGRAM_IDS = "111111111,222222222"
   ```

   Split multiple ids with commas. Leave the list empty to disable dashboard access entirely.
3. Store the secret (and optionally a separate session-signing secret):

   ```sh
   pnpm exec wrangler secret put TELEGRAM_OIDC_CLIENT_SECRET
   pnpm exec wrangler secret put ADMIN_SESSION_SECRET   # optional but recommended
   ```

4. Deploy. `pnpm run deploy` builds the dashboard first, then uploads the Worker and assets together.

The login flow uses OIDC authorization code + PKCE. The Worker verifies the ID token signature against Telegram's JWKS, checks the issuer/audience/expiry, and only then issues a signed `HttpOnly`, `SameSite=Lax` cookie (12 hours). The allowlist is re-checked on every API request, so removing an id revokes access immediately. The dashboard cannot mutate donation state; the only dashboard write actions are the idempotent reconciliation runner and starting a broadcast.

Broadcasts are sent in Telegram-rate-limited background batches. Each job is stored in KV (`admin:broadcast:job`) and resumed by the 15-minute cron if it does not finish within the request's background window. Telegram rejects messages to users who blocked the bot; those recipients count as failed. Changelog announcements are built server-side from `CHANGELOG.md` (imported as text through the Wrangler Text rule) into Telegram-safe HTML.

**Local dashboard development**

```sh
pnpm run dev        # builds the dashboard, then wrangler dev on :8787
pnpm run dev:web    # Vite on :5173/dashboard/ with HMR, proxies /admin/* to :8787
```

`pnpm run dev:web` is for UI work. The OIDC redirect must come back to the Worker origin, so test full sign-in on a deployed Worker or an HTTPS tunnel. The checked-in `wrangler.toml` keeps the asset directory at `public/`; `public/dashboard/` is generated and git-ignored.

## Chat commands

- `/start` or `/donate` — choose an amount and payment rail in ETB.
- `/stars` — choose an amount and donate with Telegram Stars.
- `/status` — ask the payment provider for the latest checkout status. The status endpoint reconciles with the provider.
- `/halloffame` (or `/top`, `/topdonors`) — show the top three donors by completed ETB amount.
- `/help` — show a short help message.
- `/phones` (or `/suggestions`) — list your saved phone numbers with a Show/Hide toggle for each suggestion.
- `/cancel` — cancel a checkout that is waiting for a phone number.

The command menu is registered automatically with `setMyCommands` once per deployed Worker version (on the first webhook update or cron run after a deploy), so the Telegram menu shows `/donate`, `/stars`, `/status`, `/halloffame`, `/phones`, `/help`, and `/cancel`.

### What is stored

- **D1 `users`** — everyone who interacts with the bot: Telegram id, first name, username, language code, first/last seen timestamps, and an interaction counter.
- **D1 `donations`** — one row per checkout, linked to `users.id` by foreign key: amount, currency (`ETB` or `XTR` for Telegram Stars), gateway (`telebirr` / `mpesa` / `cbe` / `stars`), status (`pending` / `completed` / `expired`), order reference (the Telegram payment charge id for Stars), payer phone (normalized `251XXXXXXXXX`), and timestamps. The `session_id` is unique, so retries cannot duplicate a donation.
- **D1 `user_phones`** — each user's saved numbers, first/last used timestamps, use count, and `hidden_at` for numbers hidden from suggestions. Hidden numbers stay in the table and can be toggled back with `/phones`; existing donation phones are backfilled by `0004_user_phones.sql`.
- **KV `SESSIONS`** — each user's latest checkout session for up to 24 hours, a pending gateway choice for 15 minutes while the bot waits for a phone number, processed payment-webhook event ids for 7 days, and the latest broadcast job (`admin:broadcast:job`, 7 days).

The payer's phone number is stored on the donation row so the private admin dashboard can show which mobile money number paid; the checkout prompt tells the payer this. The payment API key is never stored in D1. Telegram's webhook secret header is checked before processing updates. Telegram Stars use Telegram's own payment flow (`pre_checkout_query` / `successful_payment`) and store no phone number.

## Payment webhooks

`POST /webhooks/payments` receives signed events from the payment provider:

- `order.completed` — marks the matching donation `completed`, stores the order id, and messages the donor.
- `checkout.session.expired` — marks a pending donation `expired` and tells the payer why (canceled, timed out, rejected, …).

The handler verifies `X-JamiDev-Signature` against the **raw** request body using `JAMI_WEBHOOK_SECRET`, returns `400` on a bad signature, and skips repeated event ids. `/status` polling and the 15-minute cron remain as fallbacks, so a missed delivery still reconciles.

### Recovering missed donations

The 15-minute cron also walks the KV sessions and backfills any checkout that has no `donations` row yet, so a Worker deployed without the D1 binding does not lose donations. To run it immediately:

```sh
pnpm exec wrangler secret put ADMIN_SECRET
curl -X POST "https://<YOUR_WORKER_HOST>/admin/reconcile" \
  -H "X-Admin-Secret: <ADMIN_SECRET>"
```

The response reports how many sessions were checked, completed, expired, or skipped, with any errors. The Telegram webhook secret also works as the admin secret.

The same recovery run is available to allowlisted admins from **System → Reconcile checkouts**. It executes in the background, stores its last summary in KV, and the dashboard polls that summary, so a slow payment API cannot make the browser request time out.

## Project structure

| File                                              | Purpose                                                |
| ------------------------------------------------- | ------------------------------------------------------ |
| `src/index.ts`                                    | Worker entry: routes, Telegram webhook, cron           |
| `src/bot.ts`                                      | Telegram updates, donation flow, `/halloffame`         |
| `src/webhooks.ts`                                 | Signed payment webhook handler                         |
| `src/db.ts`                                       | D1 users, donations, reconciliation, leaderboard query |
| `src/admin.ts`                                    | `/admin` routes, Telegram OIDC/PKCE, sessions, admin API, broadcast API |
| `src/admin-db.ts`                                 | Batched dashboard queries (overview, ledger, donors, bot users) |
| `src/broadcast.ts`                                | Changelog/custom broadcasts, rate-limited batches, KV job state |
| `src/changelog.ts`                                | Parses `CHANGELOG.md` into Telegram-safe HTML announcements |
| `src/session.ts`                                  | KV sessions, pending choices, update dedupe            |
| `src/payment.ts`                                  | Payment API client with timeouts                       |
| `src/telegram.ts`                                 | Telegram API client with retries                       |
| `src/health.ts`                                   | `/health`, webhook watchdog, bot profile               |
| `src/constants.ts`, `src/types.ts`, `src/util.ts` | Shared constants, types, helpers                       |
| `web/`                                            | React + Vite admin dashboard (built to `public/dashboard`) |

## When the bot stops responding

Telegram retries a webhook delivery when the endpoint is slow or returns an error, and it keeps a backlog of updates. If that backlog gets stuck, the bot looks dead until the webhook is fixed. This Worker is built to recover on its own:

- Updates are acknowledged with `200 ok` immediately; the slow work (payment API, Telegram replies) continues in the background, so Telegram never times out and retries the same message.
- Retried updates are de-duplicated by `update_id`, so a retry cannot create a second checkout.
- Outbound Telegram and payment API calls have timeouts and retry transient `429`/`5xx` failures.
- A cron job runs every 15 minutes and re-registers the webhook if Telegram lost it, it points at a different URL, or Telegram reports `401`/`403`/`404` delivery errors.

Check the bot's view of Telegram at any time:

```sh
curl https://<YOUR_WORKER_HOST>/health
```

The response shows the registered webhook URL, how many updates are waiting, and the last delivery error. If something is wrong, repair it immediately instead of waiting for the cron job:

```sh
curl -X POST "https://<YOUR_WORKER_HOST>/telegram/repair" \
  -H "X-Telegram-Bot-Api-Secret-Token: <THE_SAME_TELEGRAM_WEBHOOK_SECRET>"
```

Add `?drop=1` to discard the stale backlog (use this if old messages keep arriving after a repair). For the watchdog to repair a webhook that was deleted before this Worker ever received an update, set `WEBHOOK_URL` in `wrangler.toml` to the same URL you registered with `setWebhook`; otherwise the Worker learns and remembers its URL from the first update it receives.

If `/health` reports `no webhook registered` and you are redeploying to a new hostname, run the `setWebhook` call from step 9 again.

One more thing to rule out: a bot started with `pnpm run dev` only answers while that local process (and any tunnel in front of it) is running. Once it is stopped, Telegram has nothing to deliver updates to. Deploy the Worker for a bot that must stay online.

## Test flow

Use a test API key and a test-mode pay-what-you-want product. Send `/start` to the bot, choose an amount, select a gateway, then reply with a phone number that matches it (`07…` for M-Pesa, `09…` for Telebirr/CBE). Open the checkout link and complete the sandbox flow. The bot should message you automatically when the webhook arrives, without sending `/status`. Confirm both a pending state and a completed state, and that `/halloffame` lists the donor with their aggregated total. Also confirm that a mismatched prefix is rejected, check `/status` after an expired checkout, and try `/cancel` while the bot is waiting for the phone number.

If the test key shared in chat is used outside this private test, rotate it in the provider dashboard and set the replacement as the Worker secret.

For the dashboard, sign in at `/admin` with an allowlisted Telegram account and confirm the overview totals match the D1 rows (`/admin/api/donations` is the same data the ledger renders), the ledger shows the payer phone number stored with each new checkout and the separate Telegram Stars amounts, and **Bot users** lists the Telegram accounts that started or interacted with the bot. Test the Stars flow with `/stars` (a real Stars balance is needed to complete payment) and confirm Stars rows appear in the ledger and in the separate Stars strip without changing ETB totals. Open **Announce** to confirm the changelog list loads from `CHANGELOG.md`, and send a custom message only to a test audience before broadcasting to everyone. Sign in with a non-allowlisted account to confirm the `not_allowed` error, and check that removing an id from `ADMIN_TELEGRAM_IDS` and redeploying immediately rejects the existing cookie.
