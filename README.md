# Agentic Job Scanner

Paste a job posting and your resume. Get **Apply**, **Stretch** or **Skip**, with evidence quoted from your resume, tailoring suggestions that use only your own resume lines, and a step-by-step audit trail. It screens only: it never applies to a job, never contacts anyone and never pushes to any repository.

**Live demo: https://agentic-job-scanner.vercel.app** (default mode runs in your browser and sends nothing)

It is a bounded agentic workflow. A code planner picks the next tool from a fixed registry. A language model (Google Gemini) is used at three bounded points: extracting facts from the posting, grounding evidence in the resume and choosing resume lines to lead with. Code owns the verdict, and the model can only make a verdict more cautious, never less.

![Page with a sample posting and resume loaded](docs/img/01-input.jpg)

![Resume file loaded in the browser, with the verdict and audit trail](docs/img/02-upload.jpg)

![Result: Apply verdict, quoted evidence, tailored resume lines and audit trail](docs/img/03-result.jpg)

All screenshots use fictional sample data from `samples/`.

## Try it in 60 seconds

1. Open the live demo.
2. Press **Try a sample** to fill both boxes with fictional text, or paste your own job description and resume. You can also upload a resume file (`.docx`, `.txt` or `.md`, up to 2 MB). Parsed in your browser. The file is not uploaded.
3. Press **Screen this posting**.

Resume upload is in this repository and passes the real-browser smoke test. The deployed site did not have the upload control when last checked, so upload ships with the next deploy.

## What you get

- **A verdict**: Apply, Stretch or Skip, with the reasons that produced it.
- **Evidence**: each claim about your fit carries a verbatim quote from your resume. Requirements your resume does not show are listed as gaps, not claimed.
- **Tailoring suggestions**: resume lines to lead with, copied unchanged from your resume. Nothing is added or reworded.
- **An audit trail**: every step the workflow ran, with its status and timing.

## Privacy at a glance

- Default mode (c, mock) runs entirely in your browser and sends nothing.
- A resume file is read in your browser. It is not uploaded, and no network request is made while it is read.
- **Remember my resume in this browser** is off by default. When ticked, only the resume text (never a file name) is kept in this browser's `localStorage`.
- In modes (a) and (b), text goes to Google's Gemini API. In mode (b), the detected company name also goes to Wikidata.

Privacy notice shown on the page before first use:

> In modes (a) and (b), the job text, resume text and criteria you paste are sent to Google's Gemini API to produce the screening. We do not store or log them. Google's free-tier terms may let Google retain and use submitted content. Do not paste anything you are not willing to send to Google. Mode (c) sends nothing.

## Why it is built this way

- **Code decides, the model only tightens.** Pay, years, level, title, funding and conflict checks are plain code. Model output is schema-validated and can only make a verdict stricter.
- **Quotes as proof.** Every resume claim shown has a verbatim resume quote, checked by code. Anything that does not match is dropped.
- **Zero npm dependencies.** Node 22 only. The fit scoring is a vendored, hash-checked copy of an MIT-licensed fit-checker.
- **One shared core.** The same `src/core` serves the CLI, the serverless function and the browser, and a parity test checks they agree.
- **Tested.** `node --test test/` ran 361 tests at the last measured run (359 passed, 2 skipped because they need a private scanner). See "Tests and checks".
- **A real incident, and the guard it produced.** A Node-only module that uses `Buffer` made it into the browser bundle and left every button on the live page dead. Stubbed-DOM tests did not catch it. Now a test scans `web/public/**` for Node-only APIs and evaluates the bundle in a clean context, and a real-browser smoke test drives the page.

A longer case study is in [docs/PROJECT-WRITEUP.md](docs/PROJECT-WRITEUP.md).

## Supported resume formats

| Format | Status | Notes |
|---|---|---|
| `.docx` | Supported | Read in the browser with a small built-in reader. Limits: 2 MB file, 5 MB of XML, 1000 entries. Encrypted and ZIP64 files are refused |
| `.txt`, `.md` | Supported | Read as text |
| PDF | Not supported yet | Reliable PDF text extraction needs a large library, which would break the zero-dependency rule. Export to `.docx` or paste the text. Open decision: [docs/DESIGN.md](docs/DESIGN.md) section 25 |
| RTF, legacy `.doc` | Not supported yet | Save as `.docx` or paste the text |

Text longer than 20,000 characters is cut to 20,000 and the page says so.

