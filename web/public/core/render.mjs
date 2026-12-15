// Markdown renderers for jd.md and the run report. Pure string builders.
const cell = (s) => String(s ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ').trim();

// Suggestions only: every line below is copied from the base resume, nothing is rewritten or invented.
function tailoringSection(t) {
  if (!t) return [];
  return [
    '## Tailored resume suggestions',
    '',
    'Every line is copied from your base resume. Review before using; nothing here is added or rewritten.',
    ...(t.summary ? ['', `- Suggested summary: ${t.summary}`] : []),
    '',
    '### Lines to lead with',
    ...(t.lines.length ? t.lines.map((l) => `- ${l.text}${l.keywords.length ? ` (${l.keywords.join(', ')})` : ''}`) : ['- none matched']),
    '',
    '### Not in your resume',
    ...(t.gaps.length ? t.gaps.map((g) => `- ${g}`) : ['- none flagged']),
    '',
  ];
}
export function renderJdMd(r) {
  const f = r.facts || {};
  const lines = [
    `# ${r.posting.company}: ${r.posting.title}`,
    '',
    `- Apply URL: ${r.posting.url || 'n/a'}`,
    `- Location: ${r.posting.location || 'n/a'}`,
    `- Verdict: ${r.verdict}${r.degraded ? ' (degraded run: model unavailable or budget reached)' : ''}`,
    `- Fit: ${r.fitPct}% (deterministic keyword engine against your resume)`,
    `- Years required: ${f.years ? `${f.years}+ (source: ${f.yearsSource})` : 'none stated'}`,
    `- Pay: ${f.pay && f.pay.stated ? `about INR ${(f.pay.annualInr / 1e5).toFixed(1)} LPA (source: ${f.pay.source})` : 'not stated'}`,
    `- Funding basis: ${f.funding ? `${f.funding.rank || 'unknown'} (source: ${f.funding.source}${f.funding.verified ? '' : ', unverified'})` : 'unknown'}`,
    '',
    '## Why this verdict',
    ...r.reasons.map((x) => `- ${x}`),
    '',
    '## Evidence from your resume',
    ...(r.evidence.length ? r.evidence.map((e) => `- ${e.claim}: "${e.resume_quote}"${e.jd_quote ? ` (posting: "${e.jd_quote}")` : ''}`) : ['- none found']),
    '',
    '## Gaps',
    ...(r.gaps.length ? r.gaps.map((g) => `- ${g}`) : ['- none flagged']),
    '',
    ...(r.warnings.length ? ['## Warnings', ...r.warnings.map((w) => `- ${w}`), ''] : []),
    ...tailoringSection(r.tailoring),
    '## Full posting text',
    '',
    r.posting.text,
    '',
  ];
  return lines.join('\n');
}

// run: {date, mode, model, source, criteriaWarnings[], warnings[], results[], total, examined, notExamined, manualCompanies[], banners[]}
export function renderReport(run) {
  const counts = { Apply: 0, Stretch: 0, Skip: 0 };
  for (const r of run.results) counts[r.verdict] = (counts[r.verdict] || 0) + 1;
  const unclassified = run.results.filter((r) => r.rule === '7' && r.reasons[0] === 'title not classified');
  const L = [];
  L.push(`# Agent screening report ${run.date}`, '');
  L.push('Scope: screening only. Nothing was applied to, sent or pushed. A human acts on this output.', '');
  L.push(`- Mode: ${run.mode}${run.model ? ` (model: ${run.model})` : ''}`);
  L.push(`- Source: ${run.source}`);
  for (const b of run.banners || []) L.push(`- **${b}**`);
  for (const w of run.criteriaWarnings || []) L.push(`- **Warning: ${w}**`);
  for (const w of run.warnings || []) L.push(`- Note: ${w}`);
  L.push('', '## Counts', '| Measure | Count |', '|---|---|');
  L.push(`| Postings examined | ${run.examined} |`, `| Apply | ${counts.Apply} |`, `| Stretch | ${counts.Stretch} |`, `| Skip | ${counts.Skip} |`);
  if (run.notExamined > 0) L.push(`| Not examined (cut by --max-postings) | ${run.notExamined} |`);
  L.push('', '## Results', '| Company | Title | Verdict | Fit | Why | Trail |', '|---|---|---|---|---|---|');
  for (const r of run.results) {
    L.push(`| ${cell(r.posting.company)} | ${cell(r.posting.title)} | ${r.verdict}${r.degraded ? ' (degraded)' : ''} | ${r.fitPct === null ? 'n/a' : `${r.fitPct}%`} | ${cell(r.reasons.join('; ')).slice(0, 220)} | \`${r.trailFile || ''}\` |`);
  }
  if (!run.results.length) L.push('| none | | | | | |');
  L.push('', '## Skipped as unclassified', unclassified.length ? unclassified.map((r) => `- ${cell(r.posting.company)}: ${cell(r.posting.title)}`).join('\n') : 'none', '');
  L.push('## Check manually (no supported job-board API)', (run.manualCompanies || []).length ? run.manualCompanies.join(', ') : 'none', '');
  return L.join('\n');
}
