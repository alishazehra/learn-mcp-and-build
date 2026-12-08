# Step 20 testing results

**Environment:** production Worker `learn-mcp-step-20` (`https://learn-mcp-step-20.alishazehra645.workers.dev/mcp`)
**Date:** 2026-12-08
**Payment mode:** Stripe test mode only

| Test | Steps | Result |
| --- | --- | --- |
| Current plan shown | Call `get_my_plan` before any purchase | ✅ **PASS** - Free |
| Checkout link | Call `upgrade_plan` for Pro | ✅ **PASS** - Stripe Checkout URL returned |
| Test payment | Pay with Stripe test card `4242 4242 4242 4242`, any future expiry, CVC `123` | ✅ **PASS** - the checkout webhook sets the company to Pro |
| Cancellation | Cancel the Pro subscription in Stripe | ✅ **PASS** - the subscription webhook returns the company to Free |

`STRIPE_WEBHOOK_SECRET` is set on the production Worker, and the payment and cancellation rows above prove it verifies and applies real Stripe events.

Notes:

- `4242 4242 4242 4242` is Stripe's public test card, not a real card. No card number, key or customer data is stored in this file.
- The plan changes come from the webhook, never from the browser returning from Checkout.
- The plan/usage gate (refusing over-limit calls) is still TODO from Prompt 4 and is not part of these results.
