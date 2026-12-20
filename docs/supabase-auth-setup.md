# NexaBot Supabase Auth setup

NexaBot uses the existing Dangote Supabase project. Do not create another project.

## Northflank environment

Set these variables on the NexaBot service. After deployment, open the API health endpoint at `https://p01--nexabot--6tbybh762pv4.code.run/health`; it should return `authConfigured: true`.

- `SUPABASE_URL=https://dchmgbhywyvprnhcjuma.supabase.co`
- `SUPABASE_SERVICE_ROLE_KEY=<the project's server-side service_role key>`
- `ENABLE_PUBLIC_REGISTRATION=true`

Get the service-role key from Supabase Project Settings → API Keys. Keep it in Northflank secrets only. Never put it in GitHub, the Pages frontend, or a chat message. The frontend uses the publishable key already configured in `docs/index.html`.

## Supabase API schema

In Project Settings → API, make sure `nexabot` is included in the exposed schemas so the server can access the dedicated `nexabot.accounts` table through PostgREST. Keep the table's RLS enabled and do not add public/anon write policies. The server uses the service-role key.

## Supabase Auth

In Authentication → URL Configuration:

- Site URL: `https://scanzybwoy123.github.io/NexaBot/`
- Additional Redirect URL: `https://scanzybwoy123.github.io/NexaBot/`

In Authentication → Sign In / Providers → Email:

- Enable email/password sign-in.
- Keep email confirmation enabled.

Configure custom SMTP under Authentication → SMTP Settings before inviting public users. Supabase's built-in email service is only for limited testing and does not deliver to arbitrary customer addresses. Password reset and verification links use the GitHub Pages URL above.

## Account rules

- Developer and designated test WhatsApp numbers remain lifetime-free.
- Other newly registered numbers receive one 72-hour trial, created once and never restarted by duplicate registration.
- A WhatsApp number already linked to another Auth user cannot be claimed.
- Legacy local accounts without a matching Auth link require a controlled migration; they are not automatically claimed.
- Expired trials/subscriptions are marked expired and their live WhatsApp session is stopped. Session credentials and account data are retained.
- Payment activation is not enabled yet. Paystack setup follows after the Auth deployment is verified.
