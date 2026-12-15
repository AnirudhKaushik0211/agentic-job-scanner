# Feasibility: a model-chosen next step

Summary of a read-only study of whether to let a model choose the next step in the screening workflow. Owner decision, 2026-12-14: keep the deterministic design (option D). The study read the code on `main` at commit d7d3587 and changed no files. Figures are labelled **measured** (from a real audit trail), **estimate** or **not verified**.

## Where things stand

The workflow is agentic, not autonomous. `src/core/planner.mjs` `next(state, env)` is plain code that picks the next tool from state. A model is called at three fixed points (`extract_posting`, `build_evidence`, `tailor_resume`) and never picks a tool. `docs/DESIGN.md` D2 records LLM-driven planning as future work.

Model output is already limited by code. Model-supplied values can only tighten a verdict, funding recall ranks last and is marked unverified, and `verify` rejects any reported verdict more permissive than the no-model result.

## Options

| | A. Bounded controller | B. Action format | C. Propose, code disposes | D. Keep deterministic |
|---|---|---|---|---|
| What the model chooses | Next allowlisted check, up to 2 times | How the choice is expressed (JSON enum or native function calling) | A list of suggested checks that code validates | Nothing |
| Extra model calls | 1 to 3 | 0 | 0 to 1 | 0 |
| Verdict risk | None by construction | None | None | None |
| Improves a known case | No | n/a | No | n/a |

- **A** adds one tool, one prompt task, one validator, one trail whitelist entry and a planner hook. Actions are an enum (`lookup_public`, `reextract_focus`, `proceed`). The model never supplies a tool name or argument.
- **B**: JSON enum output through the existing validated path is preferred. Native function calling would need a second response parser and gains nothing for stateless one-step choices.
- **C** is A with less benefit. It is only useful to log what a model would have chosen.

## Code evidence

- No failure in the repo history would have improved. The blank-title and funding-note cases were fixed in code.
- Unknown-startup funding cannot be resolved by any allowed tool. Wikidata lookup returns only `listed` or `established`, never a venture stage. A controller would have nothing to call.
- A controller that sees only state flags cannot be steered by posting text, but its decision then reduces to a three-line `if` that code already makes. A controller that reads posting text can decide something code cannot, but then pasted text can try to steer it.

## Calls and latency

Measured on one live run (the audit trail of a recorded test): `extract_posting` 2126 ms, `build_evidence` 1773 ms, `tailor_resume` 6539 ms, other steps 0 to 11 ms. Total about 10.4 s. One run is not a distribution.

| Design | Calls, typical | Calls, worst | Latency, typical |
|---|---|---|---|
| Today (live) | 3 (measured) | 5 (from the code caps) | about 10.4 s (measured) |
| A, control cap 2 | 4 to 5 (estimate) | 7 (estimate) | about 12 to 14 s (estimate) |
| A, control cap 3 | 5 to 6 (estimate) | 8 (estimate) | about 14 to 16 s (estimate) |

The 1.5 to 2 s per controller call is an estimate extrapolated from the two short calls above.

## Free-tier quota

Not verified. Gemini limits are per project and are shown only in Google AI Studio for a signed-in user. This document states no quota number. A would raise worst-case calls per screening from 5 to 7 or 8, so the daily cap would need to be re-derived from the real limit before enabling A on the shared demo. Mode (a) uses the visitor's own key and spends no demo quota. Not verified: whether thinking tokens consume the output-token budget on very short replies, and whether retried 429 responses count toward the per-minute limit.

## Injection risk and mitigations

If A were built: enum allowlist with any other value mapped to `proceed`; no model-supplied arguments; Wikidata results never shown to the model; each action at most once per screening; hard Skips run before the loop and cannot be overridden; the trail records only the action enum, never model free text; invalid output, quota errors or deadline pressure fall back to `proceed`. The SSRF stance is unchanged because the controller adds no URL input.

## Go/no-go thresholds (if A were ever revisited)

- No verdict more permissive than the deterministic baseline.
- 100% agreement on hard Skips and on the 10 sample verdicts.
- 3 of 3 injection cases handled.
- At least 15 points better title and company accuracy on a hand-labelled hard set (about 12 cases).
- At most 5% invalid or disallowed actions.
- At most 2 extra calls on average and a 95th-percentile latency of at most 20 s.

If the improvement metrics do not clear, the answer is no-go.

## Recommendation: D

Keep the deterministic design and describe it honestly: a bounded agentic workflow where a code planner picks tools, a model is used at three bounded points, and code owns the verdict. The comparison above is a desk study. The thresholds were never run against a built controller, so no improvement or regression was measured.

## Not verified

- Free-tier RPM, TPM and RPD for the model in use.
- Whether `generateContent` accepts the response-schema and thinking fields shown in the current Google docs.
- Controller latency and thinking-token use (needs a live trail with usage data).
- Whether retried 429 responses count toward the rate limit.
- The live `GLOBAL_DAILY_CAP` on the deployment (code default is 150).
