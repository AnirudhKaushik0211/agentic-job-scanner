# Agentic Job Scanner: project write-up

## The problem and who it is for

Reading job postings against a resume is slow and easy to get wrong. A posting may ask for more years than you have, pay below your floor, sit at a company on your conflict list, or need skills your resume never shows. This tool is for a job seeker who wants a fast, honest first pass: Apply, Stretch or Skip, with the reasons visible and every claim traceable to the resume.

It screens only. It never applies, never messages anyone and never changes any repository.

## What was built

- A command-line tool that reads postings from files (or an optional private job-board scanner) and writes a report, one audit trail per posting and a `jd.md` for each Apply or Stretch.
- A public web page with one serverless function. A visitor pastes a posting and a resume, or uploads a resume file, and gets the verdict, evidence, tailoring suggestions and audit trail.
- One shared core behind both, so the CLI, the function and the browser give the same verdicts.

Live demo: https://agentic-job-scanner.vercel.app

## How it works

The architecture diagram is in the README (section Architecture). In plain language:

1. A planner written as ordinary code picks the next step from the current state: check duplicates, check the conflict list, check level, pay and funding, classify the role, extract facts, score fit, build evidence, decide, verify, tailor.
2. Cheap deterministic checks run first. A hard rule such as a conflict match ends the screening before any model call.
3. A language model (Google Gemini) is used at three bounded points: extracting facts from the posting, grounding evidence in the resume and choosing resume lines to lead with.
4. Code merges the model output with its own facts. The model can only make a verdict more cautious.
5. A verification step checks that every quote exists in the resume and that the reported verdict is no more permissive than the no-model verdict.

Without a key, a deterministic mock provider runs the same path, so the default demo mode needs no network.

## Key decisions and trade-offs

- **Code decides, the model only tightens.** This keeps verdicts explainable and testable. The cost is that the model cannot rescue a posting that the rules reject.
- **Quotes as proof.** Evidence and tailoring lines must be verbatim resume text of at least 15 characters. Code drops anything else. The tool never invents employers, titles, metrics or skills.
- **Zero npm dependencies.** Fewer moving parts and nothing to audit beyond a vendored, hash-checked fit-checker. The cost is writing small utilities by hand.
- **Client-side file parsing.** A resume file is read in the browser by a small built-in `.docx` reader, so the file never leaves the visitor's machine and no new network path exists. Limits: 2 MB file, 5 MB of XML, 1000 entries, 20,000 characters of text (longer text is cut and the page says so).
- **PDF is deferred.** Reliable PDF text extraction needs a large library, which would break the zero-dependency rule and likely need a security-policy change. Parsing on the server would break the privacy promise. PDF, RTF and legacy `.doc` show a clear message asking for `.docx` or pasted text.

## Safety and privacy

- Default mode sends nothing anywhere.
- In the Gemini modes, posting, resume and criteria text go to Google. The page shows a notice that visitors must acknowledge. Google's free-tier terms may let Google retain submitted content.
- In the owner-key mode, the detected company name also goes to Wikidata through two fixed request templates.
- The server never fetches a posting URL. Keys are never written to logs, trails or files. The page renders with `textContent` only and a strict content security policy.
- Remember my resume is off by default. When on, only the resume text is kept in the browser's `localStorage`.

## What went wrong and what changed

- **A dead page from `Buffer`.** A vendored module that reads `Buffer` when it loads was copied into the browser bundle. In a browser, `Buffer` does not exist, so the script failed at load and every button was dead. The tests used a stubbed page and missed it. Now a test scans everything under `web/public` for Node-only APIs, a clean-context evaluation loads the bundle, and a real-browser smoke test drives the page.
- **Missing titles.** Many pasted postings have no title line. The page now shows a hint, the verdict is capped at Stretch with the reason `title not detected`, and typing a title lifts the cap.
- **Company names with funding notes.** A name such as `Bluebird Logistics (Series C funded)` is cleaned to the company name while the funding stage is still read from the full text.

## How it was tested

At the last measured run, `node --test test/` reported 361 tests: 359 passed, none failed and 2 skipped because they need a private scanner. Further checks: a hygiene script (no private paths, emails, key patterns or unsafe page sinks), a vendor hash check, a generated-files freshness check and a real-browser smoke test (headless Edge in mock mode) that includes resume upload steps and confirms no network request happens during upload.

## Limitations and what was not verified live

- The fit engine is conservative and was calibrated on fictional samples. Recalibrate on your own resume.
- Years, level, pay and title are regex checks. Pay parsing has known quirks, listed in the README.
- Funding recall from a model is marked unverified and never lifts a verdict above Stretch. Venture stage for startups is not available from keyless public sources.
- Not verified against live services: the Gemini model id and request fields, Gemini free-tier quotas and data-use terms, browser CORS for the key header in mode (a), Vercel limits and headers and the rate-limit store's limits. Tests use a stubbed `fetch` and mock mode only.
- Resume upload was verified with generated and sample `.docx` files in Edge. Not verified: Word-authored files from many producers, Chrome, Safari and Firefox (including `DecompressionStream` support) and screen readers beyond a markup review.
- The deployed site did not have the upload control when last checked. It ships with the next deploy.
- The shared daily cap can be exhausted by a determined visitor, which degrades mode (b) to mock for the day.

## Considered and decided against: a model-chosen next step

Owner decision, 2026-12-14: keep the deterministic design after a desk study of letting a model choose the next step. The full study is in [docs/FEASIBILITY-MODEL-CHOSEN-STEP.md](FEASIBILITY-MODEL-CHOSEN-STEP.md). It was not run against a built controller, so nothing below is a benchmark result.

- **No known past failure would have improved.** The blank-title and funding-note cases were fixed in code. Unknown-startup funding cannot be resolved by any allowed tool: Wikidata only separates listed or large companies, so a model-chosen step has nothing to call.
- **More cost (estimate).** Model calls per screening would rise from 3 (measured) to roughly 4 to 6, and latency from about 10.4 s (measured on one run: 2126, 1773 and 6539 ms for the three model steps) to roughly 12 to 16 s. The Gemini free-tier quota is not verified, so the effect on the daily cap is unknown.
- **More risk.** If a chooser read posting text, a pasted posting could try to steer it. If it read only state flags, its decision would be a three-line `if` that code already makes.
- **Go/no-go thresholds, if it is ever revisited:** never more permissive than the baseline, 100% agreement on hard Skips and sample verdicts, 3 of 3 injection cases handled, at least 15 points better title and company accuracy, at most 2 extra calls on average and a 95th-percentile latency of at most 20 s. These were set in the study and never tested.

**Interview talking point: is it really an agent?** Honest answer: it is a bounded agentic workflow, not an autonomous agent. A code planner selects tools from a registry according to state. A model is used at three fixed points and never picks a tool. Code owns the verdict, and the model can only make it more cautious. I kept it deterministic after a desk study that found no known case a model-chosen step would fix. I did not build or measure the alternative.

## Open decisions

- PDF support: vendor pdf.js (Apache-2.0, large, breaks the zero-dependency rule and likely needs a policy change) or keep it unsupported.
- RTF and legacy `.doc`: keep unsupported or add later.
- Text over 20,000 characters: truncate (current) or reject.
- Default mode and default minimum funding stage.
- Redeploy the live site so it includes resume upload.

## Next steps

- Redeploy and re-run the smoke test against the live site.
- Test more Word-authored `.docx` files and more browsers.
- Decide on PDF.
- Read the real Gemini free-tier limits and set the daily cap from them.
