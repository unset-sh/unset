// The router's questions, written to TypeSafe's skill (skills/typesafe-ai/SKILL.md): one concrete judgment per
// question, an observable thing a person could point to, a yes/no per specialist instead of one choice among all
// of them (a task can need several), and the decision itself in code (`../eval/atomic.ts`). All wording lives here.

export interface Feature {
  /** Question id. */
  id: string;
  /** What a yes means. */
  yes: string;
  /** A concrete situation for a no, naming the case most likely to be confused with a yes. */
  no: string;
  /** Specialists that do this kind of work. Empty for the judgments that only shape the tier. */
  roles: readonly string[];
}

export const FEATURES: readonly Feature[] = [
  {
    id: "ui",
    yes: "Does the task change what a person sees or does on a web page, such as a Svelte component, a page route or a form?",
    no: "The task only changes server code, data, configuration, packages or documentation.",
    roles: ["svelte-file-editor"],
  },
  {
    id: "api",
    yes: "Does the task add or change an API route, a request or response shape, or the server-side logic behind an operation?",
    no: "The task only changes pages, database tables, configuration or documentation.",
    roles: ["api-engineer"],
  },
  {
    id: "db",
    yes: "Does the task add or change a database table, column, index, query or migration?",
    no: "The task does not touch stored data. Reading a record through an existing API is not a database change.",
    roles: ["data-engineer"],
  },
  {
    id: "access",
    yes: "Does the task decide who may see or do something, such as a permission, a grant, a visibility setting or an ownership check?",
    no: "The task does not change who can see or do anything.",
    roles: ["authorization-engineer"],
  },
  {
    id: "protocol",
    yes: "Does the task touch an AT Protocol lexicon, a record in a personal data server, a handle or a DID?",
    no: "The task does not involve the AT Protocol. An ordinary database row is not a protocol record.",
    roles: ["atproto-engineer"],
  },
  {
    id: "infra",
    yes: "Does the task change how services are built or run, such as Compose, Traefik, container images, CI jobs, logs or health checks?",
    no: "The task only changes application code or documentation.",
    roles: ["platform-engineer"],
  },
  {
    id: "packages",
    yes: "Does the task update, pin or audit third-party packages, or check them for known advisories?",
    no: "The task does not involve third-party packages. Changing our own code is not a package change.",
    roles: ["dependency-auditor"],
  },
  {
    id: "agents",
    yes: "Does the task change the guidance, skills, specialists, MCP setup or tools that AI agents use in this repository?",
    no: "The task does not change anything an AI agent reads or runs. Documentation for people is not agent guidance.",
    roles: ["agent-tooling-engineer"],
  },
  {
    id: "git",
    yes: "Does the task open, update, merge or clean up a pull request, a branch or a commit?",
    no: "The task does not handle pull requests, branches or commits.",
    roles: ["git-engineer", "pr-shepherd"],
  },
  {
    id: "brand",
    yes: "Does the task change a shared design token, a theme colour, a brand asset or a shadcn-svelte component?",
    no: "The task does not change shared design. Using an existing component on one page is not a design-system change.",
    roles: ["design-system-engineer"],
  },
  {
    id: "browser",
    yes: "Does the task ask for a page to be tried in a browser, such as checking a layout at one screen width or using only the keyboard?",
    no: "The task does not ask for anything to be tried in a browser.",
    roles: ["browser-qa"],
  },
  {
    id: "code_security",
    yes: "Does the task ask for code to be reviewed for security problems such as injection, unsafe input handling or trust boundaries?",
    no: "The task does not ask for a security review of code.",
    roles: ["code-security-reviewer"],
  },
  {
    id: "api_security",
    yes: "Does the task ask for the authentication, authorization or exposure of an API to be reviewed?",
    no: "The task does not ask for a security review of an API.",
    roles: ["api-security-reviewer"],
  },
  {
    id: "agent_security",
    yes: "Does the task ask for an AI agent's permissions, an MCP server setup or an LLM integration to be reviewed for risk?",
    no: "The task does not ask for a risk review of an agent, an MCP server or an LLM integration.",
    roles: ["ai-security-assessor"],
  },
  {
    id: "security_lead",
    yes: "Does the task ask for a broad security assessment of a whole feature or flow, with several reviewers' findings combined?",
    no: "The task asks for no security assessment, or for a narrow one of a single file or route.",
    roles: ["security-team-lead"],
  },
  {
    id: "architecture",
    yes: "Does the task ask where responsibilities, data ownership or services should sit, or for a design review of boundaries?",
    no: "The task asks for a change inside one existing boundary, not for a decision about boundaries.",
    roles: ["architecture-reviewer"],
  },
  {
    id: "mobile_security",
    yes: "Does the task ask for native Android or iOS source code to be reviewed for security?",
    no: "The task does not involve native mobile code.",
    roles: ["mobile-security-reviewer"],
  },
  // Judgments that shape the tier and the "no specialist" case. No role belongs to them.
  {
    id: "web_server",
    yes: "Does the task change SvelteKit server code in the web app, such as a load function, a form action, a hook, a cookie or session, a redirect, or the code that calls the API?",
    no: "The task only changes how a component looks or behaves in the browser, or the API server itself.",
    roles: ["web-engineer"],
  },
  {
    id: "tests",
    yes: "Does the task ask mainly for tests to be written, fixed or made reliable, such as unit, integration or end-to-end browser tests?",
    no: "The task changes product behaviour; tests that come with that change are part of it.",
    roles: ["test-engineer", "e2e-engineer"],
  },
  {
    id: "docs",
    yes: "Does the task change documentation for people, such as a README, a guide, a docs page or the docs site?",
    no: "The task does not change documentation for people. Guidance for AI agents is not documentation for people.",
    roles: ["documentation-engineer"],
  },
  {
    id: "page_design",
    yes: "Does the task ask for a page or flow to be designed, or for a UX or accessibility review of a screen, before or without building it?",
    no: "The task builds or fixes the page itself, or only changes shared design tokens.",
    roles: ["web-designer"],
  },
  {
    id: "code_review",
    yes: "Does the task ask for a review of a pull request or a diff against the repository's rules?",
    no: "The task asks for code to be written or changed, or for a security-only assessment.",
    roles: ["code-reviewer"],
  },
  {
    id: "question",
    yes: "Is the task only a question about the repository, its commands or its rules, with nothing to change?",
    no: "The task asks for something to be changed, built, checked or reviewed.",
    roles: [],
  },
  {
    id: "trivial",
    yes: "Is the whole change one mechanical edit, such as renaming one name or fixing one typo?",
    no: "The change involves more than one edit, or a decision about how something should work.",
    roles: [],
  },
  {
    id: "multi_area",
    yes: "Does the task need changes in more than one part of the system, such as pages and server code, or server code and the database?",
    no: "The task changes one part of the system only.",
    roles: [],
  },
  {
    id: "new_capability",
    yes: "Does the task ask for a new capability or a design decision, rather than a change to something that already exists?",
    no: "The task changes, fixes or tidies something that already exists.",
    roles: [],
  },
  {
    id: "sensitive",
    yes: "Does the task involve sign-in, secrets, permissions, uploads or what an AI agent is allowed to do?",
    no: "The task does not involve sign-in, secrets, permissions, uploads or agent permissions.",
    roles: [],
  },
  {
    id: "review",
    yes: "Is the task a request to review, audit or assess something rather than to change it?",
    no: "The task asks for something to be changed or built, not only judged.",
    roles: [],
  },
];
