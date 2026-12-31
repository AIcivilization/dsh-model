<div align="center">

# dsh-model

**📅 Daily check-in credits claimed for you (15 products, plus your own) · 🆓 a free pool for eligible official API quotas · 🔁 one address for your models · 🧩 44 built-in sources plus custom endpoints**

Install once and all of this is taken care of. dsh gets a management page; without dsh, the command line does everything.

<p>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/AIcivilization/dsh-model" alt="MIT license"></a>
  <a href="https://www.npmjs.com/package/dsh-model"><img src="https://img.shields.io/npm/v/dsh-model?color=cb3837&logo=npm" alt="npm version"></a>
  <a href="https://github.com/AIcivilization/dsh-pick"><img src="https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/AIcivilization/dsh-pick/catalog/badge/dsh-model.json" alt="dsh-pick rank"></a>
  <img src="https://img.shields.io/badge/DeepSeek%20Harness-%E2%89%A5%200.2.0--rc.2-4176E6" alt="DeepSeek Harness ≥ 0.2.0-rc.2">
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="Platform: Windows / macOS / Linux">
  <img src="https://img.shields.io/badge/node-%E2%89%A5%2020-339933?logo=node.js&logoColor=white" alt="Node ≥ 20">
  <a href="https://github.com/router-for-me/CLIProxyAPI"><img src="https://img.shields.io/badge/engine-CLIProxyAPI%208.1.38-555" alt="Engine: CLIProxyAPI 8.1.38"></a>
</p>

English · [中文](README.md)

</div>

## ✅ Why dsh-model

| Capability | dsh-model |
|---|---|
| Connections | Official APIs and supported sign-in flows; each source labels its connection type, cost and risks |
| Request handling | **No rewriting requests to get around a vendor block**; a blocked route is reported and stopped |
| Where it works | One OpenAI-compatible endpoint for dsh, editors, scripts and other devices |
| Sources | **44 built-in sources**: free, subscription, local and pay as you go, plus custom endpoints |
| Free quota | **Free pool** `free/auto`: eligible official free quotas combined, earlier resets and expirations first; quotas that may switch to paid stay out by default |
| Check-in | 15 products plus custom services; supports multiple accounts and always-on VPS use |
| Transparency | No model relay server of our own or telemetry; network addresses are listed in the [egress list](docs/EGRESS.md) |

## 📅 1. Daily check-in: credits land on their own

**The most hands-off part: no more remembering to claim the daily check-in credits.**

