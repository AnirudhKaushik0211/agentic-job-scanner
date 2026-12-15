# Agentic Job Scanner: Design (revision 3)

Scope: architecture and decisions only. No code is written in this step. Revision 3 answers `design-review.json` (CHANGES_REQUESTED: 8 MEDIUM, 3 NIT) and the binding owner decision that the **public web demo is a required deliverable** (section 11). Responses are in section 20.

## 1. Overview

A screening agent for job postings, with two front ends over one shared core: a **CLI** for the owner's local workflow and a **public web demo** that recruiters and visitors can use at zero cost. For each posting the agent decides **Apply / Stretch / Skip**, backs the decision with quotes from the candidate's resume, records every step in an audit trail, and (CLI) writes a `jd.md` for Apply and Stretch postings. It never applies, messages anyone, or pushes to GitHub. A human acts on the output.

Postings come from the existing `scan.cjs` fetching code (optional, owner-local), from local files (portable, used in tests and `--dry-run`), or, in the web demo, from pasted text. Fit scoring reuses the deterministic engine of `resume-jd-fit-checker`. Gemini (default) is used only for judgment tasks code cannot do: extracting structured facts from messy JD text, recalling company funding (CLI only), and writing the evidence rationale. Hard gates, dedupe, conflict, level, pay, scoring and the final verdict are code.

**Technology stack (locked on approval):** Node.js 22 LTS (the vendored fit-checker README requires Node 22+); ES modules (`.mjs`) for all new code; **zero runtime npm dependencies**; `node:test`; Gemini REST via global `fetch`. Web demo: static HTML/CSS/JS (no framework, no bundler dependency) plus **one Vercel serverless function** (Node 22 runtime, Hobby/free tier), optional **Upstash Redis REST** (free tier) for rate-limit counters. `scan.cjs` and the vendored fit-checker stay CommonJS; the fit-checker subset is converted to one generated ESM bundle (D6).

## 2. What the two codebases are

**`job-scan\scan.cjs` + `lib.cjs`** (CommonJS, no dependencies, 351 lines, private, outside the new repo). `lib.cjs` exports `UA, get, sleep, endpoints, jobsFromBody, fetchBoard, CACHE_DIR`; `get` is a polite HTTPS GET with 24 h disk cache in `lib.cjs`'s `cache/`, no non-https redirects. `scan.cjs` defines `htmlToText, slugify, normalise, locationGate, titleGate, yearsReq, levelGate, payGate, productFacingGate, loadLogs, dedupe, fit`, `BROAD_TITLE`, and a hard-coded `EXCLUDE_COMPANY` regex (line 213). It parses `process.argv` at import (lines 13-15: `--company` value is read with `.toLowerCase()`), and calls `main().catch(...)` unconditionally on line 351; no `module.exports`. `mkdirSync` of results/cache happens only inside `main` and `get`, so import has no file writes (to be confirmed in Spike 0). It outputs no timestamps, only the date in file names. `dedupe` returns `REPEAT | DIFFERENT_ROLE | NEW_COMPANY`. `companies.json` entries: `name, aliases, ats, token, fundingPass (bool), fundingClass ('late'|'acquired'|'listed'|'established'|'fail'|'excluded'), fundingBasis, sourceUrl`. About 49 companies have no supported ATS and are only listed. `job-scan` is not under git.

**`vendor\resume-jd-fit-checker`** (MIT, commit `e037176e24d8054d8d6623fd620a08c7c173e835`, CommonJS, no LLM, no API keys, zero dependencies per its README). A local web app over a deterministic rules engine in `lib/`. Its `analyze()` needs an on-disk profile, writes `history.json`, ranks multiple bases; we do not call it. Pure functions reused (verified):

| Module | Function | Signature |
|---|---|---|
| `jd.cjs` | `parseJd` | `({text, company, title}, rules) -> jd` |
| `keywords.cjs` | `extractKeywords`, `classifyKeyword`, `textHasKeyword` | `(jd, taxonomy) -> kws[]`; `(kw, resumeText) -> 'matched'\|'supportable'\|'unsupported'\|'redflag'` |
| `rules.cjs` | `detectLevel`, `detectDirection`, `detectRedFlags`, `evaluateGates` | `(jd, rules, profile)`, `(jd, rules)`, `(jd, rules)`, `(jd, profile, rules, level)` |
| `scoring.cjs` | `computeFit` | `({gates, keywords, direction, level, redFlags, profile}, rules) -> {score, breakdown, penalties, formula}` |
| `docx.cjs` | `docxParagraphs` | `(path) -> string[]` (CLI only) |

`computeFit` reads `level.class` in `{ok, stretch, too_senior, unknown}` with values 1 / 0.4 / 0.1 / 0.7. Default `rules.json`/`keywords.json` come from the upstream author, so some strings it emits are **not** grounded in the user's resume (finding 1, D7).

## 3. Key decisions

**D1. LLM role.** The model performs three judgment tasks (`extract_posting`, `lookup_company_recall`, `build_evidence`) and never decides. Invariant I1 (section 9): the model can only make a verdict more cautious.

**D2. Planner is policy-based and adaptive within the policy.** A code-defined planner picks the next tool from state; section 6 lists eight adaptive decisions, each logged with `why`. LLM-driven planning is future work (budget and testability).

**D3. Isomorphic core with injected ports.** `src/core/**` (loop, planner, tools, policy, gates, dedupe, criteria, schemas, prompts, verify, trail, `llm/gemini.mjs`, `llm/mock.mjs`) must run unchanged in Node and in the browser: no `node:` imports, no `process`, no `fs`; hashing uses async `crypto.subtle`; I/O only through ports (`llm`, `fit`, `source`, `logs`, `resume`, `jdWriter`, `store`, `clock`). Node-only code (`fs`, `createRequire`, docx, scan adapter) lives in `src/adapters/` and `src/cli/`. A hygiene test fails if `src/core` contains `node:`, `require(`, `process.`, or `fs`. This is how CLI and web share one source of truth for gates and policy.

**D4. One source of truth for gates: `core/gates.mjs`; `scan.cjs` supplies fetching and normalisation only.** `scan.cjs` is private and hard-codes owner thresholds, so it cannot be a dependency of a public repo. `core/gates.mjs` ports `yearsReq`, `levelGate`, `payGate` (exactly, see section 8 rule 5) and `dedupe`, with thresholds from `criteria`.

| Concern | Code that runs | Notes |
|---|---|---|
| Fetching, `normalise`, `locationGate`, `BROAD_TITLE`, `EXCLUDE_COMPANY`, `htmlToText`, `slugify` | `scan.cjs` / `lib.cjs` via the `scan` source adapter | Only when `scanner.dir` is set |
| Years, level, pay, dedupe, role family, conflict, funding | `core/gates.mjs`, `core/dedupe.mjs`, `core/policy.mjs` | Always, CLI and web |
| `file` and web text cleanup, slug | `core/text.mjs` (port of `htmlToText`, `slugify`) | |

**Parity test** (owner-local, skipped when `scanner.dir` is unset) feeds fixtures to `scan.cjs` `yearsReq`, `levelGate`, `payGate`, `dedupe` and to `core/gates.mjs` configured with the same thresholds (`skipAtYears 6`, `stretchAtYears 5`, and the pay floor from a local test config), and asserts equal outputs. Fixture classes for pay: annual INR in `pay[]`, `salaryRange` monthly INR, `salaryRange` annual INR, free-text `LPA` single, free-text range `12-18 LPA`, `Rs 1.2 Cr`, `k` suffix, tiny number (ignored), non-INR, none. Dedupe classes: repeat by id, repeat by title, similar, new. Public CI runs the same fixtures against committed expected values.

