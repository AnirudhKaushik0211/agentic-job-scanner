# Agentic Job Scanner: summary

## What was built

A screening agent that merges the private job scanner with the public `resume-jd-fit-checker`. For each job posting it returns **Apply**, **Stretch** or **Skip**, with verbatim resume quotes as evidence and a per-step audit trail. It only screens. It has no code to apply, message, email or push.

- **Shared core** (`src/core`): a planner runs deterministic tools first (regex facts, duplicates, conflict list, level, pay, funding, role family). It calls the model only when those checks pass. Model output is schema-validated and can only make a verdict more cautious.
- **Fit scoring**: a vendored, unmodified copy of the MIT fit-checker (`src/vendor/fitchecker/`, hashes in `VENDOR.md`).
- **LLM**: Google Gemini (`gemini-3.5-flash-lite`) for fact extraction, funding recall and evidence. A deterministic mock provider runs when `--dry-run` is set or no key is present.
- **CLI** (`src/cli/main.mjs`): input from files (`--source file`) or the private ATS scanner (`--source scan`, Greenhouse, Lever, Ashby, SmartRecruiters). Writes `REPORT.md`, one `trail.json` per posting, and a `jd.md` for each Apply or Stretch.
- **Web demo** (`web/`, `api/screen.mjs`): static page plus one Vercel function, rate-limited through Upstash. It has not been deployed.

## Simplified page and tailoring (simplify-ui-tailor)
The page now takes a pasted JD and a base resume. Details are detected from the JD (editable), criteria and mode/privacy are closed sections, a **Try a sample** button fills both boxes, and the resume can optionally be remembered in this browser (opt-in, clearable). Apply and Stretch results add resume-only tailoring suggestions.

Agent capabilities:
- **Tools**: fetch_posting, parse_facts_regex, check_duplicates, check_conflict, check_level, check_pay, check_funding, classify_role, extract_posting, score_fit, build_evidence, verify, tailor_resume, write_jd.
- **Planner decisions in code**: which tool runs next, model calls only after deterministic checks pass, Skip ends the run early, tailoring only for Apply or Stretch, deterministic fallback on model failure or exhausted budget.
- **Guardrails**: the invariants in DESIGN.md section 9 (including schema-validated model output, a model that can only make a verdict more cautious, and trails without text) plus tailoring grounding: every suggested line needs a verbatim resume quote and ungrounded output is dropped by code.
- **Budget**: web at most 5 model calls per posting, CLI 5 (6 with `--tailor`).

Untested live: Gemini tailoring (GEMINI_API_KEY was set but provider.acknowledgeDataSharing is false in the local config, so no data was sent), the page in a real browser (checked with the DOM stub test and the dev server asset check only), Gemini tailoring in modes (a) and (b), Vercel and Upstash. See the verification section for the CLI and handler runs.

## How to run

Requires Node 22 or newer. There are no npm dependencies.

```
node src/cli/init.mjs                       # copies config.example/* to config/ (gitignored)
# edit config/config.json (resume.path, logs, scanner.dir) and config/criteria.json (conflict list!)
node src/cli/main.mjs --dry-run --source file --input samples/verify --out ./out/verify
```

Live mode: set `provider.acknowledgeDataSharing: true` in `config/config.json`, set `GEMINI_API_KEY` in the environment, and run without `--dry-run`.

Checks: `node --test test/` passed (214 tests: 212 pass, 0 fail, 2 skipped because they need a private scanner folder). `node scripts/check-hygiene.mjs` reported clean.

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

## OPEN DECISIONS (need your call)

1. **Repo name**: keep `agentic-job-scanner` or pick another name.
2. **LinkedIn paste-in input**: add a source that accepts pasted LinkedIn JD text, alongside ATS scraping. The fit-checker already detects LinkedIn auth walls, so the realistic option is paste-in, not scraping.
3. **Publish or not**: the repo is local only. Nothing has been pushed and the web demo is not deployed. Publishing would make it public, while the original job scanner is private. The private scanner code is not in this repo; it is loaded from `scanner.dir` at runtime.
