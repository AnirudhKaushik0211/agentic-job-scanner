# Agentic Job Scanner: summary

## What was built

A bounded agentic screening workflow (not an autonomous agent) that merges the private job scanner with the public `resume-jd-fit-checker`. For each job posting it returns **Apply**, **Stretch** or **Skip**, with verbatim resume quotes as evidence and a per-step audit trail. It only screens. It has no code to apply, message, email or push.

- **Shared core** (`src/core`): a planner runs deterministic tools first (regex facts, duplicates, conflict list, level, pay, funding, role family). It calls the model only when those checks pass. Model output is schema-validated and can only make a verdict more cautious.
- **Fit scoring**: a vendored, unmodified copy of the MIT fit-checker (`src/vendor/fitchecker/`, hashes in `VENDOR.md`).
- **LLM**: Google Gemini (`gemini-3.5-flash-lite`) for fact extraction, funding recall and evidence. A deterministic mock provider runs when `--dry-run` is set or no key is present.
- **CLI** (`src/cli/main.mjs`): input from files (`--source file`) or the private ATS scanner (`--source scan`, Greenhouse, Lever, Ashby, SmartRecruiters). Writes `REPORT.md`, one `trail.json` per posting, and a `jd.md` for each Apply or Stretch.
- **Web demo** (`web/`, `api/screen.mjs`): static page plus one Vercel function, rate-limited through Upstash. It is deployed at https://agentic-job-scanner.vercel.app (the deployed build predates resume upload).

## Simplified page and tailoring (simplify-ui-tailor)
The page now takes a pasted JD and a base resume. Details are detected from the JD (editable), criteria and mode/privacy are closed sections, a **Try a sample** button fills both boxes, and the resume can optionally be remembered in this browser (opt-in, clearable). Apply and Stretch results add resume-only tailoring suggestions.

Agent capabilities:
- **Tools**: fetch_posting, parse_facts_regex, check_duplicates, check_conflict, check_level, check_pay, check_funding, classify_role, extract_posting, score_fit, build_evidence, verify, tailor_resume, write_jd.
- **Planner decisions in code**: which tool runs next, model calls only after deterministic checks pass, Skip ends the run early, tailoring only for Apply or Stretch, deterministic fallback on model failure or exhausted budget.
- **Guardrails**: the invariants in DESIGN.md section 9 (including schema-validated model output, a model that can only make a verdict more cautious, and trails without text) plus tailoring grounding: every suggested line needs a verbatim resume quote and ungrounded output is dropped by code.
- **Budget**: web at most 5 model calls per posting, CLI 5 (6 with `--tailor`).

Untested live: Gemini tailoring (GEMINI_API_KEY was set but provider.acknowledgeDataSharing is false in the local config, so no data was sent), the page in a real browser (checked with the DOM stub test and the dev server asset check only), Gemini tailoring in modes (a) and (b), Vercel and Upstash. See the verification section for the CLI and handler runs.
## Funding-stage detection (funding-detect)
What changed:
- The funding gate now resolves the stage from config, your input (`user`), the JD text (`jd-text`), a Wikidata lookup (`public`) or model recall (`model`, unverified), in that order. The JD-text detector is `src/core/funding.mjs` and runs in every mode, including the CLI dry-run. Model recall rides on the existing `extract_posting` call, so there is no extra model request. Unverified recall never Skips and never lifts Stretch to Apply.
- New `lookup_public` tool and `src/adapters/public-lookup.mjs`: two fixed Wikidata templates, no redirects, 3 s, 1.5 MB, at most 2 requests, in-memory cache. It runs in CLI live mode and in web mode (b) after the rate limiter allowed the request. `posting.url` is never fetched. `MAX_STEPS` is 16.
- Page: the Funding stage select shows a source label and is sent only after you change it. The privacy section has a new Wikidata line; the verbatim notice and the CSP are unchanged.
- Samples: Bluebird Logistics is the 10th web sample. It has no stage field; its JD says "Series C funded", and it screens as Apply from the JD text alone. Without that sentence it is Stretch. The other nine golden verdicts are unchanged.

| Mode | JD text | Model recall | Wikidata | Your field |
|---|---|---|---|---|
| (a) own key, browser | yes | yes | no | yes |
| (b) server | yes | yes | yes | yes |
| (c) mock | yes | no | no | yes |
| CLI live | yes | yes | yes | yes |
| CLI dry-run | yes | no | no | yes |