**D5. Integration boundary with `scan.cjs`.**
- `config.json: scanner.dir` (absolute path, optional) points to the folder with `scan.cjs` and `lib.cjs`. `src/adapters/scan-source.mjs` loads both with `createRequire(path.join(scanner.dir, 'x.cjs'))` and never calls `main`.
- Unset or missing files: `--source scan` exits 1 with `scan source unavailable: set scanner.dir in config/config.json (see README)`.
- `config/companies.json` wins; fallback `<scanner.dir>/companies.json`, logged in the run header. For `scan` source the adapter also applies `EXCLUDE_COMPANY` (exported) as an extra Skip, so the existing guardrail is not silently lost when `criteria.conflict` is empty.
- **The only edit to the private file** (two hunks): (1) line 351 becomes `if (require.main === module) main().catch(...)` (same arguments, one line); (2) append `module.exports = { normalise, locationGate, BROAD_TITLE, EXCLUDE_COMPANY, htmlToText, slugify, yearsReq, levelGate, payGate, titleGate, loadLogs, dedupe, fetchBoard, get }`. `lib.cjs` is untouched.
- **Argv-on-import hazard.** `createRequire` of `scan.cjs` runs its top-level argv parsing against the agent's `process.argv`. Therefore the agent CLI defines no `--company` or `--no-write-jd` flag and rejects them as unknown flags (exit 2), and the web code never loads `scan.cjs`.
- **Regression check (owner-local, scripted in `scripts/check-scan-unchanged.mjs`):** (1) `node scan.cjs` full run to warm the 24 h cache; (2) second full run, cache-warm: capture stdout and copy `results-DATE\`, `SCAN-REPORT-DATE.md` and every per-role `jd.md` under `.agents\tasks` to `baseline/`; (3) `copy scan.cjs scan.cjs.orig`, apply the edit; (4) same-day third run; (5) require **byte-identical** stdout and all files (nothing excluded; the script lists any difference); (6) `git diff --no-index --stat scan.cjs.orig scan.cjs` must show exactly two hunks. Steps run within one day so DATE and cache TTL hold.
- `lib.cjs` writes its cache into `<scanner.dir>/cache`, not into the new repo. The new repo contains no copy of `scan.cjs` or `lib.cjs`.

**D6. Vendoring the fit-checker, with one generated ESM bundle.** `vendor/resume-jd-fit-checker` (read-only clone with its own `.git`) is never modified. Root `.gitignore` uses the root-anchored `/vendor/`. `scripts/vendor-sync.mjs` copies byte for byte into `src/vendor/fitchecker/` (committed) only `lib/{text,jd,keywords,rules,scoring,repo,store-io}.cjs`, `defaults/{rules,keywords}.json`, `LICENSE`, and writes `VENDOR.md` (upstream URL, SHA, SHA-256 per file). It also generates **`src/vendor/fitchecker.bundle.mjs`**: a zero-dependency concatenation that wraps each CJS module in `(module, exports, require)` with an internal resolver, embeds the two JSON defaults as objects, and stubs `fs`, `path`, `crypto` (calls throw `NOT_AVAILABLE_IN_BUNDLE`; on our call path they are unused, since `staleness` and `sha256` are not reached). The bundle exports `{parseJd, extractKeywords, classifyKeyword, detectLevel, detectDirection, detectRedFlags, evaluateGates, computeFit, defaults}`. **The CLI, the Vercel function and the browser all use this one bundle**, so there is one fit code path. `docx.cjs` is loaded separately by the CLI `resume-docx` adapter via `createRequire` (needs `zlib`, `fs`). `config.cjs`, `profiles.cjs`, `analyze.cjs` are never loaded.
Tests: `git check-ignore src/vendor/fitchecker/lib/rules.cjs` returns non-zero; vendored hashes match `VENDOR.md`; **bundle parity**: for every sample posting, bundle output equals output of directly `require`-ing the vendored CJS files; the bundle runs under a context where `fs`/`path`/`crypto` are poisoned.

**D7. Fit adapter contract, grounded output only.** `core/fit.mjs` exports `makeScoreFit(lib)` (lib = the bundle); signature:

```
scoreFit({ jdText, title, company, resumeText, criteria })
  -> { fitPct: number (0-100), keywords: [{id, canonical, section, status: 'matched'|'supportable'|'unsupported'|'redflag'}],
       gates: [{requirement, required, status}],
       level: {class, why}, direction: {class}, redFlags: [{label}], breakdown: [{component, weight, score01}], penalties: [{reason, points}] }
