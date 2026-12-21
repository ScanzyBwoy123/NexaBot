# ByteHarbor integration preparation

Status: preparation branch only. This document does not change the running NexaBot service, existing account rows, WhatsApp sessions, volume, or deployment.

## Goal

Reuse the existing NexaBot Northflank process and its persistent `/data` volume. Keep the existing NexaBot Supabase project, account records, session manager, and authentication folders intact. Add a separate, explicitly scoped ByteHarbor integration rather than replacing NexaBot's current authentication or billing.

## Confirmed existing capabilities

- Each session is keyed by a UUID account ID.
- Session credentials are isolated below `NEXABOT_AUTH_DIR/<accountId>`.
- `POST /session/start`, `GET /session/status`, and `POST /pairing/request` already exist.
- `createSessionManager()` exposes `stopSession(accountId)`, although there is no customer stop route.
- Session manager receives `onAuthenticated` and `onReady` callbacks.
- Existing `/accounts/register` starts a NexaBot trial at registration time. That behavior must remain unchanged for legacy Nexabot users until the ByteHarbor-specific path is implemented and tested; ByteHarbor must not use this legacy registration route.
- NexaBot's Supabase REST helper is scoped to the `nexabot` schema. It must not be repointed to ByteHarbor's Supabase project.

## ByteHarbor integration boundary

Use a new route namespace, for example `/integrations/byteharbor/v1`, with a separate integration service module.

1. Verify the customer's ByteHarbor Supabase access token against the ByteHarbor Auth endpoint using a server-held ByteHarbor publishable/anon key. Reject unverified email accounts.
2. Resolve the requested ByteHarbor bot using the verified user's UUID and the ByteHarbor service-role client. Never trust a browser-supplied NexaBot account ID as proof of ownership.
3. Create or retrieve a NexaBot account using an idempotent server-side mapping. Store the resulting NexaBot UUID in a new `nexabot_account_id` column on `public.byteharbor_customer_bots`; enforce uniqueness. The NexaBot account's phone number must be normalized and bound to the bot before pairing.
4. Call the existing session manager with that NexaBot account UUID. Keep the auth directory unchanged.
5. Expose customer-scoped start, status, pairing-code, and stop routes. Each request must repeat ownership and subscription checks. Stop must call the existing `sessionManager.stopSession(accountId)`.
6. Do not expose admin, diagnostic, account-listing, token-rotation, or test-account endpoints through this integration.

## Pairing and trial activation

- Creating a ByteHarbor bot or NexaBot account must not start a trial.
- The phone number used for pairing is taken from the server-owned bot/account record, never from a pairing request body.
- A trusted NexaBot server event is emitted only after Baileys reports authentication and the credential store has persisted the authenticated credentials. The exact callback/persistence ordering must be verified in code before implementation.
- Send that event to a private ByteHarbor server endpoint using HMAC request signing, a timestamp, and replay protection. Do not use a browser callback.
- ByteHarbor performs one database transaction: normalize phone to E.164; HMAC it with the private phone secret; insert the hash into `byteharbor_private.trial_phone_claims`; and activate a 72-hour trial only if the unique insert succeeds. A conflict means the number has already consumed its lifetime trial and must use paid access. A transaction failure must roll back both the claim and trial activation.
- Do not store the raw phone number in the permanent trial-claim registry.
- If pairing succeeds for a previously claimed number, retain the connection identity but do not grant another trial. Require an active paid subscription before allowing the bot to run.

## Subscription enforcement

- ByteHarbor is authoritative for trial expiry and Paystack-verified paid status.
- NexaBot integration routes must ask ByteHarbor for current entitlement before starting/restarting a session and periodically reconcile active sessions.
- Payment activation must be based on verified Paystack server responses/webhooks, with idempotency. Never trust a browser payment-success redirect.
- When entitlement expires, stop only the mapped ByteHarbor customer's NexaBot session. Preserve credentials and customer configuration for renewal/restart.
- Legacy NexaBot accounts continue using the existing NexaBot subscription logic.

## Required ByteHarbor database work

