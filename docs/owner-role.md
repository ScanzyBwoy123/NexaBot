# NexaBot owner identity

NexaBot supports one explicit owner identity through the `OWNER_ID` environment variable.

Set `OWNER_ID` to the owner's WhatsApp phone number in international digits-only format, for example:

```text
OWNER_ID=233554279349
```

The owner role is distinct from developer and deployer roles. The configured owner can use owner-only, developer-only, and deployer commands. Developer and deployer identities do not gain owner-only access.

Keep `OWNER_ID` private and configure it in the hosting provider's environment variables. No WhatsApp session credentials or existing authentication data need to be changed.