Results (run on this machine):
- Offline handler calls with stubs: Bluebird text only gives Apply (`c`, jd-text); a JD with `NYSE: ACME` gives Apply (`listed`, jd-text); Infosys with stubbed Wikidata claims gives Apply (`established`, public); an unknown startup with an empty search gives Stretch (`unknown`). `node web/dev-server.mjs` POST of Bluebird returned 200, Apply, `mock-fallback`, source jd-text.
- Real Wikidata (adapter with the real `fetch`): Infosys found, `established`, 2 requests (2.6 KB search, 61 KB entity). Meesho `not_found`, 1 request (no item labelled Meesho with a company description). Also tried: Tata Consultancy Services found `established`; Zerodha and Flipkart found with no stage. The first real Infosys run returned `found` with no stage, because the Wikidata label is "Infosys limited"; the adapter now ignores a trailing legal form when matching, with a trimmed fixture test. Property ids P414, P249, P31=Q891723 and P1128 matched the real response.
- Live CLI (Gemini, one case, temp directory with its own config, the repo's `config/` untouched): the Bluebird posting renamed to Infosys with the stage sentence removed. `extract_posting` recall was `listed` (unverified), `lookup_public` found `established` with 2 requests, verdict **Apply** (rule 10), verify consistent. The first attempt showed a bug: the CLI passed an undefined `fetchImpl` to the lookup outside tests, so the lookup errored and the verdict was Stretch. Fixed in `src/cli/main.mjs` (defaults to the global `fetch`).
- Keyless venture-stage sources: Wikidata data is CC0 (licensing page read) but holds no usable funding-round stage for the startups tried. OpenCorporates' API reference says an API key is required (free only for share-alike open-data use, 50 requests a day by default). Crunchbase and SEC EDGAR pages returned HTTP 403 to the fetch tool: not verified.

Limitations: venture stage for startups is not available from keyless public sources, so it comes only from the JD text, your input or unverified model recall. A JD-text claim is as trustworthy as the posting. Wikipedia was dropped (a third request with prose only). The browser modes never call Wikidata.

## How to run

Requires Node 22 or newer. There are no npm dependencies.

```
node src/cli/init.mjs                       # copies config.example/* to config/ (gitignored)
# edit config/config.json (resume.path, logs, scanner.dir) and config/criteria.json (conflict list!)
node src/cli/main.mjs --dry-run --source file --input samples/verify --out ./out/verify
```

Live mode: set `provider.acknowledgeDataSharing: true` in `config/config.json`, set `GEMINI_API_KEY` in the environment, and run without `--dry-run`.

Checks: `node --test test/` passed (361 tests: 359 pass, 0 fail, 2 skipped because they need a private scanner folder; measured after the README and write-up work). `node scripts/check-hygiene.mjs` reported clean.

## Verification

The inputs are three fictional postings in `samples/verify/`, screened against the fictional `samples/resume.docx` (Sam Rivera, 3 years of experience). The criteria are the shipped example: skip at 6+ years, pay floor INR 12 LPA, minimum funding stage C, and `Example Rival Corp` on the conflict list.

### Dry run (mock provider, no network)

| File | Company | Title | Verdict | Fit | Reason |
|---|---|---|---|---|---|
| `bluebird-apply.md` | Bluebird Logistics | Associate Product Manager | **Apply** | 65% | fit 65% and every gate passed |
| `granite-skip-level.md` | Granite Peak Software | Director of Product | **Skip** | n/a | JD requires 12+ years (skip at 6) |
| `rival-conflict.md` | Example Rival Corp | Associate Product Manager | **Skip** | n/a | conflict list entry "Example Rival Corp" matched in company name |

Audit trails (tool order taken from each `trail.json`):

- Bluebird: fetch_posting > parse_facts_regex > check_duplicates > check_conflict > check_level > check_pay > check_funding > classify_role > extract_posting > score_fit > build_evidence > decide (rule 10) > verify > write_jd > finish. Key outputs: 2 years required, pay INR 2,100,000, funding stage c (verified from input), family product, 15 keywords matched, 2 unsupported.
- Granite Peak: the same deterministic checks, then decide (rule 3, hard Skip) > finish. `check_level` reports 12 years, bucket `skip`. No model tools ran.
- Example Rival: the same deterministic checks, then decide (rule 2, hard Skip) > finish. `check_conflict` reports `hit: true`. No model tools ran.

Generated `out/verify/agent-bluebird-logistics-associate-product-manager/jd.md` (abridged):

```
# Bluebird Logistics: Associate Product Manager
- Verdict: Apply
- Fit: 65% (deterministic keyword engine against your resume)
- Years required: 2+ (source: regex)
- Pay: about INR 21.0 LPA (source: regex)
- Funding basis: c (source: input)
## Evidence from your resume
- SQL: "Built a vendor onboarding workflow automation in Python and SQL that cut onboarding time by 40 percent." (posting: "- Use SQL and Python for data analysis.")
- Marketplace / e-commerce: "Summary: Product-minded analyst with 3 years of experience in marketplace operations, ..." 
## Gaps
- Not in your resume: HR tech / talent
- Not in your resume: Communication
## Full posting text
...
```

No `jd.md` was written for the two Skips, which is the intended behavior.

### Live run (Gemini, one case)

`GEMINI_API_KEY` was set, so one live case ran: Bluebird with `--max-postings 1`. The run returned **Apply** at 65% fit. The trail records `mode: live`, `model: gemini-3.5-flash-lite` and `degraded: false`. Two model calls ran: extract_posting (1.2 s, 363 input and 111 output tokens) and build_evidence (3.7 s, 532 input and 483 output tokens). The verify step returned `ok: true`, dropped no evidence, and found the verdict consistent with the no-model rank. The model gave six evidence items, each a verbatim resume quote: roadmap, backlog, A/B testing, PRDs, SQL and Python. The mock gave three. This live run confirms the Gemini model id and request format work from the CLI. The web demo's live modes, Vercel and Upstash remain untested.

## Open questions

- Fit tops out around 65% for a candidate without the target title. The `applyMinFit` 55 and `stretchMinFit` 30 thresholds were calibrated on fictional samples only. Recalibrate them on the real resume.
- `--source scan` needs a two-line edit to the private `scan.cjs` (a `require.main` guard and `module.exports`). That edit and `scripts/check-scan-unchanged.mjs` have not been run against the real scanner.
- Pay parsing keeps the old scanner's quirks. For example, `Rs 1.2 Cr` as a single value is not parsed.
- The real conflict list is not filled in. Only the example entry exists. If the list is empty, the guardrail is off.

## Browser bundle fix
- The live page was dead because the browser bundle evaluated `Buffer` at load (vendored `store-io.cjs`). `scripts/vendor-sync.mjs` now keeps Node-only modules out of the bundle (stub for `store-io`); the vendored source is untouched.
- New guards: `test/browser-bundle.test.mjs` (static scan plus clean-context evaluation) and `scripts/browser-smoke.mjs` (real headless browser, mock mode only; see README). Lesson: stubbed-DOM tests missed this.
- Validation banner now shows readable text, and stretch at or above skip shows "Stretch must be below Skip".
## Resume file upload
- Shipped: a file input on the page reads `.docx`, `.txt` and `.md` in the browser (`web/public/resume-file.js`) and fills the resume box. The file is not uploaded and its name is never stored. PDF, RTF and legacy `.doc` show a not-supported message.
- Limits: 2 MB file, 5 MB of XML, 1000 zip entries, 20,000 characters (longer text is truncated with a note). Encrypted and ZIP64 files are refused.
- Verified: Node tests (`test/resume-file.test.mjs` and additions to `test/web-app.test.mjs`) and the real-browser smoke in Edge, including PDF, oversize, `.txt` and `.docx` uploads, only resume text and the opt-in flag in `localStorage`, and zero network requests during upload.
- Not verified: Word-created files from many producers, Chrome, Safari and Firefox (including `DecompressionStream` support), screen readers beyond a markup review, the deployed site (it predates upload).

## README and write-up
- `README.md` was rewritten for recruiters and users: value statement, live demo link, three fictional-data screenshots in `docs/img`, a 60-second walk-through, privacy at a glance, design rationale, supported formats and modes tables, then the technical reference. The project is described as a bounded agentic workflow, not an autonomous agent.
- `docs/PROJECT-WRITEUP.md` is a case study, including the decision to keep the design deterministic. `node scripts/md-to-docx.mjs <in.md> <out.docx>` makes a Word copy; no `.docx` is committed. `test/docs.test.mjs` checks README links, image size, the privacy notice and hygiene.
## OPEN DECISIONS (need your call)

1. **Repo name**: keep `agentic-job-scanner` or pick another name.
2. **LinkedIn paste-in input**: add a source that accepts pasted LinkedIn JD text, alongside ATS scraping. The fit-checker already detects LinkedIn auth walls, so the realistic option is paste-in, not scraping.
3. **Publish or not**: the repo is local only. The web demo is deployed on Vercel; the code branch with the latest changes is local until you push it. Publishing would make it public, while the original job scanner is private. The private scanner code is not in this repo; it is loaded from `scanner.dir` at runtime.
4. **Keyed or paid funding source**: add one later (for example OpenCorporates or Crunchbase with a key) to get venture stage for startups, or keep keyless sources only.
5. **Bootstrapped and YC-backed**: today they are hints with no stage. Map them to `seed`? Under `minFundingStage: c` that would Skip them.
6. **Default `minFundingStage`**: keep `c` or change to `any`.
7. **Tenth sample**: keep Bluebird in the web sample list, or drop it so the page keeps 9 samples.

## Detection patterns and the blank-title policy

Company and title are read from the pasted text with regex only (see README, "Detected company and title"). Trailing notes and funding phrases are removed from the company name so `Bluebird Logistics (Series C funded)` becomes `Bluebird Logistics`, while the funding stage is still detected from the full text. When no title can be found, the field stays blank with a visible hint, the verdict is capped at Stretch with the reason `title not detected`, and the result notes that role-family checks used no title. Typing a title lifts the cap. The first line of the text is no longer used as a hidden fallback title.