## Modes

| Mode | Runs where | Sends text to | Limits |
|---|---|---|---|
| (c) Mock (default) | Your browser | Nothing | None |
| (a) Your own Gemini key | Your browser | Google | Your own key and quota |
| (b) Owner key | Server (`/api/screen`) | Google, and the company name to Wikidata | 5 screenings per IP per day and a daily global cap (default 150, set to 60 on the live demo). Gemini free-tier quotas are not verified |

## Architecture

```mermaid
flowchart LR
  subgraph FE[Front ends]
    CLI[CLI src/cli/main.mjs]
    BR[Browser page web/public]
    FN[Vercel function api/screen.mjs]
  end
  subgraph CORE[src/core: isomorphic, no fs or process]
    AG[agent + planner]
    POL[policy + gates + dedupe]
    VER[verify + trail]
    TL[tool registry]
  end
  subgraph PORTS[Ports]
    LLM[llm: Gemini or Mock]
    FIT[fit: vendored fit-checker bundle]
  end
  subgraph AD[Node adapters src/adapters]
    RD[resume-docx, logs, jd-writer, run-store]
    FS[file-source]
    SS[scan-source]
  end
  CLI --> AG
  BR --> AG
  FN --> AG
  AG --> POL
  AG --> VER
  AG --> TL
  TL --> LLM
  TL --> FIT
  CLI --> RD
  CLI --> FS
  CLI --> SS
  SS -. createRequire, optional .-> SC[Private scan.cjs and lib.cjs outside this repo]
  SC --> ATS[(Job-board APIs)]
  LLM --> GEM[(Gemini API)]
  FN --> UP[(Upstash Redis REST: rate limit)]
  FN --> LLM
```

`src/core` is shared by the CLI, the function and the browser, so all three give the same verdicts and trails. A parity test checks this on the bundled samples. Node-only code (files, `.docx`, `createRequire`) lives in `src/adapters` and `src/cli`. The fit scoring comes from a vendored, unmodified copy of an MIT-licensed fit-checker (`src/vendor/fitchecker/`, hashes in `VENDOR.md`) wrapped into one generated bundle, `src/vendor/fitchecker.bundle.mjs`.

Design details and decisions are in [docs/DESIGN.md](docs/DESIGN.md).

## Setup

Requirements: Node 22 or newer. No npm dependencies.

```
node src/cli/init.mjs
```

`init` copies `config.example/*` to `config/` and never overwrites an existing file. `config/` is gitignored and holds your personal data. Then edit:

| File | What to set |
|---|---|
| `config/config.json` | `resume.path` (your base resume `.docx`, opened read-only), `logs` (seen-before files, opened read-only), `scanner.dir` (optional, see below), `workspaceRoot` and `outputRoot` (where `jd.md` folders go), `provider.model`, `provider.acknowledgeDataSharing` |
| `config/criteria.json` | Years, level, pay floor, funding bar, role families, fit thresholds, and the **conflict list** |
| `config/companies.json` | Companies for the `scan` source. One example per `fundingClass` is in `config.example/companies.example.json` |
| `config/seen.md` | Example seen-before lines. Point `logs` at your own files instead, for example a screening checklist and an application tracker. They are read only, never written |

Unknown keys in `config.json` and `criteria.json` are rejected with the field name.

### Conflict list

`criteria.conflict` holds `entities` (company names) and `phrases`. A posting that matches is skipped. **If both lists are empty the guardrail is off**, and the report prints a warning. Fill it in.

### Optional: job-board scanner

`--source scan` loads a private `scan.cjs` and `lib.cjs` from `scanner.dir` with `createRequire` and uses them only to fetch and normalise postings from public job-board APIs (Greenhouse, Lever, Ashby, SmartRecruiters). This repo contains no copy of those files. The scanner must export the names listed in design D5, which needs a two-line edit (a `require.main === module` guard on the final call, and a `module.exports` line). Without `scanner.dir` the `scan` source exits with code 1 and a message. Companies without a supported job board are listed in the report as "check manually". `companies.json` in `config/` takes precedence over the one in the scanner folder.

## Run

Dry run on the bundled fictional samples (mock provider, no key, no network):

```
node src/cli/main.mjs --dry-run --source file --input samples/postings.json --out ./out/tasks
```

Output:

- `runs/<date>/REPORT.md`: counts, one row per posting, warnings, unexamined count
- `runs/<date>/<company>-<title>.trail.json`: the audit trail for each posting
- `<out>/agent-<company>-<title>/jd.md`: only for Apply and Stretch, never overwritten, never outside the output folder

Flags: `--dry-run`, `--source file|scan`, `--input <path>` (a `.json` array or a folder of `.md` files with front matter, see `samples/`), `--out <dir>`, `--max-postings <1-200>` (default 15). Anything else is a usage error. Exit codes: 0 success, 1 source unavailable, 2 config or input error, 3 provider fatal error.

Live mode (Gemini):

1. Set `provider.acknowledgeDataSharing` to `true` in `config/config.json`. This confirms that posting and resume text will be sent to Google.
2. Set the `GEMINI_API_KEY` environment variable in your shell. It is read only from the environment and never written to a file, trail or log.
3. Run without `--dry-run`, for example `node src/cli/main.mjs --source scan`.

### Web demo

Local preview (binds to 127.0.0.1 only, mock mode only):

```
node scripts/build-web.mjs
node web/dev-server.mjs
```

Flow: paste a job description, paste (or load, or upload as `.docx`, `.txt` or `.md`) your base resume, press **Screen this posting**. Uploading replaces the text in the resume box and reports the character count; the file is parsed in the browser by `web/public/resume-file.js` and never sent anywhere. **Try a sample** fills both boxes from the fictional samples. Company, title, location, pay, URL and funding stage are read from the pasted text and shown under **Detected details**, where you can edit them; fields you edit are not overwritten. The **Funding stage** select shows where its value came from: `from JD text`, `public source: Wikidata`, `model recall, unverified`, `set by you` or `unknown`. It is sent with the request only after you change it (or when a sample carries its own stage), so a model guess is never treated as your input. **Customize criteria** (closed by default, includes the Already seen list) holds the screening rules. The result adds **Tailored resume suggestions** for Apply and Stretch verdicts.

Resume storage: **Remember my resume in this browser** is unticked by default and nothing is stored until you tick it. The text is then kept in this browser's `localStorage` (keys `ajs.resume.v1`, `ajs.remember.v1`) and never leaves it except in the screening request you start. **Clear saved resume** removes it. Untick the box to delete it as well.

Tailoring rules: suggestions use the base resume only. The model may only pick and order existing resume lines and write one summary sentence, and each must carry a verbatim resume quote (at least 15 characters). Code drops anything that does not match; the model cannot add employers, titles, metrics, tools, skills, certifications or years. Output lines are the original resume lines, never rewritten. Gaps (JD requirements the resume does not show) are computed by code and listed, not claimed. Tailoring runs only for Apply or Stretch.

LLM budget: tailoring adds at most 1 model call, only in modes (a) and (b). The web path makes at most 5 calls per posting. The CLI is unchanged unless you pass `--tailor`, then at most 6. Mode (c) and any model failure use a deterministic tailoring through the same checks.

The page has three modes, under **Mode and privacy** (closed by default): (a) bring your own Gemini key, held in a page variable only and sent only to Google; (b) the owner's key through `/api/screen`; (c) mock, fully offline after load (the default).

The demo is deployed on Vercel at https://agentic-job-scanner.vercel.app. Deploying is a manual owner action. The function reads these environment variables:

| Variable | Purpose |
|---|---|
| `ALLOWED_ORIGINS` | Required. Comma list of exact origins. Unset means every request gets 403 |
| `GEMINI_API_KEY` | Owner key for mode (b). Read only in `api/screen.mjs` |
| `GEMINI_MODEL` | Optional model override |
| `RL_SALT` | Salt for hashing visitor IPs. Unset disables mode (b) (mock fallback) |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Shared rate-limit counters. Unset disables mode (b) (mock fallback) |
| `IP_DAILY_LIMIT` | Default 5 requests per IP per UTC day |
| `GLOBAL_DAILY_CAP` | Default 150 requests per UTC day (set to 60 on the live demo) |

Run `node scripts/build-web.mjs` after any change under `src/core` and commit `web/public`.

### Detected company and title

Detection is regex only and never throws; every field is blank when unknown.