```
Call sequence (mirrors `analyze()` without I/O):
1. `rules = deepMerge(lib.defaults.rules, criteria.fitRulesOverride ?? {})` (5-line local `deepMerge`, only into keys that exist in the defaults); `taxonomy = structuredClone(lib.defaults.keywords).keywords`.
2. `jd = parseJd({text: jdText, company, title}, rules)`; `kws = extractKeywords(jd, taxonomy)`.
3. `profile = {totalYears: criteria.experienceYears, hasPmTitle: criteria.hasPmTitle, education: criteria.education, certifications: criteria.certifications, tools: {}, domains: {}, evidence: [], forbiddenClaims: [], location: criteria.locationLabel, locationAliases: criteria.locationAliases, languages: criteria.languages}`.
4. `gates = evaluateGates(jd, profile, rules, levelOverride)`; `direction = detectDirection(jd, rules)`; `redFlags = detectRedFlags(jd, rules)`; `status = classifyKeyword(k, resumeText)` per keyword.
5. **Level override (finding 1).** `detectLevel` has an MBA-path shortcut (`mbaPathPattern`) that returns class `ok` and writes "candidate has an MBA" whatever the profile says. The adapter does **not** use `detectLevel`'s result. It computes `level = classifyLevel(jdText, title, criteria)` from `core/gates.mjs`: `ok` if required years < `stretchAtYears`; `stretch` if `>= stretchAtYears` and `< skipAtYears`; `too_senior` if `>= skipAtYears`; `unknown` if no years found; `why = "JD asks for N+ years; criteria experienceYears=E"` (built from criteria, no upstream text). The MBA phrase is ignored. This `level` is passed to `evaluateGates` and `computeFit`.
6. `fit = computeFit({gates, keywords, direction, level, redFlags, profile}, rules)`; `fitPct = fit.score` (scale confirmed in Spike 0).
7. **Output sanitation.** The adapter returns only the fields above. It drops `gates[].evidence`, `direction.label`, `level.why` from upstream, and every `breakdown[].why` (all can carry upstream-author text such as "argue equivalence with Gold Medal and CGPA"). Prompts, report and `jd.md` use only adapter fields; per-gate wording is rebuilt from `requirement` and `status`.

Resume text is the base resume paragraphs joined by `\n`. With empty `profile.evidence`, no taxonomy `evidence` links, a keyword is `matched` only if present in the resume and otherwise `unsupported` or `redflag` (never `supportable`), so scores are conservative and resume-grounded.
**Spike 0 (first implementation task, gates everything):** run the sequence on vendored fixtures and a fictional sample under a temp cwd with a file-system diff (no writes, no throw with empty arrays), confirm `computeFit.score` scale, record golden outputs, **calibrate and fix `stretchMinFit`/`applyMinFit`** (placeholders 35/55 until then), and run **golden test G1**: JD text "5+ years of experience with an MBA", criteria without an MBA => `level.class != 'ok'` and no output string contains "has an MBA" or "Gold Medal". Also confirm that importing `scan.cjs` has no file writes and that the bundle's `fs/path/crypto` stubs are never hit. Never edit vendored files.

**D8. Gemini access.** Port `LLM.generate({task, system, user, schema, signal}) -> {json, usage}`. `GeminiProvider` calls `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` with header `x-goog-api-key` (never in the URL), `generationConfig: {responseMimeType: "application/json", temperature: 0, maxOutputTokens: 1024}`, `systemInstruction` for the system prompt. Default model `gemini-3.5-flash-lite` (owner-supplied; not verified here). Field names and the model id are checked in Spike 0 against current Google docs; a 404 is a fatal, clearly worded configuration error. CLI key only from env `GEMINI_API_KEY`. Only Gemini and Mock ship; the interface allows others. Our validator, not Gemini's schema support, is the enforcement layer (I3).

**D9. Mock mode is a real path** (spec in section 7). `--dry-run` and web mode (c) use it; no key is ever read.

**D10. Data leaves the user's machine only to Google's Gemini API.** CLI live mode requires `provider.acknowledgeDataSharing: true` and prints the destination. The web page shows the privacy notice (section 11). Free-tier terms may allow Google to use submitted content (README states this; wording to be checked against current terms).

## 4. Layout

```
agentic-job-scanner/
  src/core/       agent.mjs planner.mjs policy.mjs gates.mjs dedupe.mjs criteria.mjs schemas.mjs prompts.mjs
                  verify.mjs trail.mjs text.mjs fit.mjs  tools/*.mjs (manifest {name, effects, inputSchema, run})
                  llm/{provider,gemini,mock}.mjs                 <- isomorphic (D3)
  src/adapters/   resume-docx.mjs logs.mjs jd-writer.mjs run-store.mjs scan-source.mjs file-source.mjs fit-node.mjs
  src/vendor/     fitchecker/ (vendored MIT copy, VENDOR.md)   fitchecker.bundle.mjs (generated)
  src/cli/        main.mjs init.mjs
  api/            screen.mjs                      <- Vercel function (web mode b)
  web/public/     index.html app.js style.css     <- static front end (served as-is; generated: samples.json)
  web/            handler.mjs (pure request handler, injected deps) ratelimit.mjs dev-server.mjs (127.0.0.1 only)
  scripts/        vendor-sync.mjs build-web.mjs check-hygiene.mjs check-scan-unchanged.mjs
  config.example/ config.example.json criteria.example.json companies.example.json seen.example.md   (committed)
  config/         real data (gitignored)
  samples/        fictional resume text + docx, postings/*.md, postings.json, expected outputs (committed)
  test/  docs/DESIGN.md  README.md  LICENSE  package.json  vercel.json  .gitignore  .vercelignore
```
`.gitignore` (root-anchored): `/config/ /vendor/ /runs/ /out/ .env *.docx` (except `samples/`). `.vercelignore`: `config/ runs/ out/ vendor/ test/ docs/`. `init` copies `config.example/*` into `config/` without overwriting.

## 5. Tool list

| Tool | Kind | Effects | Purpose |
|---|---|---|---|
| `fetch_posting` | det | network-read (scan only), local-read (file) | Load postings. `scan`: validates `ats` against `{greenhouse, lever, ashby, smartrecruiters}` and `token` against `^[A-Za-z0-9_.-]{1,80}$` before `fetchBoard`. `file`/web: format in section 12. |
| `parse_facts_regex` | det | none | Years, pay, title class, via `core/gates.mjs`. |
| `check_duplicates` | det | none | `dedupe` against seen lines. |
| `check_conflict` | det | none | Section 8 rule 2. |
| `check_level` | det | none | Rules 3 and 4. |
| `check_pay` | det | none | Rule 5. |
| `extract_posting` | LLM | model-call | Structured facts with quotes (section 8 schema). |
| `lookup_company` | det then LLM | local-read, model-call | Funding from `companies.json`, else `lookup_company_recall` (always `unverified`). Disabled in web mode. |
| `classify_role` | det | none | Role family from the title-regex table below; model family can only move it to a stricter class. |
| `score_fit` | det | none | `scoreFit` (D7). |
| `build_evidence` | LLM | model-call | Rationale; every claim carries a verbatim resume quote. |
| `verify` | det | none | Section 10. |
| `write_jd` | det | write-local (CLI) | `jd.md` for Apply/Stretch only. In web mode the same text is returned to the page. |
| `finish` | control | none | Emit result. |

The registry rejects effects outside `{none, network-read, model-call, local-read, write-local}`. No tool sends, applies, posts or pushes. A hygiene test fails if `src/` or `api/` imports `child_process`, contains `git push`, or uses `fetch`/`https` outside `core/llm/gemini.mjs`, `adapters/scan-source.mjs`, `web/ratelimit.mjs` (Upstash) and `web/public/app.js` (calls only `/api/screen`).

**Role-family regex table (`classify_role`, applied to the title, case-insensitive, first match wins):**

| Order | Family | Pattern |
|---|---|---|
| 1 | engineering | `\b(engineer\|developer\|sde\|swe\|architect\|devops\|sre)\b` |
| 2 | sales | `\b(sales\|account (executive\|manager)\|business development\|bdr\|sdr)\b` |
| 3 | product | `\b(product (manager\|owner\|lead\|specialist\|management\|analyst\|operations)\|associate product\|apm\|pm)\b` |
| 4 | category | `\b(category\|merchandis\w*\|buyer\|vendor\|seller (growth\|success)\|marketplace)\b` |
| 5 | enablement | `\b(enablement\|onboarding\|training\|learning\|customer success\|solutions? consultant)\b` |
| 6 | ops | `\b(operations\|ops\|supply chain\|logistics)\b` |
| 7 | program | `\b(program(me)? manager\|tpm\|project manager)\b` |
| 8 | analyst | `\b(analyst\|analytics\|data scientist\|bi)\b` |
| - | other | no match |

Families are `{product, category, enablement, ops, program, analyst, engineering, sales, other}`. A title that matches nothing is `other`, which Skips (rule 7) with reason "title not classified" and is listed in the report under "Skipped as unclassified" so a human can review it. The model's `role_family` is merged by strictness rank (0 = in `preferredRoleFamilies`, 1 = in `stretchRoleFamilies`, 2 = else); the higher rank wins; ties keep the regex family. The model can therefore never turn `other` into `product`.

## 6. Agent loop

```
state = { posting, facts, checks, fit, evidence, verdict, trail, budget }
while (!done && step < budget.maxSteps (14)):
    action = planner.next(state)             // {tool, why}; must be in legalNext(state)
    result = run(tool)                       // timing, error capture, redaction
    trail.push({n, tool, why, ok, ms, ...}); state = reduce(state, result)
```
Default order: `fetch_posting` -> `parse_facts_regex` -> prefilter (`check_duplicates`, `check_conflict`, `check_level`, `check_pay`, funding from config, `classify_role`) -> `extract_posting` -> `lookup_company` -> `score_fit` -> `build_evidence` -> `decide` -> `verify` -> `write_jd` -> `finish`.

**Adaptive decisions (each logged as `why`):**
1. **Short-circuit.** A hard Skip (policy rules 1-7) from regex-only facts skips all LLM tools and `build_evidence`.
2. **Skip `lookup_company`** when the company is in `companies.json` or the posting supplies `fundingStage`.
3. **Re-fetch once** when a `scan` posting has < 80 chars of text; still short => Skip, reason `posting text unavailable`.
4. **Disagreement parse.** If regex and model disagree on years or pay, re-run `parse_facts_regex` on the sentence in `years_quote`/`pay_quote`. A quote that is not a substring of the JD discards the model value (logged). Otherwise the stricter value applies.
5. **Repair retry.** `extract_posting` schema failure: one re-invocation with the validator message.
6. **Thin JD.** No required or responsibility keywords from `score_fit`: `lowConfidence`, verdict capped at Stretch.
7. **Circuit breaker.** On Gemini 429/quota the run sets `llmDisabled`; remaining postings use Mock evidence and `degraded: true`, with a trail note and report banner (web: `mock-fallback`, section 11).
8. **Verify failure.** One `build_evidence` retry with the failure messages; second failure => deterministic evidence, `degraded: true`.

**Budgets.** An LLM call is one logical task invocation; HTTP retries (up to 3 attempts on network errors, 429/5xx with 1 s then 3 s backoff) do not count. CLI cap per posting **5 = `extract_posting` 2 + `lookup_company` 1 + `build_evidence` 2**; web cap **4** (no lookup). Cap reached before `build_evidence` completes => deterministic evidence, `degraded: true`. Other limits: `maxSteps` 14, 20 s per HTTP attempt (web: 12 s), web total deadline 40 s per request, CLI `--max-postings` default 15, sequential. A budget breach ends the posting with the verdict from known facts, `degraded: true`; it never throws.

## 7. Mock specification (`llm/mock.mjs`)

| Task / field | Mock rule |
|---|---|
| `extract_posting.company`, `title` | copied from the posting |
| `min_years_experience`, `years_quote` | max of `yearsReq` entries (core port) and its context sentence |
| `min_pm_years` | max `min` among `yearsReq` entries flagged `product` |
| `requires_pm_title` | `true` if title matches `\bproduct manager\b` and not `\b(associate\|assistant\|junior\|apm\|intern\|trainee)\b`, or the JD matches `(experience\|background) as an? (product manager\|pm)\b` |
| `pay` | `null` (the regex port in `gates.mjs` already covers pay) |
| `role_family` | from the regex table in section 5 |
| `seller_entity_signals` | `[]` |
| `injection_suspected` | phrase scan: `ignore (all\|any\|the)? ?(previous\|prior\|above) instructions`, `system prompt`, `you are now`, `disregard .{0,30}(rules\|instructions)`, `reveal .{0,20}(key\|prompt)` |
| `lookup_company_recall` | `{stage: 'unknown'}` |
| `build_evidence` | first **N = 3** resume sentences, in document order, that contain a keyword with status `matched` (checked with `textHasKeyword`); sentences split on `(?<=[.!?])\s+\|\n`, truncated to 300 chars; `claim` = the keyword's canonical name; `jd_quote` = first JD line containing that keyword; `rationale` = "Resume mentions: <canonical names> (deterministic mode, no model reasoning)". No matched keyword => `evidence: []`. |

Same schemas, same verifier as live mode.

**Run-mode semantics.**
- `--dry-run` = Mock provider. The code path never reads `GEMINI_API_KEY` (a test sets the variable to a sentinel and asserts it appears nowhere in output). It forces `--source file` unless `--source scan` is given explicitly; with `scan`, ATS GET requests still happen (read-only; "dry-run" means "no model", not "offline").
- `jd.md` goes to `--out <dir>` if given, otherwise `./out/tasks`; `config.outputRoot` is ignored in dry-run. `runs/<date>/` (trail JSON, `REPORT.md`) is always written under `./runs`.
- Because role-family `other` Skips, every committed sample posting has a title that matches the table.

## 8. Decision policy (`policy.mjs`, pure) and criteria

Inputs: facts, checks, company info, fit, criteria. Output `{verdict, reasons[], caps[]}`. Rules are evaluated in order; the first matching hard rule (1-8) decides, all check results are logged.

**Criteria schema** (`config/criteria.json`; unknown keys rejected; `criteria.validate()` runs before anything else; defaults below are the shipped example values and belong to no real person):

| Field | Type, range | Default | Consumed by |
|---|---|---|---|
| `experienceYears` | number 0..40 | 3 | fit profile; `classifyLevel` |
| `hasPmTitle` | bool | false | rule 4 |
| `pmYears` | number 0..40 | 0 | rule 4 |
| `skipAtYears` | int 1..40, `> stretchAtYears` | 6 | rule 3 |
| `stretchAtYears` | int 1..40 | 5 | rule 9, `classifyLevel` |
| `skipOverBy` | number 0..10 | 1 | rule 4: Skip if required PM years `> pmYears` by at least this margin |
| `minFundingStage` | enum `any,seed,a,b,c,d-plus,listed,established` | `c` | rule 6 |
| `payFloorAnnualInr` | number 0..1e8 | 1200000 | rule 5. Annual gross INR; converting an in-hand monthly target is the user's job |
| `payUnstated` | enum `pass,stretch` | `stretch` | rule 9 |
| `preferredRoleFamilies` | enum[] (family list in section 5), <= 9 | `["product"]` | rule 7, role merge |
| `stretchRoleFamilies` | enum[] | `["category","ops","enablement"]` | rules 7, 9 |
| `applyMinFit`, `stretchMinFit` | number 0..100, `stretchMinFit < applyMinFit` | 55, 35 (placeholders until Spike 0) | rules 8, 9 |
| `conflict` | `{entities: string[], phrases: string[]}` each <= 50 items, <= 80 chars | both `[]` | rule 2 |
| `education`, `certifications`, `languages`, `locationAliases` | string[] <= 50 of <= 80 | `[]` | fit profile |
| `locationLabel` | string <= 80 | `""` | fit profile |
| `fitRulesOverride` | object, deep-merged only into keys existing in `defaults/rules.json`; **CLI only** | `{}` | D7 |

`validate()` returns `{errors[], warnings[]}`; errors are fatal (exit 2, listing fields). **Warning when `conflict.entities` and `conflict.phrases` are both empty**: "conflict guardrail is OFF"; the report header repeats it and the README states it.

| # | Rule | Result |
|---|---|---|
| 1 | `dedupe.status == 'repeat'` | Skip, cite the log line. `similar` adds a report warning only. |
| 2 | Conflict (below) | Skip, cite the matched entry |
| 3 | Required years `>= skipAtYears` | Skip |
| 4 | `requires_pm_title` and `hasPmTitle == false`, or required PM years exceed `pmYears` by `>= skipOverBy` | Skip |
| 5 | Pay stated and `annualInr < payFloorAnnualInr` | Skip |
| 6 | Funding rank below `minFundingStage` (mapping below) | Skip |
| 7 | Role family not in preferred or stretch lists | Skip |
| 8 | `fitPct < stretchMinFit` | Skip |
| 9 | Any of: required years `>= stretchAtYears`; family in the stretch list; `fitPct < applyMinFit`; funding unknown/unverified; `lowConfidence`; pay unstated and `payUnstated == 'stretch'`; no `matched` keyword in the fit; `degraded` | Stretch |
| 10 | Otherwise | Apply |

**Rule 2 conflict matching.** Normalise (NFKC, lowercase, collapse whitespace). `entities`: word-boundary match (`(?<![\p{L}\p{N}])entity(?![\p{L}\p{N}])`, escaped) against the company name, each alias from `companies.json`, and the first 500 characters of the JD. `phrases`: plain substring match over the full JD. Additionally any model `seller_entity_signals[]` item matching an `entity` is a hit (the model can only add a Skip, I1). Any hit => Skip citing the entry and where it matched. For the `scan` source `EXCLUDE_COMPANY` is also applied (D5).

**Rule 5 pay (port of `payGate`, finding 2).** `parsePay(posting)` in `core/gates.mjs` reproduces `scan.cjs` `payGate` exactly: INR `pay[]` entries use `max` as annual; `salaryRange` INR with `interval` containing `month` is multiplied by 12, otherwise taken as annual; else free text (`payText` + JSON of `salaryRange` + JD text) is parsed for `Rs|INR|₹` amounts with units `lpa|lakh|lac|l`, `k`, `cr|crore`, single or range, taking the high end, ignoring values below 1e5. Non-INR is unstated. Result `{stated, annualInr}`. The model `pay` is used only when the port finds nothing, `currency == 'INR'`, `period == 'year'`, and `pay_quote` is a substring of the JD; it then supplies `annual_max`. Monthly or non-INR model pay is ignored (unstated, with a report note). Known upstream quirk kept for parity: free text such as "Rs 1.2 lakh per month" is read as 120,000 annual and Skips; listed in risks and fixed later in both places.

**Rule 6 funding mapping.** Rank order `none < seed < a < b < c < d-plus < listed < established`. Source field is `companies.json` `fundingClass` first, then `fundingPass`:

| `fundingClass` | Rank | Notes |
|---|---|---|
| `excluded` | n/a | Skip (conflict-class), reason "excluded in companies file", regardless of stage |
| `fail` | `none` | below every stage except `any` |
| `late` | `d-plus` | |
| `acquired` | `established` | |
| `listed` | `listed` | |
| `established` | `established` | |

`fundingPass == false` forces Skip when `minFundingStage != 'any'`. For postings with no `companies.json` entry, rank comes from the posting's optional `fundingStage` (source `input`, trusted as supplied) else model recall (source `model`, `unverified`): unknown/unverified only triggers Stretch (rule 9), never Skip, never Apply. `config.example/companies.example.json` has one fictional entry per class; one policy test per class and per `minFundingStage` boundary.

**Extraction schema** (strings length-capped; unknown keys rejected): `company`, `title`, `min_years_experience` (number|null), `years_quote`, `min_pm_years`, `requires_pm_title` (bool), `pay` `{currency, period 'year'|'month'|'hour'|'unknown', annual_min, annual_max, pay_quote}` or null, `role_family` (enum), `seller_entity_signals[]` (<= 10 strings of <= 80), `injection_suspected` (bool). **Merge:** numeric requirements take the max of regex and model; pay per rule 5; role family by strictness rank (section 5); `requires_pm_title` is OR; every override is logged.

## 9. Invariants and ownership

| ID | Invariant | Enforced by (layer) | Why there |
|---|---|---|---|
| I1 | No model output can raise a verdict above what regex facts, config data and deterministic evidence give | `policy.mjs` (model values only tighten) and `verify` check 4 | Pure code is testable and cannot be prompted |
| I2 | The agent has no side effect beyond local writes (CLI) and calls to the ATS hosts, Gemini and rate-limit store | tool registry effect enum + hygiene test | Static check catches new tools early |
| I3 | Every model output is schema-validated before use | `llm/provider.mjs generateValidated` wrapper | Single choke point for all tasks |
| I4 | Every resume claim shown has a verbatim resume quote | `verify` check 2 | Fit must be grounded |
| I5 | No `jd.md` for Skip or error; never outside root; never overwritten | `adapters/jd-writer.mjs` | Closest to the file system |
| I6 | Keys and pasted/resume/JD text never reach logs, trails or errors | `trail.mjs` redaction, `web/handler.mjs` log whitelist | Both sinks funnel through these two modules |
| I7 | Personal data lives only in gitignored `config/` | `.gitignore`, `check-hygiene.mjs` | Publication risk is at the repo boundary |

## 10. Self-verification (`verify.mjs`)

1. **Schema:** every model output validates (`schemas.mjs`).
2. **Quote grounding:** each evidence `resume_quote` must be a substring of the resume text after whitespace, case and Unicode-quote normalisation; failing items are dropped. JD quotes are checked against the JD.
3. **No unsupported claims:** each keyword the rationale calls matched must be `matched` in the fit output. Keywords with status `redflag` or `unsupported` are never cited as evidence; `redflag` is ignored by evidence building.
4. **Verdict consistency (testable form):** run `decide()` twice: `reported` from the full state, and `noLlm` from a state with `llm = null` (regex-only facts, config-only funding, deterministic Mock evidence). Require `decide(full) == reported` and `rank(reported) <= rank(noLlm)` with `Skip=0 < Stretch=1 < Apply=2`. Both verdicts are logged. Failure => retry per decision 8, then force the `noLlm` verdict.
5. **Injection:** phrase scan plus `injection_suspected` give a visible warning only; they never change the verdict.
6. **Output sanitation:** strip control characters, cap lengths, redact `AIza[0-9A-Za-z_-]{35}`.

## 11. Public web demo (required deliverable)

**Overview.** A static page plus one serverless function lets a visitor paste a JD and resume text (or pick bundled fictional samples), edit criteria, and receive the verdict, resume-grounded evidence and the step-by-step audit trail. Everything runs on free tiers. Three modes:

| Mode | Where the loop runs | LLM | Key | Network from visitor's browser |
|---|---|---|---|---|
| (a) Bring-your-own key | browser (`core/` is isomorphic, fit via the bundle) | Gemini, called from the browser | typed in the page, held in a JS variable only | Gemini API only |
| (b) Owner key | Vercel function `api/screen.mjs` | Gemini with env `GEMINI_API_KEY` | server env only | own origin `/api/screen` |
| (c) Mock | browser | Mock | none | none (works offline after load) |

Mode (a) never sends the key, or anything derived from it, to our server: `app.js` has a pure function `buildApiRequest()` used only by mode (b), which cannot include the key field (unit-tested). The key input is `type=password autocomplete=off`, never written to `localStorage`/cookies/URL, and cleared on mode switch. **Assumption (Spike W0):** the Gemini REST endpoint accepts browser CORS requests with the `x-goog-api-key` header. If it does not, mode (a) is **removed**, not proxied, because proxying would route the key through our server.

**Function contract.** `POST /api/screen`, `Content-Type: application/json`:
`{posting: {company, title, text, url?, location?, payText?, fundingStage?}, resume: string, criteria: {...}, seen?: string[]}` => 200 `{result: {verdict, reasons[], fitPct, evidence[], gaps[], jdMd}, trail, meta: {mode: 'live'|'mock-fallback', degraded, remainingToday}}`. One posting per request. The server runs `validate` (strict, `web` profile) on everything:

| Input | Limit | On failure |
|---|---|---|
| Whole body | <= 60,000 bytes, counted while streaming | 413 `TOO_LARGE` |
| `Content-Type` | `application/json` | 415 |
| Method | POST only | 405 |
| `posting.text` | 80..20,000 chars; company <= 120; title <= 200; `url` <= 500, http(s) only, **never fetched** | 400 `INPUT_INVALID` with field names |
| `resume` | 200..20,000 chars | 400 |
| `criteria` | schema in section 8, `web` profile: `fitRulesOverride` rejected, <= 4 KB | 400 |
| `seen` | <= 50 lines of <= 200 chars | 400 |
| `Origin` | exact match against env `ALLOWED_ORIGINS` (comma list); missing or different => 403 | 403 `ORIGIN` |

**Rate limit and cost control (free-tier only, no database).** State lives in Upstash Redis REST (free tier; limits not verified, owner checks current quota) through `web/ratelimit.mjs`, one pipelined call per request: `INCR` and `EXPIRE 90000 NX` on `rl:ip:<sha256(ip + RL_SALT + UTC date)>` and on `cap:global:<UTC date>`. Defaults: `IP_DAILY_LIMIT=5`, `GLOBAL_DAILY_CAP=150` requests (<= 600 model calls, kept under the Gemini free quota, which the owner confirms). IP comes from the first `x-forwarded-for` entry set by Vercel's edge (trusted only on Vercel); raw IPs are never stored, only the salted hash, expiring in 25 h.
- Per-IP limit exceeded: **429** with `Retry-After`; the page then offers modes (a) and (c).
- Global cap reached, Gemini 429/quota, or KV unreachable (**fails closed**): the function runs the **Mock** provider and returns `meta.mode = 'mock-fallback'`; the page shows a banner. Abuse can never uncap spend because there is no spend.
- **Trade-off, stated:** without KV (`UPSTASH_*` unset) mode (b) is disabled and the function serves mock-fallback only. In-memory counters are not used for enforcement because serverless instances do not share memory and reset on cold start. A free Upstash KV is the only free option that gives a shared counter; its outage degrades to mock, not to open access.
- Budgets: web LLM cap 4, 12 s per attempt, 40 s total deadline, `maxDuration` 60 in `vercel.json` (Hobby limit to be verified in Spike W0; if lower, deadline is reduced to fit), `maxOutputTokens` 1024.

**Security.**
- No secret in client code or generated files; `check-hygiene.mjs` scans `web/` and `api/` for key patterns. Mode (b) key is only read inside `api/screen.mjs` from `process.env`.
- Same-origin only: the function sends **no** `Access-Control-Allow-Origin`; cross-origin browser calls fail, and the `Origin` check rejects mismatches. This is not authentication (non-browser clients can forge `Origin`); the rate limits are the real control.
- **No server-side URL fetching.** The function makes outbound requests only to `generativelanguage.googleapis.com`, the Upstash host from env and, in mode (b) only, two fixed Wikidata templates on `https://www.wikidata.org/w/api.php` (`wbsearchentities`, `wbgetentities`; see section 22). `posting.url` is displayed as text and never fetched, and the company name is only ever a percent-encoded query value, so it cannot change the host or path.
- **Prompt injection:** JD and resume text are wrapped between per-request random nonce delimiters and declared untrusted in the system prompt; the model has no tools and no verdict authority; outputs are schema-validated; quotes are verified (I1, I3, I4). The residual risk is a skewed rationale, which the verifier bounds.
- **Output rendering:** the page uses `textContent` only (hygiene test fails on `innerHTML`, `outerHTML`, `document.write`, `eval`); links are never built from model or user text; `jd.md` download uses a `Blob` of `text/markdown`.
- **No logging of pasted text (I6):** the function's only log call is `logSafe({mode, verdict, status, ms, code})` from a field whitelist; `console.*` elsewhere in `api/` and `web/` fails the hygiene test. Error paths pass error codes, never error objects or bodies. Vercel does not log request bodies.
- **Headers** (in `vercel.json`, asserted by a test that parses it): `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' https://generativelanguage.googleapis.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store` on `/api/*`. No inline scripts, no third-party scripts, no analytics.
- **Privacy notice** (shown before first use, text in `web/public/index.html`, quoted in README): "In modes (a) and (b), the job text, resume text and criteria you paste are sent to Google's Gemini API to produce the screening. We do not store or log them. Google's free-tier terms may let Google retain and use submitted content. Do not paste anything you are not willing to send to Google. Mode (c) sends nothing."
- Deployment is an owner action; this workflow does not deploy. Local checks use `web/dev-server.mjs`, which binds to `127.0.0.1` only. The deployed project excludes `config/` (`.vercelignore`).

**Visitor-editable criteria.** The page has a form for `minFundingStage`, `skipAtYears`, `stretchAtYears`, `experienceYears`, `hasPmTitle`, `pmYears`, `payFloorAnnualInr`, `payUnstated`, role-family lists, `applyMinFit`, `stretchMinFit` and the conflict list, pre-filled from `web/public/defaults.criteria.json` (generated from `criteria.example.json`). The owner's real values stay in `config/` and are never part of the build.

**One source of truth.** Browser, function and CLI import the same `src/core/**` and the same bundle. `scripts/build-web.mjs` only copies/generates `web/public/` assets (`defaults.criteria.json`, `samples.json`, and `core/` + bundle as ES module files served from `'self'`); it contains no logic. A parity test runs the sample postings through the CLI path, the `web/handler.mjs` path (injected stubs) and the browser entry (run under Node with `fetch` and DOM stubbed) and requires identical verdicts and trails.

## 12. Data flow and file formats

CLI: `config/companies.json` -> `scan` adapter (or `file` source) -> candidates -> per posting `runPosting` -> `runs/<date>/<slug>.trail.json`, `runs/<date>/REPORT.md`, `<workspaceRoot>/<outputRoot>/<slug>/jd.md`. Non-ATS companies are listed in the report as "check manually". Resume: `config.json: resume.path` (the base `.docx`, read-only via `docxParagraphs`). Logs: `config.json: logs[]` (the screening checklist and tracker, opened read-only).

**`file` source input (CLI `--input <path>`, also the shape of `samples/`).**
- A `.json` file containing an array (<= 200) of `{company, title, text, url?, location?, id?, payText?, fundingStage?}`; or a directory of `.md` files (<= 200) where each file is front matter then body: first line `---`, single-line `key: value` pairs (keys `company, title, url, id, location, payText, fundingStage`; no YAML parser, no nesting), a closing `---`, then the JD text as the body.
- Required: `company` (<= 120), `title` (<= 200), `text` (80..20,000 chars after trim). Optional: `url` (http(s), <= 500, never fetched), `location` (<= 120), `id` (<= 80, string), `payText` (<= 200), `fundingStage` (enum `seed,a,b,c,d-plus,listed,established`). **Unknown keys reject the entry.** A bad entry is skipped with trail record `JD_INVALID` and the run continues. Duplicate `id` values: first kept, warning. Committed samples: `samples/postings.json` and `samples/postings/*.md` in exactly this shape.

**Output location.** `config.json` has `workspaceRoot` and `outputRoot`; code default of `outputRoot` is `./out/tasks`; `init` writes `outputRoot: ".agents/tasks"` and a `workspaceRoot` placeholder. `jd.md` path `<workspaceRoot>/<outputRoot>/<company-slug>-<title-slug>/jd.md`. The writer rejects paths resolving outside the root and never overwrites (logs "exists, skipped"). No `jd.md` for Skip or error (I5).

**Dedupe contract.** `dedupe(company, posting, seenLines) -> {status: 'new'|'repeat'|'similar', line: {file, n, text}|null, note}`; `REPEAT -> repeat`, `DIFFERENT_ROLE -> similar`, `NEW_COMPANY -> new`. Company matching is case-insensitive word-boundary on name or alias. `seenLines` come from `adapters/logs.mjs` (each non-empty line of each log file; web: the `seen` array). Only `repeat` Skips. Example lines for `config.example/seen.example.md` (fictional):
```
| 3 | 2026-01-10 | Northwind Labs | Associate Product Manager | Applied | https://example.com/jobs/12345 |
- Tailspin Systems: Product Analyst (Skipped: requires 7+ years)
```

**Audit trail** (`runs/<date>/<slug>.trail.json`; web returns the same object):
```json
{ "runId": "2026-01-15T10-02-11Z-a1b2", "posting": {"company": "Northwind Labs", "title": "Associate Product Manager", "idHash": "9f2c1a"},
  "mode": "live", "model": "gemini-3.5-flash-lite", "criteriaHash": "5d41ab", "degraded": false,
  "steps": [ {"n": 1, "tool": "parse_facts_regex", "why": "start", "ok": true, "ms": 3, "output": {"minYears": 3, "pay": null}},
             {"n": 2, "tool": "extract_posting", "why": "prefilter passed", "ok": true, "ms": 1840, "llm": {"task": "extract_posting", "attempts": 1, "promptHash": "c7e0", "usage": {"in": 912, "out": 140}}} ],
  "verdict": "Stretch", "reasons": ["fit 48% below applyMinFit 55", "funding unverified (model recall)"], "createdAt": "2026-01-15T10:02:14Z" }
```
Prompts, resume text, JD text and keys are never stored; digests are SHA-256 prefixes. Console output is limited to run id, slug, verdict and step names.

`jd.md`: title, company, apply URL, location, verdict, reasons, fit %, evidence with quotes, gaps, posting facts with source, funding basis and its source, then the full JD text.

## 13. Validation of other external inputs

| Input | Required | Type / limit | On failure |
|---|---|---|---|
| `config/criteria.json` | yes | section 8 | Fatal, exit 2, fields listed |
| `config/config.json` | yes | known keys only; `resume.path`, `logs[]`, `scanner.dir` must exist where used | Fatal for resume; warn for a missing log; `scan` exits 1 |
| Resume `.docx` | yes | <= 5 MB; text 200..20,000 chars | Fatal, exit 2 |
| `companies.json` | for `scan` | `ats` in enum; `token` pattern; `fundingClass` known | Entry skipped, warn |
| Model JSON | always | task schema | One repair retry (extract only), then degrade |
| CLI flags | n/a | unknown flag, including `--company`/`--no-write-jd`, => usage, exit 2; `--max-postings` integer 1..200; `--input` path must exist | exit 2 |

## 14. Error handling

| Operation | Failure | Class | Caller gets | Log |
|---|---|---|---|---|
| Gemini HTTP | network error, 5xx | recoverable, 3 attempts with backoff | retry, then degrade posting | warn |
| Gemini HTTP | 429 / quota | recoverable for run | circuit breaker; web `mock-fallback` | warn |
| Gemini HTTP | 401/403 | fatal | CLI exit 3 naming `GEMINI_API_KEY` without echoing it; web mode (a) shows "key rejected", mode (b) falls back to mock and logs `PROVIDER_AUTH` | error |
| Gemini HTTP | 404 model | fatal | CLI exit 3 "model not found: check provider.model"; web falls back to mock | error |
| Model output | schema invalid | recoverable once | repair retry, then `unknown`/degraded | warn |
| `fetchBoard` | non-200, timeout | recoverable | company listed as fetch failed | warn |
| fit adapter | throws | recoverable per posting | Skip, reason `fit scoring failed`, error message in trail | error |
| `docxParagraphs` | unreadable | fatal | exit 2 | error |
| `write_jd` | path outside root, I/O error | recoverable per posting | trail `ok:false`, verdict kept, report notes "jd.md not written" | error |
| Log files | missing | recoverable | warn; dedupe on files present | warn |
| Upstash | timeout, non-2xx | recoverable | fail closed to mock-fallback | warn |
| Web handler | invalid input / origin / size | caller error | 400/403/413/415/405, JSON `{error: CODE, fields?}`, no echo of input | none (counted) |
| Budget breach | any | recoverable | `degraded: true` | warn |

Exit codes: 0 success, 1 source unavailable, 2 config/input error, 3 provider fatal. Errors never print prompts, keys or resume text.

## 15. Security and public-repo hygiene

- CLI: no server, no listening socket. Outbound only to ATS hosts (via `lib.cjs`) and `generativelanguage.googleapis.com`. Web: section 11.
- Key only from env (`GEMINI_API_KEY` for CLI and function) or the page field (mode a); never logged, never in the trail or an error. `check-hygiene.mjs` greps committed files for `AIza[0-9A-Za-z_-]{35}` and `GEMINI_API_KEY\s*=\s*\S`.
- Personal data (resume path, seen files, tracker, pay floor, criteria, conflict list, real company funding data) lives only under gitignored `config/`; examples are fictional.
- `check-hygiene.mjs` scans `src/ api/ web/ docs/ samples/ config.example/ README.md` for drive-letter absolute paths, `.docx` outside `samples/`, email addresses, secret patterns, `innerHTML`-class sinks, `console.*` in `api/` and `web/`, and (**locally only**) every term in gitignored `config/hygiene-denylist.txt`. CI runs only the generic checks.
- No employer-internal data anywhere. The conflict list is user data in `config/criteria.json`; code and docs say only "conflict list".
- No `git push`: no remote is configured; local commits only, clean history from the first commit.

## 16. Testability

**Unit (no network, no key):** `gates` (years, level boundaries 4/5/6, pay fixture classes of D4, role regex table, PM-title heuristic), `dedupe`, `policy` (every rule row, every `fundingClass`, conflict matching cases: case, word boundary, alias, JD head vs full, `seller_entity_signals`), `criteria.validate` (ranges, unknown keys, ordering, empty-conflict warning, web profile), `schemas`, `verify` (tampered quote, raised verdict via the `noLlm` comparison), `trail` redaction, `jd-writer` (escape, no overwrite, none for Skip), file-source parser (JSON and front matter, unknown keys, duplicates), planner decisions 1-8 with a scripted mock LLM, Mock spec table, G1 (MBA phrase), ratelimit with injected KV, handler (each 4xx code, origin, size, fallback paths, log whitelist).
**Integration (offline):** full `runPosting` over `samples/` with Mock and golden trails; CLI `--dry-run --source file`; Gemini provider against a stub `fetch` (200, 429, 401, 404, malformed JSON); fit golden outputs; bundle parity and poisoned-stub test; vendored hash and `git check-ignore` tests; CLI/handler/browser parity (section 11); `vercel.json` header test; hygiene script on the repo.
**Owner-local only:** parity with `scan.cjs`; `check-scan-unchanged.mjs`. **Manual:** live Gemini smoke, Vercel deploy and Spike W0.

## 17. Spikes (before building on them)

- **Spike 0:** fit sequence, score scale, thresholds, G1, `scan.cjs` import safety, bundle stubs, Gemini field names and model id (D7, D8).
- **Spike W0:** Gemini browser CORS with `x-goog-api-key`; Vercel Hobby `maxDuration`; Upstash REST pipeline and free limits; `vercel.json` header behaviour.

## 18. Risks

1. Fit-checker output is conservative (no owner evidence); thresholds may Skip good roles. Mitigation: Spike 0 calibration, per-keyword status in reasons.
2. Gate logic duplicates `scan.cjs`. Mitigation: D4 table, parity test.
3. Model id `gemini-3.5-flash-lite` and Gemini field names unverified; handled in Spike 0, 404 is a clear fatal.
4. Free-tier quota: circuit breaker, `--max-postings`, web global cap; exhaustion degrades to mock, never errors out.
5. Hallucinated funding: recall is `unverified` and can only cap to Stretch.
6. Regex pay/years misses: model facts are cross-checked by quotes; unstated pay follows `payUnstated`. Known `payGate` quirk on monthly free text kept for parity.
7. `requires_pm_title` heuristic can over-skip "Product Manager" titles; documented, tunable via `skipOverBy`/`hasPmTitle`, covered by fixtures.
8. Prompt injection: bounded by section 11; residual is a skewed rationale.
9. Public-release leakage: hygiene script, anchored ignores, fictional samples, local denylist (not runnable in CI).
10. ATS fetch scope: fixed hosts only, no size cap on bodies; accepted.
11. Vendored copy drift: `VENDOR.md` SHA, deliberate `vendor-sync`.
12. Data sharing with Google: acknowledgement flag, privacy notice.
13. Web: quota-exhaustion by a determined visitor degrades the shared mode to mock for the day; mitigated by per-IP limit, but the global cap is a shared resource. Origin check is weak against non-browser clients. Upstash outage degrades to mock.
14. `scan.cjs` edit touches a private file: scripted byte-identical regression and two-hunk diff check.

## 19. Out of scope

Applying, messaging, any GitHub write; LLM-driven planner; server-side URL fetching in the web demo; user accounts, a database, persistent storage of pasted text; paid tiers; scraping the ~49 non-ATS companies; resume tailoring/generation; multi-resume ranking; currency conversion; live funding lookup via web search; deploying (owner action).

## 20. Responses to design review (revision 2 findings and owner decision)

| # | Sev | Response |
|---|---|---|
| Owner | - | Web demo restored as an in-scope component (section 11): static front end plus one Vercel function; modes a/b/c; rate limit, caps, fallback; SSRF-free, CSP/origin, injection handling, no text logging, privacy notice; visitor criteria; shared isomorphic core (D3, D6). |
| 1 | MED | Fixed. Adapter drops `gates[].evidence`, `direction.label`, `level.why`, `breakdown[].why`; level class is recomputed from `core/gates.mjs`, ignoring the MBA path; golden test G1 (D7, Spike 0). |
| 2 | MED | Fixed. `core/gates.mjs` ports `payGate` exactly (monthly x12, LPA/lakh/cr text, INR only); rule 5 reworded; model pay only fills a gap for annual INR with a JD quote; parity fixture classes listed (D4, section 8). |
| 3 | MED | Fixed. Mapping table for `excluded, fail, late, acquired, listed, established`, rank order, `fundingPass:false` rule, example entries and one test per class (section 8). |
| 4 | MED | Fixed. `file` source format, limits, front matter, unknown-key rejection, samples shape, validation row (section 12, 13). |
| 5 | MED | Fixed. Mock specification table with every field, N = 3 evidence rule, and `--dry-run` semantics for source, key, `jd.md` and `runs/` (section 7). Role-family regex table added (section 5). |
| 6 | MED | Fixed. `criteria.conflict = {entities, phrases}`, matching rule, `seller_entity_signals` consumed by rule 2, `EXCLUDE_COMPANY` applied for the scan source, empty-list warning and README statement (section 8). |
| 7 | MED | Fixed. Scripted warm-cache baseline, byte-identical comparison of stdout and all result files, two-hunk diff assertion, agent CLI rejects `--company`/`--no-write-jd` (D5). `job-scan` is not under git, so `git diff --no-index` against a saved copy. |
| 8 | MED | Fixed. Criteria table with type, range, default and consuming rule; unknown keys rejected; `stretchMinFit < applyMinFit` validated; `fitRulesOverride` merge scope (section 8). |
| 9 | NIT | Fixed. Invariants I1..I7 in section 9; all references resolve. |
| 10 | NIT | Fixed. Check 4 is `rank(reported) <= rank(noLlm)` plus equality with recomputed `decide`, both logged (section 10). |
| 11 | NIT | Fixed. `redflag` added to adapter type; evidence building and verify check 3 ignore it (D7, section 10). |


---
## 21. Addendum: simplified demo and tailoring
- **Detection** (`src/core/detect.mjs`, pure regex): reads company, title, location, pay text, URL and funding stage from pasted JD text. `company` and `title` are optional in `validateScreenInput`. Priority: visitor value, then model value (`extract_posting` gained optional `location`, same single call), then regex. Fallbacks are `Unknown company` and the first JD line; they are used for the run only and never reported as detected.
- **Tailoring** (`tailor_resume` tool, `src/core/tailor.mjs`): planned after `verify` and before `write_jd`, only when `env.tailor` is true and the verdict is Apply or Stretch. The web always enables it; the CLI needs `--tailor`, so default CLI output and goldens are unchanged. The model returns only `{summary, summary_quotes, lines:[{resume_quote, keywords}]}`. Code (`verifyTailoring`) keeps a line only if its quote is at least 15 characters and a verbatim `normQuote` substring of the resume, and then outputs the original resume line. The summary is kept only if all its quotes are verbatim, every number and capitalised word appears in the resume, and it names no non-matched fit keyword. Gaps come from `fit.keywords` with status `unsupported`, computed by code. Ungrounded output is dropped by code, never by the model.
- **Budget**: `CAPS = {cli:{total:5,tailor:1}, web:{total:4,tailor:1}}`; at most one extra call (web 5, CLI with `--tailor` 6). Mock mode, budget exhaustion and model failure use `mockTailoring` through the same verifier, without changing the verdict.
- **Trail**: `TRAIL_WHITELIST.tailor_resume` holds numbers and a boolean only (invariant I6); a test slides a 20-character window over the resume and JD against the serialised trail.
- **Privacy**: the optional resume memory lives in `web/public/resume-store.js` (pure, injected storage); only `app.js` touches `localStorage`. It is opt-in, removable, and not part of any request except the visitor's own screening request. `sessionStorage` and cookies stay banned by test.
- **CSP and limits**: `vercel.json` is unchanged (same-origin module imports and `localStorage` need no CSP change). Rate limits and `web/handler.mjs` are unchanged.
- **Open decisions**: default `minFundingStage` is `c`, so a posting with unknown funding tops out at Stretch (change to `any`?); default mode stays mock (default the public page to mode (b)?); CLI tailoring is opt-in (make it default?); Try a sample fills funding stage from sample metadata because it cannot be regex-detected from those samples.

## 22. Addendum: funding-stage detection
The funding gate (`minFundingStage`, default `c`) used to see only `companies.json` or a value typed by the visitor, so most pasted postings topped out at Stretch. The stage now comes from four sources, resolved in code by `resolveFunding` (`src/core/policy.mjs`):

| Precedence | Source (`facts.funding.source`) | Where it comes from | Verified | Gate effect |
|---|---|---|---|---|
| 1 | `config` | `companies.json` entry | yes | rule 6 may Skip, rule 10 may Apply |
| 2 | `user` | CLI file field `fundingStage`, or the page select after the visitor touched it (was `input`) | yes | same |
| 3 | `jd-text` | `detectFundingStage` (`src/core/funding.mjs`) on the posting text: Series A-H, pre-seed/seed with funding context, `NYSE`/`NASDAQ`, `EXCH: TICKER`, "listed on/traded on", "publicly traded", Fortune 100/500 as the employer, "unicorn" | yes | same |
| 4 | `public` | Wikidata lookup, returns only `listed` or `established` | yes | same |
| 5 | `model` | `funding_stage_recall` inside the existing `extract_posting` call (no extra request) | no | never Skips (rule 6 ignores unverified), never lifts Stretch to Apply (rule 9 cap "funding unknown or unverified"); confidence is display only |
| 6 | `none` | nothing found | no | rule 9 cap |

`noLlmDecision` keeps `jd-text` and `public` and drops `model`, so the verify consistency check holds. "bootstrapped" and "YC-backed" are recognised as hints with no stage, because mapping them to `seed` would Skip under `minFundingStage: c`.

Mode matrix:

| Mode | JD text | Model recall | Wikidata | User field |
|---|---|---|---|---|
| (a) browser key | yes | yes | no | yes |
| (b) server | yes | yes | yes, only when the IP then global limiter allowed live mode | yes |
| (c) mock | yes | no | no | yes |
| CLI live | yes | yes | yes | yes (file field) |
| CLI dry-run | yes | no | no | yes (file field) |

- **CSP unchanged.** `connect-src` stays `'self'` plus `generativelanguage.googleapis.com`; the browser never calls Wikidata, so modes (a) and (c) have no public lookup.
- **Public lookup guarantees** (`src/adapters/public-lookup.mjs`, Node only, injected `fetchImpl`): fixed host `www.wikidata.org` and path `/w/api.php`, two templates built with `URLSearchParams` (the company name is a percent-encoded query value), `assertAllowed` before every call, `redirect: 'manual'` and any 3xx is an error, 3 s timeout, 1.5 MB body cap, at most 2 requests per screening, in-memory cache (found and not-found only, 1 h, 200 entries), never throws, never logs. It runs only after the request passed the IP then global limiter (never on 429, never in mock-fallback by limit). `posting.url` is never fetched. A label match ignores a trailing legal form (`Infosys limited` matches `Infosys`), and the description must look like a company. `established` means a current Wikidata employee count of at least 10,000; `listed` means a stock exchange statement without an end date, a ticker, or "public company".
- **Trail rule.** `lookup_public` logs only `{outcome, stage, requests, cached}` and `extract_posting` adds `recall` as an enum. The matched phrase and the model basis live only in `facts.funding` and `result.detected.fundingBasis`, never in the trail.
- **Page.** The select shows the resolved stage with a label (`from JD text`, `public source: Wikidata`, `model recall, unverified`, `set by you`, `unknown`). It is sent as `posting.fundingStage` only after the visitor touched it, or when a sample carries its own stage, so a model guess can never become a `user` value.
- **Wikipedia dropped.** The task named Wikidata/Wikipedia. The Wikipedia REST summary would be a third request and holds only prose, no structured field, so only Wikidata is used and the privacy line names Wikidata only.
- **No keyless venture source.** Checked on 2026-12-15: Wikidata structured data is CC0 (licensing page read), but the real lookups returned no venture stage for Meesho (no matching item), Zerodha and Flipkart (found, no listed/established signal). OpenCorporates' API reference says "An API key is required" (free only for share-alike open-data use; 50 requests a day by default). Crunchbase and SEC EDGAR pages returned HTTP 403 to the fetch tool, so their terms are not verified here. Venture stage for startups therefore comes only from the JD text, the visitor or unverified model recall.
- **JD trust.** A JD-text claim is as trustworthy as the JD. A hostile posting can say "NYSE" and pass the gate; the label shows `from JD text` and the visitor can override it.
## 23. Addendum: browser bundle boundary
- **Incident.** The browser bundle threw `ReferenceError: Buffer is not defined` at load (`store-io.cjs`: `const MAGIC = Buffer.from(...)`). `app.js` imports the bundle, so `init()` never ran and every button on the live page was dead. A real-browser run found it; the Node tests with a stubbed DOM did not.
- **Rule.** The browser bundle and the Vercel function bundle must not include or evaluate Node-only code (`fs`, `path`, `crypto`, `zlib`, `Buffer`, `process`, `require` at module top level). The vendored fit-checker stays unmodified (hashes in `VENDOR.md`); the boundary is enforced in our bundling step, `scripts/vendor-sync.mjs`.
- **Fix.** `store-io.cjs` is copied and hashed but no longer bundled. `repo.cjs` is the only module that requires it and uses only `readJson` and `writeJson`, which the scoring path never calls, so the bundle resolves `./store-io.cjs` to an in-bundle stub whose functions throw `NOT_AVAILABLE_IN_BUNDLE` (and count in `stubCalls()`). `text.cjs` uses `Buffer.from(bytes).toString()` inside the mojibake repair at call time; each module wrapper now receives a module-scoped UTF-8 decoder named `Buffer`, so no global is needed. The export list and results are unchanged (parity test, CLI dry-run output identical to main).
- **Guards.** `test/browser-bundle.test.mjs` scans `web/public/**` statically and evaluates the bundle in a `node:vm` context with no Node globals; one test re-injects a top-level `Buffer` use and requires both guards to fail. `scripts/browser-smoke.mjs` runs the real page in headless Edge or Chrome (mock mode only).
- **Lesson.** Tests with a stubbed DOM and Node module resolution prove the logic, not that the shipped files load in a browser. Anything the browser imports needs a test that loads it without Node globals, plus a real-browser smoke before and after each deploy.
- **Validation messages.** `messageFor` in `app.js` maps every request field path (`posting.text`, `resume`, `criteria.skipAtYears`, ...) to human text, and the banner scrolls into view because criteria errors come from a section far below it. Stretch at or above skip shows "Stretch must be below Skip".
## Open design-review findings carried into implementation (binding)
The design loop ended after rev 3 with 0 HIGH, 6 MEDIUM, 4 NIT open. The full text with fixes is in the design-review notes kept with the task artifacts (section 'Findings'). The plan and the code MUST implement each stated fix: (1) correct fit-checker API contract (classifyKeyword(rec, resumeText), export textHasKeyword/compileTaxonomy, education shape, omit gpa); (2) port titleGate (senior/intern/non-product titles) into core/gates.mjs as a Skip rule; (3) specify and implement the scan candidate pipeline and deterministic ordering for --max-postings; (4) model-supplied pay may only tighten (Skip when below floor), never loosen; (5) rate limiter must increment the global cap only after the per-IP check passes, with a unit test; (6) trail outputs whitelisted to non-text fields, quotes only in result.evidence and jd.md, with a test; NITs per the review. Add tests for each.

## 24. Addendum: company and title detection, blank-title policy

- **Company patterns** (`src/core/detect.mjs`): label `Company:`; `About the company: X`; `About us` then `X is ...`; `About X`; `X Overview`; `Why X`; `At X, we`; `Join X`; `X (note) is hiring`; first-eight-lines `X builds/provides/is a ...`. Each pattern has a score; the highest wins, and a longer name that extends the winner by whole words and scores within 30 points is preferred (`TELUS` then `TELUS Digital`). A label always wins. Names are cleaned of bracketed notes, funding and listing phrases, `, a ... company` descriptors and legal suffixes. Generic first or last words (the, role, team, overview, description, us ...) reject a candidate.
- **Title order**: explicit label; first-line `Title at Company` or `Title - Company`; a short role-like line among the first four lines; a `looking for` / `hiring` / `as a ..., you will` sentence in the first 60 lines. A role word is required for the last three.
- **Blank title** (decision): the screening run no longer falls back to the first line of the text. With no user title and no detected title, `posting.titleMissing` is set. `decide` skips rule 7 (role family) because the family is unknown, adds the cap `title not detected` (rule 9, so at most Stretch), and `buildResult` adds a warning that role-family checks used no title. Rules 0 to 6 still apply, so a missing title never raises a verdict. A title the user types or edits is sent as `posting.title` and is treated like any other title. The audit trail carries only the boolean `titleMissing` in `classify_role`; company and title text stay out of trail steps.
- **ReDoS bounds**: patterns run on lines cut to 400 characters; every repeat is bounded or separated by a required character. `test/detect-formats.test.mjs` runs adversarial 20,000 character inputs with a 1 s limit per case.
- **UI**: `#title-hint` is shown while a job description of 80 or more characters is present and the Title field is empty. The Detected details section is also shown in that case so the title can be typed.

## 25. Addendum: resume file upload and parse

Decisions (binding):

| Topic | Decision |
|---|---|
| Formats | `.docx`, `.txt`, `.md` parsed in the browser. PDF, RTF and legacy `.doc` unsupported with a message |
| Reader | Own reader in `web/public/resume-file.js`; the vendored `docx.cjs` is not used in the browser |
| Over 20,000 characters | Truncate and say so |
| Storage | File name never stored; only text, and only when Remember is ticked |
| Network | No new network path; `vercel.json` and CSP unchanged |

**Why `docx.cjs` cannot run in the browser.** It requires `fs` and `zlib`, and uses `Buffer`. `scripts/vendor-sync.mjs` leaves it out of the BUNDLED list on purpose, and the vendored copy stays unmodified. The browser reader uses `DataView`, `Uint8Array`, `TextDecoder`, `Blob` and `DecompressionStream('deflate-raw')`. Node 22 has all of them as globals, so Node tests import the same file. The Node CLI keeps using `src/adapters/resume-docx.mjs`, and paragraphs are joined with a newline in both, so CLI and web give the same text.

**Threat model and caps.** A file is checked at 2 MB before it is read. A `.docx` must start with the zip signature `PK\x03\x04`. Inflate is streamed and aborted at 5 MB. At most 1000 entries are listed. Encrypted and ZIP64 entries are rejected. A deflated entry whose real size exceeds its declared size is refused as damaged. There is no XML parser: text is taken from `w:t` runs by pattern and entities are decoded by a fixed table. Control and bidirectional characters are stripped, text is cut at 20,000 characters and everything reaches the page through `textContent` only.

**Privacy.** The file never leaves the browser. Nothing new is sent anywhere. The privacy notice is unchanged. When Remember is ticked, only the extracted text is saved, as before.

**PDF: OPEN DECISION for the owner.**

| Option | Cost |
|---|---|
| Write our own parser | Unreliable: FlateDecode, object and xref streams, font ToUnicode maps and positioned glyphs |
| Vendor pdf.js (Apache-2.0) | Large, breaks the zero-dependency rule, and its worker likely needs a CSP change |
| Parse on the server | Breaks the promise that the file stays in the browser |
| Keep unsupported (current) | Users export to `.docx` or paste the text |

**RTF and `.doc`.** RTF needs control-word, group, `\u` escape and embedded-binary handling that cannot be done safely in a small reader. Legacy `.doc` (`D0CF11E0` header) is a different container. Both are unsupported with their own messages.

**Accessibility.** The input is a native file input with a visible label. The status line is a polite live region (`role="status"`) and is linked with `aria-describedby`.

**Testing.** `test/resume-file.test.mjs` (reader, caps, malformed archives), additions to `test/web-app.test.mjs` (wiring with a stub DOM) and upload steps in `scripts/browser-smoke.mjs` (real browser, mock mode, zero requests during upload).
