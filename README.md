# Selective Email Forwarding (Apps Script)

Google Apps Script project that selectively forwards incoming emails from your main Gmail account to a dedicated assistant mailbox while blocking security alerts, OTPs, password resets, OAuth notices, and auth links.

Approved emails are forwarded with the raw message attached as `original.eml` so `From`, `Message-ID`, and attachments are preserved. Blocked threads are labeled `agent/blocked` when running via the trigger.

## Architecture & Motivation

- **Account isolation:** Instead of granting an AI assistant OAuth access to your main account (`main@gmail.com`), a dedicated mailbox (`assistant@gmail.com`) receives only approved messages. Global forwarding on the main account stays **disabled**.
- **Send-as alias & thread preservation:** On `assistant@gmail.com`, `main@gmail.com` is configured under **Send mail as** with **Treat as an alias** checked, an empty Reply-To, and set as the default reply address. Because approved inbound emails carry `original.eml`, the assistant's Gmail API tool can extract the original `From` and `Message-ID`, set `In-Reply-To` / `References` and `From: Your Name <main@gmail.com>`, and `Bcc: main@gmail.com` to mirror sent replies back to the main inbox (loop prevention skips own addresses automatically).
- **Why Apps Script instead of native Gmail filters:** Gmail's filter parser wraps negative search queries in `(-...)` and fails to reliably exclude security alerts, OTPs, and reset links across English, Portuguese, and Dutch while keeping normal `noreply@` receipts and travel emails.

## Project Files

- `code.js` — Classifier rules (`classify`, `verdict`), Script Properties config (`configure`, `getConfig`), dry-run tester (`test`), trigger installer (`install`), and forwarding loop (`run`)
- `appsscript.json` — Apps Script manifest (`V8` runtime, `Europe/Brussels` timezone, `executionApi`, `oauthScopes`)
- `.clasp.json` — Local `clasp` project & GCP binding (`scriptId` and `projectId`, specific to your own script instance)

## Configuration (Script Properties)

Email addresses are stored in Apps Script **Script Properties** (not in `code.js`), so the code can be shared safely without exposing personal addresses:

- `DEST_EMAIL` (**required**) — Destination assistant email address (e.g., `assistant@gmail.com`).
- `OWN_EMAILS` (*optional*) — Comma-separated own addresses/domains to skip for loop prevention. The script owner's email (`Session.getEffectiveUser().getEmail()`) and `DEST_EMAIL` are always included automatically.
- `ONLY_FROM` (*optional*) — Comma-separated allowlist of sender emails/domains; when empty, all non-blocked senders pass.

You can set these either in the Apps Script editor (**Project Settings → Script Properties**) or from the CLI via `configure`:

```sh
clasp run configure -p '["assistant@gmail.com", "main@gmail.com"]'
```

## How Filtering Works

`classify()` checks messages across English, Portuguese, and Dutch in order:

1. **Sender & loop guards:** Skips own addresses, blocks known security senders in `BLOCKED_SENDERS`, blocks local-parts matching `BLOCKED_LOCAL` (`security`, `verify`, `auth`, `otp`, `2fa`, etc.), and enforces `ONLY_FROM` if configured.
2. **Subject-only patterns (`SUBJECT_ONLY`):** Blocks security/auth keywords in the subject, including Dutch compounds such as `accountbeveiliging` (excluding common non-alert terms like `information security` or `security lead`).
3. **Phrase patterns (`ANYWHERE`):** Blocks login alerts, temporary passwords, OTP/password reset phrases, suspicious activity alerts, identity checks (`verificar sua identidade`), and credential lifecycle events (e.g., new/added/revoked API, SSH, GPG, or access keys/tokens). A fraud footer such as "we never ask you to reveal security codes" is ignored unless a real code follows it.
4. **Numeric OTPs (`OTP`):** Blocks 4–8 digit codes (or `NNN NNN`, excluding years) near security/verification code words while ignoring postal, tracking, order, and promo/discount code phrases.
5. **Auth links (`LINK`):** Blocks password-reset, magic-link, account-activation, and email-verification URLs, including slash-separated paths such as `/reset/password` and `/verify/email`.

## Setup & Common `clasp` Commands

For a new user setting this up on their own Google account:

1. Create an Apps Script project (or `clasp create`) and bind it to a standard GCP project with the **Apps Script API** enabled.
2. Authenticate `clasp` with your Desktop OAuth client and project scopes:
   ```sh
   clasp login --creds /path/to/client_secret.json --use-project-scopes --include-clasp-scopes
   ```
3. Push files, configure your destination email, test, and install the 5-minute trigger:
   ```sh
   # Check tracked vs untracked files
   clasp status

   # Pull remote changes / push local changes
   clasp pull
   clasp push

   # Save Script Properties (destEmail, optional ownEmails, optional onlyFrom)
   clasp run configure -p '["assistant@gmail.com"]'

   # Dry-run classification against recent emails (logs only, sends nothing)
   clasp run test

   # View Cloud Logging output
   clasp logs

   # Activate the 5-minute forwarding trigger
   clasp run install
   ```

## Notes

- After manifest/API updates, create or update a deployment with `clasp deploy` (or `clasp redeploy`).
- `README.md` is ignored by `clasp push` automatically because `clasp` only uploads `.js`/`.gs`, `.html`, and `appsscript.json`.
- Never commit `.clasprc.json`, `client_secret_*.json`, or `.clasp.json` (if keeping your personal `scriptId` private) to a public repository.