- **Company** comes from `Company:`, `About the company: X`, `About us` followed by `X is ...`, `About X`, `X Overview`, `Why X`, `At X, we`, `Join X`, `X is hiring` and a sentence such as `Kirana Club (a Meesho company) is ...`. The most specific consistent name wins. Bracketed notes, funding phrases (`(Series C funded)`, `- Series B`), `, a ... company` tails and legal suffixes (`Inc.`, `Ltd`) are cut from the name; the funding stage is still read from the full text. Generic phrases such as `About the role`, `Overview` or `Job Description` are never a company.
- **Title** comes, in order, from a label (`Title:`, `Job Title:`, `Position:`, `Role:`, `Role -`, `Job Role:`, `Position Title:`), a short role-like line in the first four lines (at most 90 characters, with a role word such as manager, product, analyst, associate, strategist), then a sentence saying `looking for a(n) ...`, `hiring a(n) ...` or `as a(n) ..., you will`. Section headers and long sentences are never titles.
- **Blank title policy.** Many pasted postings (for example a LinkedIn paste that opens with `About the job` and a paragraph) have no title. The page then shows `Title not found in the text. Add it for a more accurate screen.` next to the Title field, the role-family check (rule 7) is not applied, the verdict is capped at Stretch with the reason `title not detected`, and the result warnings say that role-family checks used no title. Hard rules (years, pay, funding, conflict, injection) still Skip. Typing a title (or editing the detected one) sends it with the request and lifts the cap; it then goes through the normal title gate and role-family check.

## Safety model

| # | Invariant | Where it is enforced |
|---|---|---|
| I1 | No model output can raise a verdict above what regex facts, config data and deterministic evidence give | `policy.mjs` (model values only tighten), verify check 4 |
| I2 | The only side effects are local writes (CLI), calls to the job-board hosts, Gemini, the rate-limit store and the fixed Wikidata templates | Tool registry effect list, hygiene script |
| I3 | Every model output is schema-validated before use | `llm/provider.mjs` |
| I4 | Every resume claim shown has a verbatim resume quote | verify check 2 |
| I5 | No `jd.md` for Skip or error, never outside the output root, never overwritten | `adapters/jd-writer.mjs` |
| I6 | Keys and pasted, resume and posting text never reach logs, trails or errors | the field allowlist in `trail.mjs`, the handler log allowlist |
| I7 | Personal data lives only in gitignored `config/` | `.gitignore`, `scripts/check-hygiene.mjs` |

There is no apply, message, email or push capability anywhere in the code. In the web demo the server never fetches a posting URL; its only outbound targets are Gemini, the rate-limit store and the two fixed Wikidata templates, so user text cannot choose a host or path. The function sends no CORS headers, `vercel.json` sets a strict CSP, and the page renders with `textContent` only. Posting and resume text are wrapped in per-request random delimiters and declared untrusted in the prompt. Prompt injection can at worst skew the rationale text, which verification bounds.

Data sent to Google: in live CLI runs and web modes (a) and (b), posting text, resume text and criteria go to the Gemini API. Free-tier terms may allow Google to retain and use them. Mock mode sends nothing.

Data sent to Wikidata: in live CLI runs and web mode (b), when funding is not already known from config, your input or the JD text, the detected company name (and nothing else) is sent to `www.wikidata.org` through two fixed API templates. The web function does this only after the rate limiter allowed the request. Redirects are refused, and there is a 3 s timeout, a 1.5 MB cap and at most 2 requests. `posting.url` is never fetched.

Funding sources by mode (details in `docs/DESIGN.md` section 22):

| Mode | JD text | Model recall (unverified) | Wikidata | Your field |
|---|---|---|---|---|
| (a) own key, browser | yes | yes | no (CSP unchanged) | yes |
| (b) server | yes | yes | yes | yes |
| (c) mock | yes | no | no | yes |
| CLI live | yes | yes | yes | yes |
| CLI `--dry-run` | yes | no | no | yes |

## Limitations

