// Generates the committed, fictional sample inputs under samples/. Re-run only when the samples change on purpose.
// Usage: node scripts/make-samples.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeDocx } from '../test/helpers/make-docx.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const S = join(ROOT, 'samples');
mkdirSync(join(S, 'postings'), { recursive: true });

export const RESUME = [
  'Sam Rivera. Associate product analyst based in Springfield.',
  'Summary: Product-minded analyst with 3 years of experience in marketplace operations, vendor onboarding and data analysis.',
  'Built a vendor onboarding workflow automation in Python and SQL that cut onboarding time by 40 percent.',
  'Defined KPIs and ran A/B testing on seller listing flows, working with stakeholders across engineering and category teams.',
  'Maintained the product roadmap and backlog in Jira, and wrote PRDs and user stories for catalog quality features.',
  'Applied prioritization frameworks to supply chain and logistics requests in an agile team.',
  'Ran user research and collected customer feedback from sellers to shape the next release.',
  'Created dashboards in Power BI and spreadsheets for weekly business reviews.',
  'Education: B.Tech in Mechanical Engineering.',
];
writeFileSync(join(S, 'resume.txt'), RESUME.join('\n') + '\n');
writeDocx(join(S, 'resume.docx'), RESUME);

const ABOUT = (name) => `About the role\n${name} builds tools for an online marketplace and is hiring for a team in the city office.`;
const BODY = (years) => `\n\nResponsibilities\n- Own the product roadmap and backlog for vendor onboarding.\n- Run A/B testing on listing flows and track KPIs.\n- Write PRDs and user stories and work with engineering and stakeholders.\n- Use SQL and Python for data analysis.\n\nRequirements\n- ${years}\n- Strong prioritization and communication skills.\n- Comfortable working in an agile team with Jira.\n`;

const postings = [
  { company: 'Northwind Labs', title: 'Associate Product Manager', url: 'https://example.com/jobs/northwind-apm', location: 'Springfield', id: 'NW-10001', payText: 'INR 20 LPA', fundingStage: 'c', text: ABOUT('Northwind Labs') + BODY('2+ years of experience in analytics or operations.') },
  { company: 'Tailspin Systems', title: 'Product Analyst', url: 'https://example.com/jobs/tailspin-pa', location: 'Springfield', id: 'TS-20002', payText: 'INR 22 LPA', fundingStage: 'listed', text: ABOUT('Tailspin Systems') + BODY('7+ years of experience in analytics.') },
  { company: 'Contoso Retail', title: 'Senior Product Manager', url: 'https://example.com/jobs/contoso-spm', location: 'Springfield', id: 'CO-30003', payText: 'INR 40 LPA', fundingStage: 'established', text: ABOUT('Contoso Retail') + BODY('4+ years of experience in analytics.') },
  { company: 'Fabrikam Commerce', title: 'Category Manager', url: 'https://example.com/jobs/fabrikam-cm', location: 'Springfield', id: 'FA-40004', fundingStage: 'd-plus', text: ABOUT('Fabrikam Commerce') + BODY('2+ years of experience in category or vendor management.') },
  { company: 'Adventure Works', title: 'Associate Product Manager', url: 'https://example.com/jobs/adventure-apm', location: 'Springfield', id: 'AW-50005', payText: 'Rs 6 LPA', fundingStage: 'c', text: ABOUT('Adventure Works') + BODY('1+ years of experience in analytics or operations.') },
  { company: 'Litware', title: 'Software Engineer', url: 'https://example.com/jobs/litware-swe', location: 'Springfield', id: 'LW-60006', payText: 'INR 30 LPA', fundingStage: 'listed', text: ABOUT('Litware') + BODY('3+ years of experience building services.') },
  { company: 'Wide World Importers', title: 'Associate Product Manager', url: 'https://example.com/jobs/wwi-apm', location: 'Springfield', id: 'WW-70007', payText: 'INR 18 LPA', fundingStage: 'seed', text: ABOUT('Wide World Importers') + BODY('2+ years of experience in analytics or operations.') },
  { company: 'Proseware', title: 'Product Operations Analyst', url: 'https://example.com/jobs/proseware-poa', location: 'Springfield', id: 'PW-80008', fundingStage: 'listed', text: ABOUT('Proseware') + BODY('2+ years of experience in operations or analytics.') },
  { company: 'Woodgrove Systems', title: 'Associate Product Manager', url: 'https://example.com/jobs/woodgrove-apm', location: 'Springfield', id: 'WG-90009', payText: 'INR 24 LPA', fundingStage: 'established', text: ABOUT('Woodgrove Systems') + BODY('5+ years of experience in analytics or operations.') },
  { company: 'Bluebird Logistics', title: 'Associate Product Manager', url: 'https://example.com/jobs/bluebird-apm', location: 'Springfield', id: 'BB-5001', payText: 'INR 21 LPA', text: ABOUT('Bluebird Logistics') + '\nBluebird Logistics is a Series C funded company.' + BODY('2+ years of experience in analytics or operations.') },
];
writeFileSync(join(S, 'postings.json'), JSON.stringify(postings, null, 2) + '\n');

const md = (p) => `---\ncompany: ${p.company}\ntitle: ${p.title}\nurl: ${p.url}\nid: ${p.id}\nlocation: ${p.location}\n${p.payText ? `payText: ${p.payText}\n` : ''}${p.fundingStage ? `fundingStage: ${p.fundingStage}\n` : ''}---\n${p.text}`;
const mdPostings = [
  { company: 'Alpine Ski House', title: 'Associate Product Manager', url: 'https://example.com/jobs/alpine-apm', id: 'AL-11011', location: 'Springfield', payText: 'INR 19 LPA', fundingStage: 'c', text: ABOUT('Alpine Ski House') + BODY('1+ years of experience in analytics or operations.') },
  { company: 'Coho Winery', title: 'Marketplace Operations Associate', url: 'https://example.com/jobs/coho-moa', id: 'CW-12012', location: 'Springfield', fundingStage: 'listed', text: ABOUT('Coho Winery') + BODY('2+ years of experience in operations.') },
];
for (const p of mdPostings) writeFileSync(join(S, 'postings', `${p.company.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.md`), md(p));
console.log(`wrote samples: ${postings.length} json postings, ${mdPostings.length} md postings`);

