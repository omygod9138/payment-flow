# payment-flow: ECPay recurring billing POC

A NestJS proof of concept for subscription billing with ECPay all-in-one recurring credit card payments (全方位金流 信用卡定期定額).

Flow: Shopify link → our subscribe page → user selects a plan → user pays on ECPay. The flow creates no Shopify order. ECPay stores the card and runs the schedule. Our server does not charge cards.

> **Launch blocker:** Shopify Terms of Service section 4.5 and section 1.8. Get written permission from Shopify Support before launch. See the handoff document.

## Quick start

Requirements: Node.js 22 or later.

```bash
npm install
npm run dev
```

Open http://localhost:3000. On stage, the app uses ECPay's public test merchant (`3002607`) when no credentials are set.

Test card: `4311-9522-2222-2222`, security code `222`, any future expiry date.

### Receive real ECPay callbacks

ECPay sends `ReturnURL` and `PeriodReturnURL` from its servers. They must be public, use a domain name, and use port 80 or 443. On localhost, ECPay cannot reach them. Use a tunnel:

```bash
cloudflared tunnel --url http://localhost:3000
# then, in another terminal (PowerShell: $env:APP_URL="https://xxxx.trycloudflare.com"; npm start)
APP_URL=https://xxxx.trycloudflare.com npm start
```

Without a tunnel, the demo still works:

- **Query ECPay** calls `QueryCreditCardPeriodInfo` and activates the subscription if the first charge succeeded.
- **Simulate** sends a correctly signed fake callback to this server (stage only).

