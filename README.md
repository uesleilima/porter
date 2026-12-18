<p align="center">
  <img src="logo.png" alt="Porter" width="147" />
</p>

<h1 align="center">Porter</h1>

Porter is a Google Apps Script project that forwards incoming email from your main Gmail account to a dedicated assistant mailbox, and holds back security alerts, OTPs, password resets, OAuth notices, and auth links. Phrase rules cover English, Portuguese, and Dutch. Another language is included only when you add its phrases in `code.js`.

Approved emails are forwarded with the raw message attached as `original.eml` so `From`, `Message-ID`, and attachments are preserved. Blocked threads are labeled `agent/blocked` when running via the trigger.

## Flow

Porter runs on the main account. The assistant never opens that inbox. Approved mail is copied to the assistant mailbox, and the reply comes back as the main address.

```mermaid
flowchart TD
  arrive["A message arrives at main@gmail.com"] --> run["Porter runs on that account every 5 minutes"]
  run --> own{"Sent from one of your own addresses?"}
  own -->|Yes| skip["Skip it"]
  own -->|No| held{"Security alert, one-time code, password reset, or auth link?"}
  held -->|Yes| block["Label the thread agent/blocked and leave it in the main inbox"]
  held -->|No| fwd["Forward it to assistant@gmail.com with original.eml attached"]
  fwd --> read["The assistant reads only the assistant mailbox"]
  read --> reply["It replies to that forwarded message"]
  reply --> headers["To the original sender, From main@gmail.com, Bcc main@gmail.com"]
  headers --> back["The reply joins the original thread on main@gmail.com"]
  headers --> copy["Gmail also files the Bcc copy in the assistant inbox"]
  copy --> archive["Archive that copy and do not answer it"]
  archive -.->|"The next run treats it as your own mail"| skip
```

## What you need

A Google account. That is the whole requirement.

Gmail and Google Apps Script come with every Google account, and both are free. Porter runs as an Apps Script on the main account and forwards approved mail to a second Gmail address on a second free Google account. The 5-minute trigger runs on Google's servers, so the computer you used to install it can stay off.

Your mail stays in those accounts, under your control. The script runs as you. It reads and sends only through the Gmail API, and the only copy it makes is the forward into the assistant mailbox you created.

