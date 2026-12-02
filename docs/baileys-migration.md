# NexaBot Baileys migration

NexaBot now uses the Baileys WebSocket transport instead of whatsapp-web.js and Chromium.

## Runtime

- Node.js 20+
- `@whiskeysockets/baileys` 6.7.24 (legacy CommonJS line)
- No Chromium, Puppeteer, Xvfb, or browser profile is required.

Baileys 7.0.0 introduces breaking changes and an ESM-only package entry point. NexaBot is currently CommonJS, so this migration pins the maintained 6.7.24 compatibility line rather than mixing a module-system conversion into the transport change. Re-evaluate the v7 migration separately after its API and dependency compatibility have been tested.

## Authentication storage

Each NexaBot account has its own Baileys auth directory:

`$NEXABOT_AUTH_DIR/<account-id>/baileys/`

The existing whatsapp-web.js LocalAuth data remains in its original `session-<client-id>` directory and is not read, converted, or deleted. The two authentication formats are incompatible. Each account must link WhatsApp again using a new pairing code after deployment. Keep the Northflank persistent volume mounted at `/data`; do not delete or recreate it.

## Pairing and session lifecycle

The backend creates one Baileys socket per registered NexaBot account. Pairing codes are requested through the existing authenticated `POST /pairing/request` endpoint. Credentials are persisted on `creds.update`, and transient socket closures are retried with bounded exponential backoff. A WhatsApp logout is not automatically retried.

## Operational cautions

Baileys is an unofficial WhatsApp Web client, not the official WhatsApp Business Platform. WhatsApp can change its protocol or restrict accounts using unofficial clients. Do not use it for unsolicited bulk messaging. Protect the persistent auth volume as it contains long-lived credentials and Signal keys.
