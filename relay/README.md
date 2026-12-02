# PiLight report relay

PiLight's laser test (Add Laser ▸ My laser won't connect, or Help ▸ Test My Laser…) sends its report here.
This Cloudflare Worker files it on GitHub as the **PiLight Reports** GitHub App, so testers need no GitHub
account:

- **Public issue** on `PiLight-issues`: the laser, PiLight version, computer, each step's answer and comment,
  what PiLight saw, and "Anything else". Labelled `laser-test` (+ maker, OS, `bug` if a step failed).
- **Private repo** `PiLight-reports`: `reports/<date>-<id>/report.json` (with the tester's email) and
  `laser-test.log` (the full connection log), plus a private issue with the email and links, so GitHub
  notifies you. The email and the log never go in the public issue.

Free: Cloudflare's free Workers plan, a free GitHub App and a free private repo. Nothing is stored at
Cloudflare. At most 5 reports a minute from one address.

## Setting it up (once)

1. **Private repo:** create `PiLight-reports` (private, with a README so it has a main branch):
   `gh repo create stevemakeseverything/PiLight-reports --private --add-readme`
2. **Label:** `gh label create laser-test -R stevemakeseverything/PiLight-issues --color 0052cc --description "Report from PiLight's laser test"`
3. **GitHub App:** github.com ▸ Settings ▸ Developer settings ▸ GitHub Apps ▸ New GitHub App
   - Name: `PiLight Reports` (or similar, if taken); Homepage URL: `https://github.com/stevemakeseverything/PiLight-issues`
   - Webhook: untick **Active**
   - Repository permissions: **Issues: Read and write**, **Contents: Read and write** (Metadata: read is automatic)
   - Where can it be installed: **Only on this account**
   - Create it. Note the **App ID** at the top of its page.
   - **Private keys ▸ Generate a private key**: a `.pem` file downloads. Keep it out of the repo.
   - **Install App** (left menu) ▸ Install ▸ **Only select repositories**: `PiLight-issues` and `PiLight-reports`.
4. **Worker:** in this folder,
   - `npm install`
   - `npx wrangler login` (opens Cloudflare in the browser)
   - put the App ID in `wrangler.toml` (`APP_ID = "123456"`)
   - `npx wrangler deploy` → prints the address, e.g. `https://pilight-reports.<you>.workers.dev`
   - `npx wrangler secret put APP_KEY < ~/Downloads/<the-app>.private-key.pem`
     (the key is sent to Cloudflare's secret store; it's never in the code), then delete the `.pem`
     or keep it somewhere safe.
5. **PiLight:** set `RELAY_URL` in `src-tauri/src/connlog.rs` to `https://…workers.dev/report` and rebuild.
   Until then, Send report saves a zip instead. To try a relay without rebuilding, start PiLight from a
   terminal with `PILIGHT_RELAY=https://…/report`.

## Checking it

- `npm test`: offline test (fake GitHub): what each repo gets; the email stays private.
- `npx wrangler dev`: runs the worker locally on port 8787 (no GitHub key: it refuses to file).
- `npx wrangler tail`: live log of the deployed worker.

If the key ever leaks: GitHub App settings ▸ revoke it, generate a new one, `wrangler secret put APP_KEY` again.
