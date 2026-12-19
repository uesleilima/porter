# AGENTS.md

Porter forwards approved Gmail to a dedicated assistant mailbox. `porter.js` runs on the main account via a 5-minute trigger. It reads new mail from the Gmail History API, forwards approved mail with an origin block and the raw message attached as `original.eml`, and blocks security alerts, OTPs, password resets, and auth links in English, Portuguese, Dutch, German, Spanish, and French.

## Layout

- `porter.js` is the whole Apps Script project: `classify`, `configure`, `test`, `install`, `uninstall`, and `run`.
- `test/load.js` loads `porter.js` in a Node `vm` with fake Apps Script services (`Utilities`, `PropertiesService`, `UrlFetchApp`, ...). Tests send no mail and call no Google API.
- `test/classify.test.js` checks `classify()` with table-driven cases. `test/mime.test.js` checks the forward's MIME and header helpers. `test/run.test.js` drives `configure`, `install`, `uninstall`, and `run` against a fake Gmail REST API, including history, resync, and the `agent/forward` release. `test/push.test.js` fails if `clasp push` would upload anything besides `porter.js`.
- `appsscript.json` is the manifest (V8, `Europe/Brussels`). `.claspignore` drops `test/**` on push. Any other `.js` file in the repo is uploaded and becomes part of the live script.
- Addresses live in Script Properties (`DEST_EMAIL`, optional `OWN_EMAILS`, `ONLY_FROM`, `SKIP_LABELS`, `KEEP_SENT`), not in source. Run state lives there too: `history_id`, `q_*` queue, `done` (latest 400 handled ids), `f_*` failure counts, `r_*` releases, `d_*` Sent copies to delete, `label_*` label ids.

## Setup

`gcloud` is required. clasp is a pinned devDependency: run `npm install`, then call it as `npx clasp` (npm scripts find it on their own). Use the same Google account for both.

Prefer `gcloud` for the initial Cloud project: sign in, set the account and project, enable `script.googleapis.com` and `logging.googleapis.com`, and record the project number. The Desktop OAuth client is the exception. Create it as a Desktop app with personal-mode quick setup, because `gcloud iam oauth-clients` cannot request `https://mail.google.com/`. Use clasp only after that project exists. Log in with `npx clasp login --creds client_secret_*.json --use-project-scopes --include-clasp-scopes`, even when clasp says it is already logged in. Then check that `npx clasp show-authorized-user` reports `(user-provided)`. clasp's shared client can push, but `clasp run` returns 403 with it and Google blocks its Gmail consent.

## Classifier

`classify(message, { own, onlyFrom })` returns `null` to forward, or a reason string (`own`, `sender`, `not allowlisted`, `subject: …`, `phrase: …`, `numeric code`, `auth/reset link`).

Patterns run on lowercased text with accents and punctuation stripped. Keep subject-only rules from blocking receipts, ignore fraud footers that do not contain a real code, and leave tracking, postal, order, and promo codes alone. Add a failing test in `test/classify.test.js` before changing a rule.

## Checks

`npm test` is the local and CI check. `npm run push` runs it before `clasp push`; use it instead of a bare `clasp push`. Do not push, `clasp deploy`, or `clasp run` unless asked. A push updates the script the trigger already runs.

`.github/workflows/deploy.yml` runs `npm run push -- --force` on every push to `main`, in the `personal` GitHub environment. That environment allows only `main` and needs reviewer approval, and it holds the `CLASPRC_JSON` and `SCRIPT_ID` secrets. Pushing to `main` therefore deploys once the run is approved. Run `gh` against this repo as the `uesleilima` account.

Never commit `.clasp.json`, `.clasprc.json`, or `client_secret*.json`. Adding an OAuth scope requires a new clasp login with `--use-project-scopes`.
