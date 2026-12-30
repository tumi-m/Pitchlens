# Paystack: selling match credits

One credit is one player tracking report on a full match. Match highlights (`/reel`) and the
20-second test are free. **No real Paystack transaction, sandbox or live, has been
run yet:** no merchant account or key has been supplied. The tests use stand-ins.

## Settings (vision worker, on Railway)

| Variable | Sandbox | Live |
| --- | --- | --- |
| `VISION_REQUIRE_CREDITS` | `1` | `1` |
| `PAYSTACK_SECRET_KEY` | your `sk_test_…` key | your `sk_live_…` key |
| `PAYSTACK_LIVE` | leave unset | `1` |
| `PAYSTACK_PRICE_CENTS` | `9900` (R99) | your price in cents, 100 to 1,000,000 |
| `PAYSTACK_CALLBACK_URL` | `https://pitchlens1.vercel.app/billing` | the same |

In the Paystack dashboard set the webhook URL, for test and live separately, to
`https://pitchlens1.vercel.app/api/payments/paystack/webhook`.

- With `VISION_REQUIRE_CREDITS` unset or `0`, analysis is free as before.
- A live key without `PAYSTACK_LIVE=1` is refused, so a key pasted by mistake charges
  nobody. `PAYSTACK_TEST_PRICE_CENTS` (the old name) still works in the sandbox only.
- Never paste a key into chat or commit it. Vercel needs no Paystack key.

## Prove it in the sandbox first

1. Set the sandbox column and redeploy. `/billing` shows the price and "Test mode".
2. On `/upload` a full match says it needs a credit. Buy one with Paystack's test card.
3. Start a match: the balance drops to 0. Cancel it: the credit comes back.
4. Resend the webhook from Paystack's dashboard: the balance must not change.
5. Refund the payment in full in Paystack: the credit goes and the payment reads
   "Refunded". *The refund message's exact fields come from Paystack's documentation
   and are unproven until this step passes.*
6. Open the site in another browser and move the credit there with the receipt.

Then switch to the live column and repeat steps 2 to 5 once with your own card.

## How it behaves

- The credit is taken when the analysis starts, once per match. A failed or
  cancelled analysis gives it back. An analysis cut off by a redeploy keeps it, and
  Retry uses it; deleting that match returns it. A new full re-analysis costs a credit.
- A full match without a credit is refused before the upload starts.
- Payment is confirmed by asking Paystack (reference, amount, currency, email, live or
  test), never by the return address alone. Webhooks need a valid signature. A payment
  can credit once, however often it is delivered.
- Test and live money live in separate files: `billing-test.sqlite3` and
  `billing-live.sqlite3` under `VISION_DATA_DIR`.
- Credits belong to a browser. The Paystack reference plus the paying email moves them
  to another one. Partial refunds and disputes are not automatic.

## Before taking real money

- Back up `billing-live.sqlite3` (SQLite's online backup; do not copy the file alone
  while the worker runs). It is the only record of who holds credits.
- Publish terms and a refund policy with your business's name and contact details.
- Settle the Ultralytics AGPL-3.0 question (DECISIONS.md): player tracking uses it, the
  highlights do not. AGPL allows charging, but you must offer users the worker's source
  code or buy a commercial licence.
- Replace every secret that was on Railway in October 2026.
