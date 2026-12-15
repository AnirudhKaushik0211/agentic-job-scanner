// Short, fictional snippets that copy the layout of real pasted job descriptions. No real company, person or posting text.
export const BODY = [
  'Responsibilities',
  '- Own the product roadmap and backlog for vendor onboarding.',
  '- Run A/B testing on listing flows and track KPIs.',
  '- Write PRDs and user stories and work with engineering and stakeholders.',
  '- Use SQL and Python for data analysis.',
  '',
  'Requirements',
  '- 2+ years of experience in analytics or operations.',
  '- Strong prioritization and communication skills.',
].join('\n');
export const FORMATS = {
  // (a) the header from the owner's manual test
  bluebird: {
    text: 'Associate Product Manager\nCompany: Bluebird Logistics (Series C funded)\nLocation: Bengaluru\nPay: INR 21 LPA\n\nAbout the role\nBluebird Logistics builds tools for an online marketplace and is hiring for a team in the city office.\n\n' + BODY,
    company: 'Bluebird Logistics', title: 'Associate Product Manager', location: 'Bengaluru', payText: 'INR 21 LPA', fundingStage: 'c',
  },
  // (b) Position: label, company only in an "At X, we" sentence
  positionLabel: {
    text: 'Position: Product Manager 2- Operations excellence\nAbout the role: At Ridge.fit, we believe fitness should be easy for everyone.\n\n' + BODY,
    company: 'Ridge.fit', title: 'Product Manager 2- Operations excellence',
  },
  // (c) LinkedIn "About the job", Role: label, company from a sentence
  roleLabel: {
    text: 'About the job\nRole: Associate Product Manager\nLocation: Bangalore\nAbout The Function\nGo-Zephyr Cabs is a leading player in intercity travel.\n\n' + BODY,
    company: 'Go-Zephyr Cabs', title: 'Associate Product Manager', location: 'Bangalore',
  },
  // (d) About Orbit: paragraph; the title only appears inside a sentence
  aboutColon: {
    text: 'About the job\nAbout Orbit:\nOrbit is an agentic restaurant intelligence software company.\nAbout the Role:\nAs a Product Operations strategist in the Strategy & Operations charter, you will shape how the team works.\n\n' + BODY,
    company: 'Orbit', title: 'Product Operations strategist',
  },
  // (e) title only in "We are looking for a ..."
  lookingFor: {
    text: 'About the job\nAbout the Role\nWe are looking for a Voice Agentic AI Product Specialist to shape our voice products.\n\n' + BODY,
    company: '', title: 'Voice Agentic AI Product Specialist',
  },
  // (f) title on its own line after "About the job"
  titleLine: {
    text: 'About the job\nAssociate Product Manager\nLocation: Bengaluru\nAbout the Role\nWe are looking for a smart, curious, and hands-on Associate Product Manager to join us.\n\n' + BODY,
    company: '', title: 'Associate Product Manager', location: 'Bengaluru',
  },
  // (g) "Why X" header, "At X, we" sentence, no explicit title
  whyHeader: {
    text: "Why NOVAX\nAt NOVAX, we're driven to help people work with confidence.\n\nYour End Game\nGrow with a team that values your ideas.\n\n" + BODY,
    company: 'NOVAX', title: '',
  },
  // (h) "Overview" first line, no title and no company
  overview: {
    text: 'Overview\nConnecting clients to markets through a global network of partners.\n\n' + BODY,
    company: '', title: '',
  },
  // "Name (a Parent company) is ..." sentence
  parent: {
    text: 'Kirana Club (a Meesho company) is building tools for small shops.\n\n' + BODY,
    company: 'Kirana Club', title: '',
  },
};