| Product | How it connects | Every day |
|---|---|---|
| **Trae** | Detected automatically if Trae (desktop or the Trae CLI) is installed and signed in; nothing to do, so a VPS with the Trae CLI checks in too | Check-in credits (200 a day in testing) |
| **Qoder** | Paste a personal access token once (China or international) | That day's check-in credits |
| **WorkBuddy (China)** | Sign in once (several accounts are fine) | Check-in credits |
| **WorkBuddy International** | Sign in once (opens the international authorization page; several accounts are fine) | Check-in credits |
| **Doubao** (experimental) | On Mac / Windows click "Read from this computer" to use the account signed in to the Doubao app or a browser; or paste the cookie by hand (personal accounts only) | Daily trial credits |
| **OfficeAce** (Huawei Cloud, experimental) | Click "+ Add OfficeAce" and sign in to Huawei Cloud in the browser (works on a VPS too) | Daily points |
| **MiniMax Code** | Detected automatically if installed and signed in; when the sign-in expires, a check-in fails (e.g. the account is not eligible) or the app is not installed, click "Sign in again" / "+ Sign in to MiniMax Code" in the check-in card to switch accounts or sign in with a device code in a browser (also saved back to MiniMax Code) | Check-in credits (400 a day) |
| **WPS Lingxi** | Detected automatically if installed and signed in (Node ≥ 22.5) | Points (100 a day, 200 from day 7) |
| **Baidu DuMate** | Detected automatically if installed and signed in | Check-in credits |
| **AStudio** | Detected automatically if installed and signed in | Daily sign-in credits |
| **Huawei CodeArts** | Click "+ Sign in to Huawei CodeArts" and sign in in the browser (the browser must be on this computer); paste AK/SK on a VPS | Check-in points |
| **SenseTime Raccoon** | Paste the browser sign-in (the `xhx_token` cookie, valid 30 days; you are reminded to copy it again before it expires); once expired, "Sign in again" next to the failure lets you paste a new token (replaces the old one when there is a single account) | 300 credits a day; signing in that day keeps them for 7 days instead of 1 |
| **China Telecom TeleAgent** | Paste the browser sign-in once (the `x-token` cookie on agent.teleai.com.cn); copy it again after signing out there | Claims the daily 100 points in the points club; they only work inside TeleAgent |
| **Youdao LobsterAI** | Detected automatically (read-only) if the LobsterAI desktop app is installed and signed in here; or click "+ Sign in to Youdao LobsterAI" to authorise once in a browser (paste the callback address back on a VPS), or paste a token | Daily credits gift (100 credits a day) |
| **Tripo AI** (experimental) | Under "Paste check-in credentials", choose Tripo AI and the Studio site you use. Paste the `ory_kratos_session` cookie value. | [Tripo App](https://www.tripo3d.ai/product-doc/app) usually awards 50 credits daily and 150 on day 7 of a streak. The card shows the actual reward. |
| **Your own** | "+ Custom check-in service": copy the prompt so the dsh AI looks up the API, paste back its JSON, then paste the Cookie / token | Depends on the service |

- **Automatic by default**: done at a random 5–55 minutes after midnight Beijing time; failures retry an hour later; if the computer was off, it catches up within a minute of starting.
- **You can see it**: one line at the top of the settings page, "Checked in today: …", with a one-click "Check in all" for anything missed, plus a one-time notice in the corner of dsh.
- **Expired sign-ins are fixed in place**: a failed item has "Open Trae to sign in" (or the matching sign-in / paste-credentials button) and "Check in again" right next to it; for Trae it says which Trae app on this computer holds the expired sign-in. Any item can be stopped with "Stop" (no check-in offered, an old account, anything), and restored under Details.
- **What else this machine can do**: the card lists the supported products not set up here yet, each with "+ Add".
- **Move it to an always-on VPS**: "Copy check-in accounts to another machine" gives an encrypted text and a code to import on the VPS page (Qoder and Doubao; sign in to WorkBuddy and OfficeAce on the VPS itself, and Trae stays on the computer that has Trae).
- **Several accounts**: each product can have more than one. In the check-in card's Details: "+ Add a WorkBuddy China account" (approve through a link), "+ Add a WorkBuddy International account" (opens the international authorization page), "+ Sign in to Youdao LobsterAI" and "+ Add another Qoder account"; several Trae installs are checked in once per account automatically.
- **Paste credentials, check in from a VPS**: Lingxi, DuMate, AStudio, CodeArts, Raccoon, TeleAgent, LobsterAI, Tripo AI and your custom services take a pasted Cookie / token under "+ Paste check-in credentials" (several accounts each), so the app does not have to be on that machine.
- **Check-in only, credits untouched**: they stay on your account for use in each product's own app. Command line: `dsh-model checkin`.

### Setting up Tripo AI check-in (experimental)

We verified version 0.39.15 on a live international account. The Studio balance increased by 50 credits after check-in. We have yet to verify the China site with a live account.

1. Sign in to Tripo Studio on the [China](https://studio.tripo3d.com/) or [international](https://studio.tripo3d.ai/) site with your Tripo App account. In browser developer tools, open Application / Storage → Cookies and copy only the value of `ory_kratos_session`.
2. Choose **Tripo AI** under Daily check-in → Paste check-in credentials. Select the same site, paste the value and save. This attempts a check-in immediately and follows the Auto setting thereafter. Use "Sign in again" next to the account to update an expired cookie.
3. Verify the first reward in Tripo App. The app interface can change. Rewards are shared with Studio and tracked separately from the [monthly Studio allowance](https://www.tripo3d.ai/product-doc/studio/getting-started/pricing-credits). [Developer API credits](https://developers.tripo3d.ai/en/docs/introduction) have a separate balance.

## 🔁 2. Relay: one address, one key, every model

Your model sources each have their own API and sign-in. dsh-model puts them behind **one OpenAI-compatible address**:

- **Shows up in dsh**: every model, grouped by source, with nothing to configure.
- **Works in other tools**: Cline, Continue, Cherry Studio, scripts: anything that speaks the OpenAI API uses the same address and key.
- **Rate limits are not the end**: build a combo (say Codex → Kimi → Gemini) and the next model takes over on a rate limit, used-up quota or error.
- **Know where you stand**: plan usage with reset countdowns; success rate, latency, speed, token usage and cache hits per model; a "Recent requests" log where failed rows say why and what to do; and a notice when quota runs low.
- **Secure by default**: a key is always required, one per device, revocable any time; every sign-in happens on your own machine.
- **Laptop or server**: Windows, macOS, Linux; on a VPS (with [dsh-vps](https://github.com/AIcivilization/dsh-vps)) it opens an https address you can use from anywhere. Uninstall restores dsh's config byte for byte.

## 🆓 Free pool: one key for every provider's official free quota

ModelScope's daily free calls, Cloudflare's daily Neurons, OpenRouter's `:free` models, the free models of Zhipu / Spark / Qianfan / Hunyuan, the free tiers of Gemini and Groq… they all exist, spread over a dozen platforms. dsh-model turns them into **three models**:

| Model | Uses |
|---|---|
| `free/auto` | every free model, stronger ones first |
| `free/smart` | large models only |
| `free/fast` | small, fast models only |

- **Soon-to-expire first**: daily quotas → monthly → ones with an end date → always-free → local models as the last resort.
- **Moves on when one runs out**: a provider that hits its limit cools down until it resets (daily ones at midnight Beijing time, monthly ones on the 1st) and the next one takes over.
- **Reduces accidental charges**: new-user vouchers and quotas that "switch to pay as you go" stay **out** by default; adding one requires a token cap, and it is removed at 90% of that cap. Provider billing rules can change, so use provider-side budgets or limits too.
- **See what is left to claim**: the "Free quota" card lists every quota (cycle, the free amount the provider gives, requirements, end date), with "Claim" to open the official page and "Add key" to put it in the pool.
- **Finds new ones**: once a day it checks the quota catalog for new entries and connected platforms for new free models, and **asks you** before adding.
- **Add your own**: any OpenAI-compatible service, as many as you like; tick "free quota" and it joins the pool.
- Under **Free quota → Manage pool by source**, filter by source or search for a model. Check individual models or select all matches. Use “In pool” to remove them together or “Add to pool” to add or restore them. **Check each model’s official price first.** You pay for calls to paid models you add.

Check-in credits that only work inside a product (Trae, Qoder, MiniMax Code…) never go through the key; the check-in above claims them. Command line: `dsh-model free`.

## 🧩 3. Models: free or subscription, connect what you have

| Kind | Sources |
|---|---|
| **Free (suggested)** | **SiliconFlow** (reachable from China; some models free after identity verification), **Gemini** (if you can reach Google; the best free models) |
| Free · limited | **ModelScope** (about 2,000 calls a day), **Zhipu GLM** (GLM-4.7-Flash, GLM-4.6V-Flash), **iFlytek Spark** (Spark Lite), Tencent Hunyuan (hunyuan-lite), Baidu Qianfan (ERNIE Speed / Lite), Mistral, NVIDIA, Groq, OpenRouter (`:free` models) |
| Local | Ollama, LM Studio: appear once started, no sign-in; on another machine, use "Change address" |
| Subscription | Codex (ChatGPT Plus / Pro), Kimi Code, Grok, Muse, Devin: sign in from the management page |
| Free · daily | **Cloudflare Workers AI** (10,000 Neurons a day, stops when used up), **InternLM** (monthly credits during the beta), **SenseNova** (public beta credit pools, rolling 5-hour / weekly caps) |
| New-user / monthly credits (charge once used up) | SCNet (100M tokens), Ant Ling (¥10 a month), Tencent Cloud TokenHub (1M tokens), Alibaba Cloud Bailian, Volcengine Ark |
| China Telecom TeleAI | Paid | API key from the TeleAI model platform (token plan or usage); separate from TeleAgent points |
| Pay as you go | DeepSeek official, Alibaba Cloud Bailian (new users get about 1M free tokens per model), Moonshot, StepFun, Volcengine Ark, MiniMax, Huawei Cloud ModelArts, OpenCode Zen, any OpenAI-compatible service (add several) |

Every source is tagged Free / Free · limited / Paid; see [Sources and cost](#sources-and-cost) below. dsh-model only connects; it provides no quota of its own.

> WorkBuddy: since 2026-10 it recognises conversations sent by dsh and blocks them, so dsh-model uses it for check-in only and does not connect its models by default.


## Quick start

```bash
npm install -g dsh-model
dsh-model setup
```

On a dsh-vps server, use `sudo dsh-model setup`. On Windows, run it in a normal PowerShell or Command Prompt; no administrator rights needed.

`setup` is safe to re-run. It:

1. downloads and verifies the engine and runs it on `127.0.0.1:8317/v1`, with key auth enforced;
2. starts dsh-model's daemon (the management page, check-in and sign-ins run on it). Setup asks for no keys: for a free source we suggest **SiliconFlow** (reachable from China) or **Gemini** (if you can reach Google), added from the management page. WorkBuddy is used for check-in only; its models are not connected to dsh by default;
3. installs the management page into dsh and syncs the models into dsh;
4. on a VPS, also opens a public address `https://<dsh's domain>:9443/v1` (or `<IP>.sslip.io` when there is no domain).

### Linux without systemd

Run `dsh-model setup` as usual in Ubuntu on Android dsh-go (PRoot), containers, or WSL without systemd. When dsh loads the plugin, it starts any missing engine or bridge process and checks again every two minutes. If you stop the engine with `dsh-model service stop`, it stays stopped until you run `dsh-model service start`.

With `DSH_MODEL_SERVICE=none`, the standalone CLI skips service installation. The plugin still looks after local processes. To manage both processes yourself, also set `DSH_MODEL_NO_AUTO_SETUP=1` for dsh. For diagnostics, run `dsh-model service status` and `dsh-model bridge status`, or check `engine.stdout.log` and `bridge.stdout.log` in the data directory.

## Manage it in dsh: Settings → dsh-model

| Section | What it holds |
|---|---|
| **Daily check-in** | 15 products checked in automatically every day (or with one click); the card shows what you got today |
| **Free quota** | Which models are in the `free/auto` pool and the state of each quota (in use / cooling until / charges, not in the pool / not claimed), with "Claim", "Add key", "Look for new" and "+ Add a source" |
| **Endpoint** | Local and public addresses, each with a Copy button |
| **Sources** | One switch per provider: on connects (and signs in if needed), off pauses and keeps the sign-in. Each row is tagged Free / Free · limited / Paid and shows plan usage with reset countdowns, or remaining credits and the next batch to expire; a used-up plan shows when it comes back |
| **Models** | Pick which models of each source appear in dsh (5 suggested per source by default); the rest stay available through the endpoint; a "Test" button per model, plus "Test all" (asks first before testing paid ones) |
| **Combos** | Put several models in order and it becomes one model in dsh: the first is used, and the next takes over on a rate limit, used-up quota or error. Other tools use the model name `combo/<id>` |
| **Auto switch** | When a model is offered by several sources, dsh gets an "Auto switch (multiple sources)" group that moves to another source when one is rate-limited or failing |
| **Recent failures** | Failed requests in the last 24 hours: which model, why, and what to do (no conversation content kept) |
| **API keys** | OpenAI-style, one per device. Requests, success rate, latency and speed over 24 hours; copy, rotate, revoke |
| **Model stats** | Success rate, latency and speed per model |
| **Advanced settings** | Open the CLIProxyAPI Management Center for the engine used by dsh |
| **About** | Current and latest npm version; one-click Update and Uninstall (on a VPS these need root, so the commands are shown instead) |

After installing from the plugin marketplace, dsh-model sets itself up in the background as soon as dsh loads the plugin (the engine comes with npm, no GitHub needed), in about a minute; open this page to watch the progress, see why it failed, or click "Set up now" to try again. A machine where you ran `dsh-model uninstall` is not set up again automatically. A "Getting started" guide appears on a fresh install; a banner shows when the plugin was updated but dsh not restarted (one-click restart on dsh-vps); a low-quota notice appears in the corner of any dsh page. So installing dsh-model from the dsh plugin marketplace and opening this page is all it takes.

dsh-model does every sign-in itself. No provider CLI is installed and the server needs no browser:

- **WorkBuddy, Codex, Kimi, Grok, Muse**: open the link and approve; if a code is needed, the dialog shows it;
- **Devin, Claude, Antigravity**: these send the browser to a fixed local address that will not load. That is expected: bring the address back and press "Paste from clipboard".

If a source is signed in but has no usable plan (say, a Kimi account without Kimi Code), dsh-model detects it, hides its models in dsh and shows where to subscribe.

**Reasoning effort**: since 0.38.11 dsh-model turns on reasoning levels for models where it has proof: levels the WorkBuddy catalog states, or free models whose daily check measured that high really thinks more than low. If the provider rejects the parameter, they are taken back. For other models, in dsh go to Settings → Models, edit the dsh-model group, open "Custom settings", expand that model's "Model options", turn on "Reasoning levels", keep the levels the model supports (for example off, low, medium, high) and save. The model picker in the chat box then offers the effort, sent as `reasoning_effort`. Levels you set yourself are kept and never overwritten when dsh-model syncs (since 0.38.5). If the upstream rejects a level, pick another or turn it off.

> After updating dsh-model, restart dsh once so the management page picks up the new code. Model and switch changes need no restart.

### Manage the same engine in CLIProxyAPI

Under **Settings → dsh-model → Advanced settings**, click **Open panel**, copy the temporary code, then follow **Go to CLIProxyAPI** and paste it into **Management Key**. The bundled panel listens on loopback for 30 minutes. End the session early or open a new one to invalidate the old code. For remote access, forward the temporary port over SSH as shown in the settings. Only trusted administrators should use the panel, which can display upstream credentials.

Save providers, routes or aliases in the panel. dsh-model syncs available models from the running engine and respects existing model selections and the free-only filter. Unmapped models appear under **CLIProxyAPI**. Provider charges may apply. Changes usually appear within seconds after reload, with a follow-up check every 15 seconds.

Panel settings survive sync, key rotation, restarts and repair. dsh-model reserves the listener, TLS, management authentication, credentials directory and its own access keys. Conflicting saves are rejected. You can add separate access keys in the panel. Encrypted dsh-model backups exclude `engine.yaml`, so keep a secure copy of native settings when migrating.

## Sources and cost

| Source | Cost | Notes |
|---|---|---|
| WorkBuddy / WorkBuddy AI | Free | Credits come with the account. **Since 2026-10 WorkBuddy recognises conversations sent by dsh and blocks them**, so it barely works inside dsh; check-in still works |
| Ollama / LM Studio | Free | Models running on this machine; they appear once installed and started, no sign-in. Running on another machine on your network: "Change address" under Sources, or `dsh-model source base lmstudio http://192.168.1.20:1234` |
| Gemini (Google AI Studio), Groq | Free · limited | Paste a free API key; daily / per-minute limits apply |
| OpenRouter | Free · limited | `:free` models are free (about 50 requests a day) |
| SiliconFlow | Free · limited | Some small models are free after identity verification |
| Zhipu GLM | Free · limited | GLM-4.7-Flash and GLM-4.6V-Flash are free (newer Flash-named models such as GLM-5.3-Flash are paid); reachable from China |
| iFlytek Spark | Free · limited | Spark Lite is free with no token cap, 2 requests per second; use the console's APIPassword as the key |
| Baidu Qianfan | Free · limited | ERNIE Speed / Lite are free for now (rate limited) |
| ModelScope | Free · limited | About 2,000 calls a day (each model has its own cap; resets at midnight Beijing time); link an Alibaba Cloud account first and use your ModelScope access token |
| Tencent Hunyuan | Free · limited | hunyuan-lite is free (limited concurrency); new users get some free tokens |
| Mistral | Free · limited | Free Experiment plan with a verified phone number; free-tier requests may be used for training |
| NVIDIA (build.nvidia.com) | Free · limited | Free developer trial, rate limited per minute |
| Alibaba Cloud Bailian, Moonshot, StepFun | Paid | Official APIs; Bailian gives new users about 1M free tokens per model (Beijing region, about 90 days) |
| Volcengine Ark (Doubao models), MiniMax, Huawei Cloud ModelArts | Paid | Official APIs, just add a key; Ark and Huawei Cloud have free quotas for new users |
| Cloudflare Workers AI | Free · limited | 10,000 Neurons a day on the free plan, stops (no charge) when used up; the URL includes your account ID |
| InternLM | Free · limited | Monthly credits during the beta |
| AMD Token Lab (global) | Free · limited | Complimentary points with the AMD AI Developer Program, no card needed |
| Kilo, ZenMux, OrcaRouter | Free · limited | Models the platform marks free (priced at 0 or labelled Free); others pay as you go |
| SambaNova, Hugging Face, Ollama Cloud | Free · limited | Cannot charge without a card / on the free plan (you confirm before they join the pool) |
| SenseTime SenseNova | Free · limited | Public beta credit pools (rolling 5-hour and weekly caps); see your account page. It does not say whether it charges once used up, so it stays out of the free pool by default. SenseTime Raccoon itself has no public API and its credits only work inside Raccoon, so dsh-model only checks in for you |
| SCNet, Ant Ling, Tencent Cloud TokenHub | Paid | New-user / monthly credits, then your balance, so they stay out of the free pool by default |
| DeepSeek official, any OpenAI-compatible service | Paid | Paste an API key (and a URL for other services; add several, tick "free quota" to put one in the pool) |
| Codex | Paid | ChatGPT Plus / Pro |
| Kimi | Paid | Kimi Code plan |
| Grok | Paid | SuperGrok / X Premium+ |
| Muse | Paid | Muse Code plan |
| Devin | Paid | The free tier is refused in testing |
| OpenCode Zen | Paid | Pay as you go after a top-up; its free models only work inside the OpenCode app |
| Claude, Antigravity | High risk, hidden by default | The providers have banned third-party use before |

dsh-model only connects; it provides no quota of its own.

## Commands

| Command | What it does |
|---|---|
| `setup` | Install / repair everything (idempotent) |
| `sources` | Sources: switch, cost, sign-in state, usage |
| `source enable\|disable\|logout <source>` | Turn on (signing in if needed) / off / sign out |
| `key list\|add\|revoke\|rotate <name>` | Access keys, one per device |
| `checkin` | Check in now (15 products and your custom services; automatic daily by default) |
| `free [discover\|optin <source> <cap>\|optout <source>\|add <name> <url> <key> [--free <cycle>]]` | Free quota: overview, look for new ones, put a charging quota in the pool, add your own source |
| `combo list\|add <name> <model…>\|remove <id>` | Combos: try several models in order |
| `failures` | Failed requests in the last 24 hours, with advice |
| `stats` | Success rate, latency and speed by key, source and model |
| `status` / `doctor [--e2e]` | Overview / health checks |
| `models [sync]` | List models / sync them to dsh |
| `remote enable --via caddy\|ssh\|tailscale` / `remote disable` | Remote access (on a VPS, setup already enables caddy) |
| `engine version\|upgrade\|rollback` | Engine version |
| `logs [--bridge]` / `repair` | Logs / repair |
| `update [--to ver]` | Update to the latest npm version: program, dsh plugin and services together |
| `uninstall` | Clean uninstall |

Every command accepts `--lang zh|en` and `--json`.

## Architecture

```
dsh · editors · scripts ──Bearer key──▶ engine 127.0.0.1:8317/v1 (the only entry)
                                          │      ▲ VPS: Caddy https://<dsh domain>:9443
             ┌────────────────────────────┼─────────────────────────┐
             ▼                            ▼                         ▼
   subscription OAuth (Codex, Kimi…)   opencode/* (your key)   workbuddy/* → dsh-model's bridge
```

- The engine is [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) (MIT), version-pinned and sha256-verified. The WorkBuddy protocol layer is ported from [dsh-workbuddy-connect](https://github.com/corrinehu/dsh-workbuddy-connect) (MIT); the usage endpoints follow [CodexBar](https://github.com/steipete/CodexBar) (MIT).
- dsh-model writes only two things into dsh: the model providers and `refs.DSH_MODEL_API_KEY`. On uninstall they are restored byte for byte if nobody changed them.

See the [design doc](docs/DESIGN.md) (Chinese).

## Notes

- Meant for personal use: one account of your own per provider; do not use it to serve others.
- Some subscription sign-ins and check-in integrations use credentials or product interfaces outside their official clients and may be restricted by provider terms. Review the source-specific notice before enabling them.
- Windows 10 / 11 (x64, ARM64), macOS and Linux, Node ≥ 20.
- The engine ships with npm, so no proxy is needed: the engine (CLIProxyAPI) is split into per-platform npm packages, and installing dsh-model pulls only the one for your platform (npm has mirrors in China), so setup no longer needs GitHub. Only when no package exists for your platform does it fall back to downloading from GitHub: setup then uses the system proxy (Windows, macOS) or `HTTPS_PROXY` automatically, and you can pass `--proxy <url>` or download the file yourself and set `DSH_MODEL_ENGINE_ARCHIVE`.
- Data lives with DSH: it is kept in DSH's data folder (by default `~/.dsh/dsh-model`; a portable DSH keeps it in its own folder), so copying DSH takes it along; the pre-0.39.0 `~/.dsh-model` is moved there automatically. Before reinstalling the system or moving computers, export your settings under Settings → dsh-model → Data & backup (an encrypted file protected by a password you set) and import it afterwards; from the command line it is `dsh-model backup export` / `backup import <file>`.
- Windows: the background services start at sign-in with no window. If an antivirus blocks them (the program is gone or will not start), trust the dsh-model data folder (by default `%USERPROFILE%\.dsh\dsh-model`; for a portable DSH it is inside DSH's own data folder) and run `dsh-model repair`.

## Contributors

Thanks to the people whose reports made dsh-model better:

- [@389377616](https://github.com/389377616) identified the startup issue on Android dsh-go without systemd and provided reproduction steps and a suggested fix ([#13](https://github.com/AIcivilization/dsh-model/issues/13))
- [@jf888123](https://github.com/jf888123): reasoning effort in dsh ([#1](https://github.com/AIcivilization/dsh-model/issues/1))
- [@sirius0427](https://github.com/sirius0427): configurable address for Ollama / LM Studio on another machine ([#2](https://github.com/AIcivilization/dsh-model/issues/2))
- [@boyingliu01](https://github.com/boyingliu01): Trae check-in reads the Trae CLI sign-in, with the diagnosis and a patch ([#3](https://github.com/AIcivilization/dsh-model/issues/3))
- [@yan896455089-glitch](https://github.com/yan896455089-glitch) found that Zhipu’s `/models` omitted the free `glm-4.7-flash` and that matching names alone mislabeled the paid `glm-5.3-flash` as free ([#5](https://github.com/AIcivilization/dsh-model/issues/5), [v0.38.8](https://github.com/AIcivilization/dsh-model/commit/d678436105bea3efb478a7f4eb5428af518cca6c))
- [@a4you2163](https://github.com/a4you2163): data lives with DSH (portable-friendly, off the system drive), plus settings export / import ([#7](https://github.com/AIcivilization/dsh-model/issues/7))
- [@Simon404Error](https://github.com/Simon404Error) traced the failed “Stop checking in” and “Open the app to sign in” actions to two missing entries in the plugin allow list and provided a tested patch ([#8](https://github.com/AIcivilization/dsh-model/issues/8), [v0.39.5](https://github.com/AIcivilization/dsh-model/commit/e17d09274745af1ff8ddd4851339b17df5864e59))
- [@peng533-w](https://github.com/peng533-w) suggested grouping models by source, searching the list, and adding or removing free pool models in batches ([#9](https://github.com/AIcivilization/dsh-model/issues/9), [v0.39.6](https://github.com/AIcivilization/dsh-model/commit/8c6317569879b3168a3f5056b6e8d9d8dbe55327))
- [@MarissaHeloise](https://github.com/MarissaHeloise) showed that Windows services kept `DeepSeek Harness.exe` in use during desktop updates and suggested running them with a standalone `node.exe` ([#10](https://github.com/AIcivilization/dsh-model/issues/10), [v0.39.10](https://github.com/AIcivilization/dsh-model/commit/4d678bfb9932bdd30c78d676fb79d9457916a22a))
- [@stephenlzc](https://github.com/stephenlzc) compared the Kimi Code and gateway model lists, traced the missing Kimi K3.2 Flash entry to the catalog, and suggested a local catalog update ([#11](https://github.com/AIcivilization/dsh-model/issues/11), [v0.39.11](https://github.com/AIcivilization/dsh-model/commit/a1f84c1367020233ac5bf0547a12aaf10f99ba2f))

Questions or ideas are welcome as [issues](https://github.com/AIcivilization/dsh-model/issues).

## License

MIT