- The fit engine is conservative. It credits only keywords that appear in the resume, and a candidate without the target title tops out near 65 on its 0-100 scale. The shipped thresholds are `applyMinFit` 55 and `stretchMinFit` 30, calibrated on the fictional samples. Recalibrate on your own resume.
- Years, level, pay and title are regex checks. Pay parsing is an exact port of an older scanner and keeps its quirks: a single `Rs 1.2 Cr` or `Rs 150k` value is not parsed, and `Rs 1.2 lakh per month` reads as 120,000 annual. Model-supplied pay can only tighten a verdict.
- `requiresPmTitle` and `pmYears` (default 0, `skipOverBy` 1) skip any posting whose years sentence mentions product. Tune `hasPmTitle`, `pmYears` and `skipOverBy` in criteria.
- Funding recall from the model is marked unverified: it never Skips and never lifts a verdict above Stretch. Verified funding comes from `companies.json`, your input, the JD text or Wikidata.
- Venture stage (seed, Series A-D) for startups is not available from keyless public sources. Wikidata only tells listed or large (10,000+ employees) companies apart; for a startup the stage must be in the JD text or set by you. A JD-text claim is only as trustworthy as the posting.
- Companies without a supported job board are only listed, not scanned. `--max-postings` truncates in file order, and the report states how many postings were not examined.
- Not verified against live services: the Gemini model id (`gemini-3.5-flash-lite`, owner-supplied) and request field names, Gemini free-tier quotas and data-use terms, browser CORS for the `x-goog-api-key` header (mode (a) must be removed if the browser blocks it), Vercel limits and headers (`maxDuration` 60, header behaviour, `x-real-ip`), and the Upstash REST pipeline and free limits. Tests use a stubbed `fetch` and mock mode only.
- The web demo shares a daily global cap. A determined visitor can exhaust it, which degrades the shared mode to mock for the day. The `Origin` check does not stop non-browser clients, so the rate limits are the real control.
- Vendored fit-checker code can drift from upstream. `node scripts/vendor-sync.mjs --check` verifies the hashes in `VENDOR.md`.

## Tests and checks

```
node --test test/
node scripts/check-hygiene.mjs
node scripts/vendor-sync.mjs --check
node scripts/build-web.mjs --check
```

`node --test test/` runs through `test/index.js`, which imports every `*.test.mjs` file. Add new test files there. Two parity tests against a private scanner skip unless `JOB_SCAN_DIR` points at its folder.

`test/browser-bundle.test.mjs` guards the browser bundle boundary. The browser bundle (`web/public/vendor/*.mjs`) must not include Node-only modules. It scans `web/public/**` for `Buffer`, `process.`, `require(`, `__dirname` and Node imports, and evaluates the bundle in a clean `node:vm` context with no `Buffer`, `process` or `require`, then runs `parseJd`, `extractKeywords` and `computeFit` on the samples. The vendored `store-io.cjs` (profile encryption, evaluates `Buffer` at load) is copied but replaced in the bundle by a throwing stub, by `scripts/vendor-sync.mjs`. Stubbed-DOM tests alone missed that bug, which left every button on the live page dead.

### Browser smoke test
`node scripts/browser-smoke.mjs [--url <url>] [--shots <dir>] [--browser <path>] [--shot-format png|jpeg] [--shot-quality 1-100]` drives a real headless Edge or Chrome over the DevTools Protocol (no dependencies, Node 22). By default it starts `web/dev-server.mjs` on a free port. It opens the page, clicks Try a sample and Screen this posting in mock mode, then sets stretch-at-years equal to skip-at-years and expects the message "Stretch must be below Skip". Against a local build it also exercises resume upload: a PDF gets the not-supported message, an oversize file is refused, `.txt` and `.docx` samples load, `localStorage` holds only the resume text and opt-in flag, and no network request is made during uploads. Against a deployed site that predates upload, it reports the missing `#resume-file` control as a failure. It exits 1 on any console error, uncaught exception, failed or 4xx/5xx request, request to `/api/`, or missing verdict. It never selects mode (a) or (b) and never enters a key, so it is safe against the live site (`--url https://agentic-job-scanner.vercel.app/`). It kills only the browser process it started and deletes its own temporary profile. Screenshots go to `%TEMP%\browser-test` (or `--shots`). It is not part of `node --test`.
`scripts/check-hygiene.mjs` fails on drive-letter paths, `.docx` files outside `samples/`, email addresses, key patterns, HTML injection sinks, `console.*` in `api/` and `web/`, `child_process`, `git push` in code, and `fetch(` outside the Gemini provider, the rate limiter and the page. If `config/hygiene-denylist.txt` exists, each of its lines is also searched for (local only, the file is gitignored).

`node scripts/check-scan-unchanged.mjs --dir <scanner folder>` is an owner-local regression check for the private scanner edit. It runs the saved original and the edited script in throw-away copies and requires identical output. It needs network access unless you pass `--companies <json file>`. Do not run it in CI.

## License

MIT, see [LICENSE](LICENSE). The vendored fit-checker keeps its own MIT license in `src/vendor/fitchecker/LICENSE`.