The ECPay stage vendor dashboard (`stagetest3` / `test1234`, from https://developers.ecpay.com.tw/64471/) also has a simulated payment button. It sends a callback with `SimulatePaid=1`.

## Demo page

| Area | What it does |
|---|---|
| Choose a plan | Daily demo (TWD 30 × 5), monthly (TWD 299), yearly (TWD 2,990). Creates a `pending` subscription and auto-submits the signed form to ECPay. |
| Subscriptions | Status, access, charge count, card last 4 digits, and every recorded charge. |
| Actions | Pay on ECPay, Query ECPay, Cancel, Simulate first/period success or failure. |
| Callback log | Every callback with its outcome and raw body. |

## Admin page (`/admin`)

| Tab | What it shows |
|---|---|
| Subscribers | Every subscription: email, plan, status, access, charges made / planned, total paid, card last 4 digits, created, last charge, last reconciliation. **Query ECPay** per row. |
| Transaction log | Every recorded charge, newest first: first, period, or found by reconciliation; result code and message, amount, gwsr, ECPay process date, simulated or not. |
| Retries | Failed charges grouped into runs per subscription, with each attempt and the outcome: **Retrying** (past due, attempt n of 6), **Recovered** (a later charge succeeded), **Stopped by ECPay** (6 failures in a row), **Cancelled**, or **No retry** (the first charge failed, so ECPay starts no schedule). |

Totals sit on top, every tab has search and a filter, and the page refreshes every 10 seconds. It reads `GET /api/admin`. Like `/api/state`, it has no login: it is for the stage POC only and shows customer emails to anyone with the URL.

## GitHub Pages demo (static, stage only)

`static/` holds a browser-only version of the demo. `.github/workflows/pages.yml` builds it and deploys it to GitHub Pages on each push to `main`.

- It opens ECPay's real **test** checkout with the public test merchant `3002607`. Those keys are public. Never put real keys in a static page.
- GitHub Pages cannot run the NestJS server or receive ECPay callbacks. The page records results with **Simulate** buttons. They build a signed callback, verify `CheckMacValue`, and apply the same rules as the server.
- **Query ECPay** and **Cancel at ECPay** send real signed requests to the test server and open ECPay's answer in a new tab.
- Data stays in the browser (localStorage).

One-time setup: in the repository, open **Settings → Pages** and set **Source** to **GitHub Actions**.

Build it locally with `npm run build:pages` (output in `site/`).

`.github/workflows/ci.yml` runs the tests and the Pages build on each pull request and on `main`.

## Cloudflare Worker (live backend, stage only)

The same backend also runs on a Cloudflare Worker on the Workers **Free** plan: https://ecpay-poc.fjordbattle.workers.dev/

- `src/worker/router.ts` serves the same routes as the NestJS server (table below), with the same shared logic (`src/app-core.ts`, `src/billing/`, `src/ecpay/`).
- Data lives in one SQLite-backed Durable Object (`EcpayPocStore`). It handles one request at a time, so callbacks stay idempotent.
- ECPay callbacks go to the Worker's own URL. `APP_URL` is optional: it defaults to the URL of the request.
- A Cron Trigger runs reconciliation every day at 01:00 UTC (09:00 Asia/Taipei). It only queries ECPay.
- `wrangler.toml` sets `ECPAY_ENV = "stage"`, so the Worker uses ECPay's public test merchant `3002607`. Never put real keys in `wrangler.toml`. For production keys, use `wrangler secret put` and a database with a unique index on the charge key.
- Free plan limits that matter here: 100,000 requests a day, 10 ms CPU time per request, 5 Cron Triggers. Signing a request takes far less than 10 ms.
- The Worker is public and has the Simulate buttons on. Anyone with the URL can create test subscriptions on the stage server.

```bash
npm run worker:dev      # local Worker on http://localhost:8787
npm run worker:check    # bundle without deploying (CI runs this)
npx wrangler login      # once, opens Cloudflare sign-in in the browser
npm run worker:deploy   # deploys ecpay-poc to <your-subdomain>.workers.dev
```

## Endpoints

| Method | Path | Use |
|---|---|---|
| GET | `/` | Demo page |
| GET | `/checkout/:tradeNo` | Auto-submit form to ECPay `AioCheckOut/V5` |
| POST | `/ecpay/first` | `ReturnURL`: first charge result. Replies `1|OK`. |
| POST | `/ecpay/period` | `PeriodReturnURL`: second charge onward. Replies `1|OK`. |
| POST | `/ecpay/result` | `OrderResultURL`: browser return. Display only, never grants access. |
| GET | `/api/state` | Plans, subscriptions, charges, callback log |
| GET | `/admin` | Admin page: subscribers, transaction log, retries |
| GET | `/api/admin` | Summary totals, subscribers, all charges, failed charges grouped into retry runs |
| POST | `/api/subscriptions` | `{ planId, email }` → pending subscription |
| POST | `/api/subscriptions/:tradeNo/reconcile` | Query ECPay and sync. Never charges. |
| POST | `/api/subscriptions/:tradeNo/cancel` | `CreditCardPeriodAction` `Action=Cancel`. Permanent. |
| POST | `/api/reconcile` | Reconcile all open subscriptions (the daily job runs this) |
| POST | `/api/dev/simulate` | `{ tradeNo, kind: "first"\|"period", success }`. Stage only. |

## Rules that the code enforces

- `TotalAmount` equals `PeriodAmount`, whole TWD. Plans are checked against the `PeriodType` / `Frequency` / `ExecTimes` limits (`src/plans.ts`).
- `MerchantTradeNo` is unique, alphanumeric, 20 characters max. `MerchantTradeDate` uses Asia/Taipei time.
- Every callback is checked with `CheckMacValue`. A bad value gets HTTP 400. A good one gets HTTP 200 and exactly `1|OK`.
- Callback processing is idempotent. Successful charges are keyed by `gwsr`, the first charge by trade number.
- Access is on only when the last charge has `RtnCode` `1`. A charge amount that differs from the plan does not activate.
- A failed first charge sets `first_failed`. ECPay starts no schedule, so the customer needs a new order.
- A failed period charge sets `past_due` (access off). Six failures in a row set `stopped`.
- A cancelled subscription never gets access back, even if a late callback arrives.
- `SimulatePaid=1` is ignored in production. Production refuses to start without real credentials. Dev tools are off in production.
- A daily reconciliation job queries every open subscription. It does not charge.

## Subscription states

| State | Access | Meaning |
|---|---|---|
| `pending` | off | Order created, no successful first charge yet |
| `active` | on | Last charge succeeded |
| `past_due` | off | A period charge failed |
| `first_failed` | off | First charge failed. Create a new order. |
| `stopped` | off | ECPay ended the schedule (for example after six failures) |
| `completed` | off | All `ExecTimes` charges ran |
| `cancelled` | off | We cancelled it at ECPay. Permanent. |

## Tests

```bash
npm test
```

Checked on ECPay's stage server on 2026-12-08:

- A signed order from this app opens ECPay's payment page with "每 1 日扣 1 次。每次扣款金額:30元".
- `QueryCreditCardPeriodInfo` answers with a JSON body but a `text/html` content type. An unpaid order returns `RtnCode` `10200047`.

The tests cover the signature (against ECPay's published example), plan rules, the checkout form, both callbacks, idempotency, failure handling, reconciliation, cancel, and production safety checks. ECPay API calls are mocked in tests.

## POC limits

- Storage is a JSON file (`data/db.json`) on NestJS and one JSON row in a Durable Object on the Worker. Use a database with a unique index on the charge key in production.
- No customer accounts or login. Access is a status flag only.
- No e-invoice. No plan change (that needs card binding, 綁定信用卡).
- `ReAuth` (retry a failed charge) is not wired. ECPay says it cannot be tested on stage.

## Open questions (from the handoff)

1. What does the subscriber receive each period?
2. Do users upgrade or downgrade mid-subscription? If yes, research card binding.
3. Can the client's ECPay account use recurring billing in production?
4. Does ECPay call `PeriodReturnURL` when a charge fails? The notification page says any `RtnCode` other than `1` is an error, which suggests yes. Confirm on stage.
5. How do we issue e-invoices for each charge?

## References

- Recurring payment: https://developers.ecpay.com.tw/2868/
- Recurring result notification: https://developers.ecpay.com.tw/5631/
- Recurring order query: https://developers.ecpay.com.tw/2892/
- Recurring order action (cancel): https://developers.ecpay.com.tw/2900/
- Signature: https://developers.ecpay.com.tw/2902/
- Test information: https://developers.ecpay.com.tw/64471/
