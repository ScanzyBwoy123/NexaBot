# NexaBot Paystack setup

Billing is intentionally inactive until the server environment is configured. Never add a Paystack secret key to GitHub, the pairing page, or a browser-side environment variable.

## NexaBot host environment

Add these variables to the NexaBot backend service:

- `PAYSTACK_SECRET_KEY`: the Paystack secret key (`sk_test_...` for testing, then `sk_live_...` for production).
- `PAYSTACK_WEBHOOK_SECRET`: optional but recommended webhook signing secret generated in Paystack Developers → API configuration. It starts with `whsec_`.

The backend accepts Paystack's timestamped `Paystack-Signature` when the webhook secret is configured. It also supports the legacy `X-Paystack-Signature` using the secret API key.

## Paystack webhook

Configure this HTTPS webhook URL in the Paystack dashboard:

`https://p01--nexabot--6tbybh762pv4.code.run/billing/paystack/webhook`

Subscribe to successful charge events. The backend verifies the signature, reference, amount, and GHS currency before extending a NexaBot subscription.

## Customer checkout

Customers sign in to the NexaBot pairing page with their verified email. The backend initializes checkout using the email attached to that account and the server-calculated monthly amount. Paystack hosts the checkout page; customers can use the payment methods enabled on the Paystack account.

After checkout, the browser return is not treated as proof of payment. The backend verifies the transaction with Paystack and also processes the signed webhook. Duplicate success notifications are idempotent.

## Safe activation order

1. Merge the reviewed billing code.
2. Apply the NexaBot billing database migration.
3. Add the Paystack test secret to the NexaBot host.
4. Add the webhook URL in Paystack and configure its signing secret.
5. Run a test-mode payment and confirm that the account renews by one month.
6. Replace the test key with the live key only after test verification.

No key value should be sent in chat or committed to the repository.