The `gcloud` and clasp commands in [Setup](#setup) only copy this repository onto that account. The Cloud project they create is a personal-mode project on the free tier. After `install`, day-to-day Porter is Gmail and Apps Script.

Any agent that can run a terminal can carry out that setup. The steps are ordinary CLI commands. Point the agent at this README and your two addresses. You still sign in to Google and confirm the send-as alias in the browser.

## Architecture & Motivation

- **Account isolation:** Instead of granting an AI assistant OAuth access to your main account (`main@gmail.com`), a dedicated mailbox (`assistant@gmail.com`) receives only approved messages. Global forwarding on the main account stays **disabled**.
- **Send-as alias & thread preservation:** On `assistant@gmail.com`, `main@gmail.com` is configured under **Send mail as** with **Treat as an alias** checked, an empty Reply-To, and set as the default reply address. Each forward copies `In-Reply-To` and `References` from the original message, is filed in that same thread, and attaches `original.eml`. The assistant replies to that forwarded message, with `From: Your Name <main@gmail.com>` and `Bcc: main@gmail.com`, so the reply joins the original conversation on the main account. Loop prevention skips own addresses. The prompt to paste into the assistant is below.
- **Why Apps Script instead of native Gmail filters:** Gmail's filter parser wraps negative search queries in `(-...)` and fails to reliably exclude security alerts, OTPs, and reset links across English, Portuguese, and Dutch while keeping normal `noreply@` receipts and travel emails.

## Gmail accounts

Porter needs two Gmail addresses, each on a free Google account. `main@gmail.com` is the inbox you read. `assistant@gmail.com` is the only mailbox the assistant opens. Create the assistant account, and the send-as alias below, before `configure` and `install`.

### 1. Create the assistant account

Create `assistant@gmail.com` in a browser profile of its own, separate from the profile you use for `main@gmail.com`. The two Google sessions then do not share a login.

- Use the account owner's real date of birth. A made-up date can lock the account behind an age check.
- Set the Google account name to a personal name. A name like "assistant" or "bot" is more likely to be treated as automated mail.
- Prefer a recovery address on another provider that already has two-factor authentication, so security mail for the assistant account stays off `main@gmail.com`. `main@gmail.com` can be the recovery address instead. Porter does not forward mail from `accounts.google.com`.

### 2. Send mail as the main address

On `assistant@gmail.com`, open **Settings → See all settings → Accounts and Import → Send mail as** and add `main@gmail.com`.

- **Name:** the name recipients should see.
- **Email address:** `main@gmail.com`.
- **Treat as an alias:** checked. Gmail treats the two addresses as the same person. Replies from other people arrive at `main@gmail.com`, Reply-To stays empty, and the main address stays off Cc.
- Leave **Specify a different reply-to address** unchecked. Replies then come back to `main@gmail.com`.

Gmail sends a confirmation to `main@gmail.com`. Open it in the main inbox and confirm the address. Then, still under **Send mail as**:

- Make `main@gmail.com` the default.
- Choose **Always reply from the default address**.

### 3. Leave forwarding off on the main account

On `main@gmail.com`, open **Settings → See all settings → Forwarding and POP/IMAP** and leave **Disable forwarding** selected. Porter sends each approved message. Gmail forwarding would copy the security mail and one-time codes that the script holds back.

## Assistant prompt

Paste this into the assistant that reads the dedicated mailbox. Replace both addresses with yours.

```
This inbox is assistant@gmail.com. It is a dedicated assistant mailbox, not my main inbox. A script on main@gmail.com forwards approved mail here and holds back security alerts, one-time codes, password resets, and sign-in links. Mail in this inbox arrived as a forward from that account. It was not written to this address.

Each forward is sent by the main account, so the visible sender is always me <main@gmail.com>. That address forwarded the mail. It is not the person who wrote it. The message body is a copy of the original. The attached original.eml is the raw message, and its From, To, Cc, subject, and Message-ID are the ones that matter.

Reply to that forwarded message. Do not compose a new email. A new email breaks the thread in the main inbox.

- To: the From address in original.eml. Include the original Cc recipients when the message was sent to more than one person.
- From: me <main@gmail.com>
- Bcc: main@gmail.com
- Leave the subject the reply tool sets.

If that reply then appears in this inbox, archive it and do not answer it. main@gmail.com is a send-as alias on this account, so Gmail also files the Bcc copy here. The script on the main account will not forward it again.
```

## Project Files

- `code.js` — Classifier rules (`classify`, `verdict`), Script Properties config (`configure`, `getConfig`), dry-run tester (`test`), trigger installer (`install`), and forwarding loop (`run`)
- `appsscript.json` — Apps Script manifest (`V8` runtime, `Europe/Brussels` timezone, `executionApi`, `oauthScopes`)
- `test/classify.test.js` — Node tests for `classify()`. They do not send mail
- `.clasp.json.example` — Shape of the local clasp binding. `scriptId` is the Apps Script project. `projectId` is the standard Cloud project id from the setup below. Copy it to `.clasp.json` and fill both in. Do not commit `.clasp.json`
- `.claspignore` — Keeps tests and tooling out of `clasp push`
- `LICENSE` — Apache License 2.0

## Configuration (Script Properties)

Email addresses are stored in Apps Script **Script Properties** (not in `code.js`), so the code can be shared safely without exposing personal addresses:

- `DEST_EMAIL` (**required**) — Destination assistant email address (e.g., `assistant@gmail.com`).
- `OWN_EMAILS` (*optional*) — Comma-separated own addresses/domains to skip for loop prevention. The script owner's email (`Session.getEffectiveUser().getEmail()`) and `DEST_EMAIL` are always included automatically.
- `ONLY_FROM` (*optional*) — Comma-separated allowlist of sender emails/domains; when empty, all non-blocked senders pass.

You can set these either in the Apps Script editor (**Project Settings → Script Properties**) or, after the setup below, from the CLI via `configure`:

```sh
clasp run configure -p '["assistant@gmail.com", "main@gmail.com"]'
```

## How Filtering Works

Phrase rules cover English, Portuguese, and Dutch. Those are the only languages included. Sender blocks, auth-like addresses, and reset or verify links still apply no matter the language. Subject and body phrases for any other language are included only when you add them in `code.js`.

`classify()` checks each message in this order:

1. **Sender & loop guards:** Skips own addresses, blocks known security senders in `BLOCKED_SENDERS`, blocks local-parts matching `BLOCKED_LOCAL` (`security`, `verify`, `auth`, `otp`, `2fa`, etc.), and enforces `ONLY_FROM` if configured.
2. **Subject-only patterns (`SUBJECT_ONLY`):** Blocks security/auth keywords in the subject, including Dutch compounds such as `accountbeveiliging` (excluding common non-alert terms like `information security` or `security lead`).
3. **Phrase patterns (`ANYWHERE`):** Blocks login alerts, temporary passwords, OTP/password reset phrases, suspicious activity alerts, identity checks (`verificar sua identidade`), and credential lifecycle events (e.g., new/added/revoked API, SSH, GPG, or access keys/tokens). A fraud footer such as "we never ask you to reveal security codes" is ignored unless a real code follows it.
4. **Numeric OTPs (`OTP`):** Blocks 4–8 digit codes (or `NNN NNN`, excluding years) near security/verification code words while ignoring postal, tracking, order, and promo/discount code phrases.
5. **Auth links (`LINK`):** Blocks password-reset, magic-link, account-activation, and email-verification URLs, including slash-separated paths such as `/reset/password` and `/verify/email`.

## Setup

### Prerequisites

The running script needs only the free Gmail and Apps Script on your Google account. Install these two CLIs to copy this repo onto that account. An agent with a terminal can run the commands below. You approve each Google sign-in when the browser opens.

- [Google Cloud CLI](https://cloud.google.com/sdk/docs/install) (`gcloud`), to select the Cloud project and enable its APIs.
- [clasp](https://github.com/google/clasp) (`npm install -g @google/clasp`), to create, push, and run the Apps Script project.

```sh
gcloud --version
clasp --version
```

Use one Google account for `gcloud` and clasp. That account owns the Cloud project and the Apps Script project. It is `main@gmail.com` from [Gmail accounts](#gmail-accounts). Create `assistant@gmail.com` and the send-as alias before the `configure` and `install` commands below.

`clasp create` and `clasp push` need the user-level Apps Script API switch. `clasp run`, `clasp logs`, and `clasp deploy` also need a standard Cloud project with the Apps Script API enabled, linked to the script, and a Desktop OAuth client from that project. Create the Cloud project first. Google only accepts the link after the script exists, so the link is the first step after `clasp create`.

`gcloud iam oauth-clients` cannot request `https://mail.google.com/`. Create the Cloud project and the Desktop OAuth client together with [Quick setup for personal use](https://developers.google.com/workspace/guides/configure-mcp-servers#quick-setup).

### 1. Sign in to gcloud

```sh
gcloud auth login
gcloud auth list
gcloud config set account you@gmail.com
```

`gcloud config` can still name a project after the credentials are gone. `gcloud auth list` has to show the account you will use below.

### 2. Create a Cloud project for personal use

Create the project with [Quick setup for personal use](https://developers.google.com/workspace/guides/configure-mcp-servers#quick-setup). Personal mode makes a project and an OAuth client that work only for your Google Account, with no separate consent screen and no app verification. The project stays on the free tier.

clasp uses a localhost redirect, so open [personal mode](https://console.cloud.google.com/auth/overview/personal) while signed in as the same account as `gcloud auth login` and set the application type to **Desktop app**. The page defaults to a Web application client, which clasp cannot use.

1. In **Select Project**, click **Create a new project** and finish the project form. To reuse one, select an existing personal-mode project.
2. If the console reports that you lack `resourcemanager.projects.create`, select a project you already own, or ask an administrator for the Project Creator role (`roles/resourcemanager.projectCreator`). The guide links the details.
3. Name the OAuth client, agree to the Google API Services User Data Policy, and continue.

The page creates the project, enables the core Workspace APIs and MCP services, and creates the Desktop client. Download the client JSON when it is offered. The repo ignores `client_secret*.json`.

Personal mode does not enable the Apps Script API or Cloud Logging. Point `gcloud` at the new project and enable those:

```sh
gcloud config set project PROJECT_ID
gcloud services enable script.googleapis.com logging.googleapis.com
gcloud projects describe PROJECT_ID --format='value(projectNumber)'
```

Keep both values:

- `PROJECT_ID` goes in `.clasp.json` as `projectId`. clasp uses it for Cloud Logging and the API console.
- The project **number** is what the Apps Script settings page asks for when you attach the project.

### 3. Turn on the Apps Script API for your user

Open [Apps Script user settings](https://script.google.com/home/usersettings) and turn **Google Apps Script API** on.

This switch lets clasp call `script.google.com` as you. `gcloud services enable script.googleapis.com` is a separate switch on the Cloud project. `clasp create` fails until the user setting is on.

### 4. Log clasp in with that Desktop client

Use the client JSON downloaded in step 2. If the page did not save a file, open [Google Auth Platform → Clients](https://console.cloud.google.com/auth/clients) for `PROJECT_ID` and download the Desktop client.

From this directory, so clasp can read the manifest:

```sh
clasp login --creds client_secret_XXXX.json --use-project-scopes --include-clasp-scopes
```

`--use-project-scopes` requests the scopes in `appsscript.json`. `--include-clasp-scopes` also requests the scopes clasp needs to push, deploy, and read logs (`script.projects`, `script.deployments`, `script.webapp.deploy`, `drive.file`, `drive.metadata.readonly`, `service.management`, `logging.read`, `cloud-platform`, and the userinfo scopes). Approve the consent screen as the same account.

### 5. Create the Apps Script project

`clasp create` writes `.clasp.json` and then pulls the new script into the current directory, which replaces a local `appsscript.json`. Create it in an empty directory, then bring only `.clasp.json` back.

```sh
mkdir -p /tmp/porter-bootstrap
cd /tmp/porter-bootstrap
clasp create --title "Porter" --type standalone
```

Copy that `.clasp.json` into this repo and set `projectId` to `PROJECT_ID` from step 2. `rootDir` stays `""`.

### 6. Attach the Cloud project to the script

Open `https://script.google.com/home/projects/SCRIPT_ID/settings` (the `scriptId` in `.clasp.json`). Under **Google Cloud Platform (GCP) Project**, choose **Change project**, paste the project **number** from step 2, and confirm.

Writing `projectId` into `.clasp.json` does not attach the script. The settings page does.

### 7. Push, deploy, configure, and install

```sh
npm test

clasp status
clasp push --force

# API executable deployment used by clasp run
clasp deploy -d "execution api"
```

The first `clasp push` needs `--force` because the manifest in this repo replaces the empty manifest created with the script. A later manifest change needs `--force` again when the shell cannot ask for confirmation.

Open `https://script.google.com/home/projects/SCRIPT_ID/edit`. In the function list, choose `test` and click **Run**. Google opens an authorization dialog for this script. Review the permissions and allow them as `main@gmail.com`. That dialog is how the script receives access to Gmail. The clasp login in step 4 authorizes the CLI. `clasp run` and the 5-minute trigger can use Gmail only after this dialog is accepted.

This first **Run** can stop with `Missing DEST_EMAIL`. The permission grant is already saved. Set the destination and install the trigger:

```sh
# Save Script Properties (destEmail, optional ownEmails, optional onlyFrom)
clasp run configure -p '["assistant@gmail.com", "main@gmail.com"]'

# Dry-run classification against recent emails (logs only, sends nothing)
clasp run test

clasp logs

# Activate the 5-minute forwarding trigger
clasp run install
```

## Notes

- `clasp push` updates the script the 5-minute trigger runs. Push finished code. `clasp deploy` creates the API executable deployment that `clasp run` calls.
- Adding a scope to `appsscript.json` does not take effect until you log in again with `--use-project-scopes` and accept the new scope. The personal-mode client has no separate consent screen to edit.
- `npm test` runs the classifier checks. GitHub Actions runs the same command. It does not push to Apps Script.
- `.claspignore` stops `test/**` from being uploaded. Any other `.js` file in the project is part of the live script.
- Never commit `.clasprc.json`, `client_secret_*.json`, or `.clasp.json`.
