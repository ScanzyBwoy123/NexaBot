# NexaBot developer monitoring

The owner-only dashboard is available at `/admin.html` on the GitHub Pages site.

## Required Northflank environment variable

Set `NEXABOT_ADMIN_EMAILS` to a comma-separated allowlist of verified developer email addresses. This is checked on every admin API request after Supabase verifies the bearer token. Do not use customer emails here. If the variable is unset, all admin dashboard requests are denied.

Existing required variables remain:
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY` (server-side secret only)
- `ENABLE_PUBLIC_REGISTRATION=true`

## Monitoring scope

The dashboard lists registered accounts, trial and subscription states, expiry timestamps, bot connection state, and bot-session uptime. Host CPU and memory are reported for the shared NexaBot process only. They are not presented as per-customer CPU or memory because the current deployment runs multiple sessions in one shared process and cannot attribute those resources reliably to individual bots.

The admin event log records new customer registrations and confirmed expiry processing. Paystack subscription and payment events will be added with the payment integration.

## Expiry fault handling

If the database cannot verify an account's ownership/subscription record, the API returns `503 BILLING_VERIFICATION_PENDING` and does not stop the existing WhatsApp session or mark the account expired. The expiry monitor also leaves sessions running when its database query fails. A verified expired record can still be suspended.

## Security

- Admin APIs require a verified Supabase session and an exact email match against `NEXABOT_ADMIN_EMAILS`.
- Customer APIs remain scoped to the authenticated account owner.
- Admin endpoints never return WhatsApp auth files, pairing QR payloads, credentials, service keys, or raw session objects.
- Customers cannot access admin APIs or hosting provider controls.