A reviewed migration should:
- Add nullable `nexabot_account_id uuid` to `public.byteharbor_customer_bots`.
- Add a unique constraint/index on non-null NexaBot IDs.
- Add server-controlled pairing/trial fields if required, with no customer write policy.
- Keep `owner_id` as the source of customer ownership.
- Add a narrowly scoped private RPC for atomic phone-claim + trial activation. The RPC must be callable only by the trusted server role and must not expose phone hashes to anon/authenticated users.
- Preserve all existing RLS policies and unrelated application tables.

## NexaBot configuration to add later

Add only server-side environment variables, after implementation and review:
- ByteHarbor Supabase URL.
- ByteHarbor Supabase publishable/anon key for Auth token verification.
- ByteHarbor Supabase service-role key for server-side ownership and entitlement queries.
- ByteHarbor-to-NexaBot event signing secret (or a securely rotated shared HMAC secret).
- Existing `NEXABOT_AUTH_DIR=/data` remains unchanged.

Never place a service-role key or HMAC secret in GitHub Pages code, repository files, browser JavaScript, logs, or screenshots.

## Safe implementation order

1. Add and test the ByteHarbor server-side adapter and route tests without changing legacy routes.
2. Add the ByteHarbor database migration and atomic trial RPC; test duplicate claims and rollback behavior.
3. Add the signed pairing-authenticated event and verify that it fires only after credentials are safely persisted.
4. Add customer-scoped session controls and entitlement checks.
5. Update ByteHarbor customer UI to call the new routes using the signed-in user's access token.
6. Run tests against a dedicated test account and verify its isolated auth directory.
7. Review the full diff and configuration checklist with the owner.
8. Deploy only after explicit approval. Do not change volume mounts, storage paths, legacy records, or existing customer sessions.

## Known blockers before implementation

- Verify the exact Baileys event ordering and credential persistence point before treating `onAuthenticated` as proof of successful pairing.
- Decide how the existing NexaBot `accounts` table represents a ByteHarbor-linked account without granting it a NexaBot trial.
- Add a secure mapping operation that handles retries and concurrent bot creation.
- Add the ByteHarbor entitlement RPC/API and atomic trial activation before enabling any customer routes.
- Confirm Paystack webhook verification and idempotency against current ByteHarbor payment implementation.

## Additional account-lifecycle findings (2026-12-21)

The current implementation has two distinct NexaBot account stores:

- NexaBot Supabase `nexabot.accounts` records, which hold auth-user ownership and subscription fields used by the legacy API and expiry monitor.
- A local `accounts.json` registry under `NEXABOT_AUTH_DIR`, which holds the session account ID, normalized phone number, and a separate account token hash. The session manager uses the UUID as the identity for its isolated auth directory.

The legacy `/accounts/register` route writes both stores and immediately creates a 72-hour NexaBot trial for ordinary accounts. It must not be used by ByteHarbor. A ByteHarbor integration must create a pending NexaBot account record with no NexaBot trial entitlement, then create the matching local registry entry using the same UUID. The new route must not issue or expose a NexaBot local access token to the browser.

The local account service currently indexes accounts by phone number and serializes writes within one process. It has no ByteHarbor owner mapping and no explicit create-with-supplied-ID operation. Before adding routes, implement a narrowly scoped, idempotent operation that:

1. Checks whether the ByteHarbor bot already has a NexaBot account mapping.
2. Refuses to reuse an unrelated legacy account merely because its phone number matches.
3. Creates the NexaBot Supabase pending record and local registry entry with the same UUID, with safe compensation/retry behavior if either store write fails.
4. Prevents a phone number or NexaBot UUID from being mapped to multiple ByteHarbor bots.
5. Does not activate a NexaBot trial or expose the local token hash/token.

The credential callback change in this preparation branch now gates notification on Baileys marking credentials as registered and the queued credential save completing. This is a stronger signal than the previous callback, but it still requires an integration test using a dedicated test WhatsApp account before it is treated as the final production pairing event.

The ByteHarbor migration currently assumes `whatsapp_number` is stored as normalized international digits without a leading plus, matching NexaBot's `normalizePhoneNumber()` behavior. Verify that assumption against the customer onboarding form and any existing records before applying the migration. Do not rewrite existing customer numbers automatically.
