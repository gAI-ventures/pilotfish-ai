// The shapes the REST API takes and gives (https://pilotfish.gai.ventures/docs/api). Field names are the API's own.

/** What a task may do without asking: only with the person's explicit say-so. */
export interface PreApproved {
  kinds: Array<"pay" | "delete" | "send" | "transfer" | "cancel">;
  maxAmount?: number;
  currency?: string;
  hosts?: string[];
}

/** A file for the task to upload or read: its bytes in base64 (up to 10 files, 25 MB in all). */
export interface UploadFile {
  name: string;
  type?: string;
  data: string;
}

/** POST /jobs: a task and its settings. Only `task` is needed. */
export interface TaskRequest {
  /** What to do, with every value that matters (dates, quantities, filters, what to report back). */
  task: string;
  /** Open this page first. */
  startUrl?: string;
  /** `auto` (the default: Claude Opus plans, Haiku does the task, Sonnet checks it), or one model for every step: `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`, `gpt-6-luna`, `gpt-6.1-terra`, `gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.1-sol`, `gpt-5-mini` or `gpt-5-nano`. */
  model?: string;
  /** Browser actions across the whole run (1-200). */
  maxSteps?: number;
  /** How long the run may take, ms (10 s to 1 h). */
  timeoutMs?: number;
  /** The country to browse from, two letters (`us`, `in`). Omitted: your settings, else the site's market. */
  region?: string;
  /** Further sites whose saved logins and profiles the task may use. */
  sites?: string[];
  /** Which of your accounts on those sites. */
  login?: string;
  /** Which account on each site: `{"shop.example": "work"}` (`""` the main one). */
  accounts?: Record<string, string>;
  /** In a shared project: run as this identity (`idn_…`). */
  identity?: string;
  /** The kind of computer the browser presents as: Windows, Mac or an honest Linux desktop. Omitted: your settings', else Linux. */
  deviceOs?: "windows" | "macos" | "linux";
  /** The identity's saved logins to use, by id (`cred_…`). */
  credentials?: string[];
  /** Final steps that run without asking (pay, send…): only with the person's say-so. */
  preApproved?: PreApproved;
  /** Hosts the run may visit (all when omitted). */
  allowedHosts?: string[];
  /** Stealth browsing; on by default, false turns it off. */
  stealth?: boolean;
  /** Clearing CAPTCHAs and bot checks by itself; on by default. */
  solve?: boolean;
  /**
   * How much the run asks the person: `auto` (the default) only what it can't do without them, `manual` also every
   * choice the task leaves open, `accept_all` decides every open choice itself from the task, the session and the site.
   * Sign-ins, codes and final steps (pay, send, delete) are the person's in every mode unless the task's words approve them.
   */
  askMode?: "auto" | "manual" | "accept_all";
  /**
   * How hard the task thinks and checks: `low` (cheapest and quickest: one cheap check at the end), `medium`, `high`
   * (the default: a cheap check first and a stronger one when in doubt, the plan revised when an answer is rejected or the
   * run stalls, a stronger model for a few steps on a stall) or `extra` (a stronger model does the task, every milestone is
   * checked, a second judge settles disagreements). With a picked `model`, that model does every step. Kept by follow-ups.
   */
  reasoning?: Reasoning;
  /** Your own egress proxy (`http://user:pass@host:port`, https, socks4/5). */
  proxy?: string;
  /** Where `job.needs_input` and `job.finished` go, signed (verifyWebhook). */
  webhookUrl?: string;
  /** A JSON Schema (root `type: "object"`) for the answer: the result's `data` then validates against it. */
  outputSchema?: Record<string, unknown>;
  /** A trial run before scheduling: it walks the task up to its final step, never takes it, and reports. */
  trial?: boolean;
  /** Attachments. */
  files?: UploadFile[];
  /** Any other field the API takes. */
  [key: string]: unknown;
}

export type TaskStatus = "queued" | "running" | "needs_input" | "done" | "failed" | "cancelled";
/**
 * How a task was started: the web app, the REST API, this SDK (`sdk_ts`) or the Python one (`sdk_python`), the managed
 * MCP, a schedule, a batch, a connector's tool call (`connector`), an errand (`errand`), pilotfish's own check of a
 * connector (`maintainer`) or a Builder session's rehearsal (`builder`); `unknown` for a task from before pilotfish
 * recorded it (11 Nov 2026). A list leaves out `maintainer` and `builder` unless it asks for that source.
 */
export type TaskSource = "app" | "api" | "sdk_ts" | "sdk_python" | "mcp" | "schedule" | "batch" | "connector" | "errand" | "maintainer" | "builder" | "unknown";

/**
 * The ways a sign-in page can offer, as `Question.signIn.ways` lists them (the API's own list, kept equal to it by the
 * API's tests). `password`: an email, phone or username and a password. `phone_code`: a phone number and a code sent by
 * text. `email_code`: an email address and a code or link sent there. `identifier_first`: the email, phone or username
 * first, the rest on the site's next page. `passkey`: a passkey, in the browser.
 */
export const SIGN_IN_WAYS = ["password", "phone_code", "email_code", "identifier_first", "passkey"] as const;
export type SignInWay = (typeof SIGN_IN_WAYS)[number];

/**
 * A sign-in question's ways (`Question.signIn`, category `login`), read from the live page when it was asked. Show the
 * person these and no others; the details themselves are typed on `answerUrl`, never sent through the API by you.
 */
export interface SignInAsk {
  /** In the page's order, the way its own form shows first leading. Empty with no `providers`: it could not be read. */
  ways: SignInWay[];
  /** Providers it offers by name ("Google", "Apple"), done in the browser. */
  providers: string[];
  /** The way the form opens on: the person's when the page offers it, else the page's first. One of `ways`. */
  opensOn?: SignInWay;
  /** The way the person asked for that the page does not offer (never one of `ways`). */
  asked?: SignInWay;
  /** The page's own words for its sign-in. */
  pageWords?: string;
  /** When nothing could be read: the page's own sign-in buttons ("Sign in with SSO"), each an answer in words. */
  choices?: string[];
  /**
   * The person's saved accounts with providers the page offers ("Google", "n•••@example.com"): offer them first; one
   * picked is sent as `{type: "saved_account", provider}` and signs in through the site's "Continue with" button.
   */
  accounts?: Array<{ provider: string; account: string }>;
  /** The email, phone or username the person already gave in this sign-in, masked: only the password is asked now. */
  identifier?: string;
  /** The person said they sign in themselves: open on the browser (the answer page's live view). */
  byPerson?: true;
}

/** One answer a question offers: its words, and the answer to send when the person picks it, as it is. */
export interface ReplyOption {
  label: string;
  answer: Answer;
  /** A line to show under it ("Saved on the site"). */
  detail?: string;
  /** The one to suggest (a payment's usual way). */
  suggested?: true;
}

/**
 * How a question is answered (`Question.reply`), the same as the app's card and the answer page offer it: show
 * `options` as buttons or a numbered list and send the picked one's `answer`, with a box for the person's own words
 * when `own` is set. `where`: `chat`, you may ask the person in your UI or chat; `page`, only they type it (a code, a
 * password, a card), on `answerUrl`, never in a chat; `browser`, they do it in the live browser `answerUrl` shows, then
 * `done`. `{type: "cancel"}` always stops waiting on the question.
 */
export interface QuestionReply {
  where: "chat" | "page" | "browser";
  options: ReplyOption[];
  /**
   * The person's own words are taken too, in a box named `label`. `as`: `text` sends `{type: "text", text}`; `fields`
   * sends one `{type: "text"}` with every field's answer (`fieldsAnswer(question.fields, values)`); `upi` sends
   * `{type: "pay", choice: "new_upi", upi}`.
   */
  own?: { label: string; as: "text" | "fields" | "upi" };
}

/** A text question asking several things at once: every field's answer in one text, as the app sends it. */
export function fieldsAnswer(fields: ReadonlyArray<{ label: string }>, values: readonly string[]): string {
  return fields.map((f, i) => `${i + 1}. ${f.label.trim()}\n   Answer: ${values[i]?.trim() || "(leave this blank)"}`).join("\n");
}

/** A question a task is waiting on (status `needs_input`). Codes and passwords are answered on `answerUrl`, never here. */
export interface Question {
  id: string;
  kind?: string;
  /** For a hand-off: what the page shows (`login`, `captcha`, `otp`…). */
  category?: string;
  /** The question in words. */
  message?: string;
  text?: string;
  question?: string;
  options?: string[];
  /** How it is answered: the answers to offer, each with what to send, and where. See `QuestionReply`. */
  reply?: QuestionReply;
  /** Several things asked at once, in order, each with its likely answers. Answer them with `fieldsAnswer`. */
  fields?: Array<{ label: string; options?: string[] }>;
  /** A sign-in (category `login`): the ways its page offers. Read it with `signInOf`, which checks it. */
  signIn?: SignInAsk;
  askedAt?: number;
  expiresAt?: number;
  [key: string]: unknown;
}

/**
 * A sign-in question's ways, checked, or null when the question is not a sign-in or carries none: known ways only (a way
 * from a newer API is left out), each once; `opensOn` only when it is one of them; `asked` only when it is not. `unclear`:
 * nothing could be read, so the question asks how the person signs in (answer it with `{type: "text"}` in their words,
 * never a password or code; or they sign in in the browser).
 */
export function signInOf(q: Question | null | undefined): (SignInAsk & { unclear: boolean }) | null {
  const s = q?.signIn as unknown;
  if (q?.category !== "login" || !s || typeof s !== "object") return null;
  const o = s as Record<string, unknown>;
  if (!Array.isArray(o["ways"]) || !Array.isArray(o["providers"])) return null;
  const known = (w: unknown): w is SignInWay => (SIGN_IN_WAYS as readonly unknown[]).includes(w);
  const ways = [...new Set(o["ways"].filter(known))];
  const providers = [...new Set(o["providers"].filter((p): p is string => typeof p === "string" && p.trim() !== ""))];
  const opensOn = known(o["opensOn"]) && ways.includes(o["opensOn"]) && o["opensOn"] !== "passkey" ? o["opensOn"] : undefined;
  const asked = known(o["asked"]) && !ways.includes(o["asked"]) ? o["asked"] : undefined;
  const pageWords = typeof o["pageWords"] === "string" ? o["pageWords"] : undefined;
  const choices = Array.isArray(o["choices"]) ? [...new Set(o["choices"].filter((c): c is string => typeof c === "string" && c.trim() !== ""))] : [];
  const accounts = Array.isArray(o["accounts"])
    ? o["accounts"].filter((a): a is { provider: string; account: string } => !!a && typeof a === "object" && typeof (a as Record<string, unknown>)["provider"] === "string" && typeof (a as Record<string, unknown>)["account"] === "string" && providers.includes((a as Record<string, string>)["provider"]!)).map((a) => ({ provider: a.provider, account: a.account }))
    : [];
  const identifier = typeof o["identifier"] === "string" && o["identifier"].trim() && ways.includes("password") ? o["identifier"] : undefined;
  return {
    ways,
    providers,
    ...(opensOn ? { opensOn } : {}),
    ...(asked ? { asked } : {}),
    ...(pageWords ? { pageWords } : {}),
    ...(choices.length ? { choices } : {}),
    ...(accounts.length ? { accounts } : {}),
    ...(identifier ? { identifier } : {}),
    ...(o["byPerson"] === true ? { byPerson: true as const } : {}),
    unclear: !ways.length && !providers.length,
  };
}

/** What a finished task found. */
export interface TaskResult {
  success?: boolean;
  /** The answer, in words. */
  result?: string;
  /** `done`, `partial` or `failed`. */
  outcome?: string;
  stopReason?: string;
  steps?: number;
  /** The answer as JSON, when the task had an `outputSchema` and it validated. */
  data?: Record<string, unknown>;
  /** Why there is no `data`: `{code: "schema_mismatch" | "no_answer", errors?}`. */
  dataError?: { code: string; errors?: string[] };
  /** A failed task's error: its code, a colon, what happened. */
  error?: string;
  report?: Record<string, unknown>;
  /** Choices the task left open that the run made itself and says in its answer (nobody was asked). */
  picks?: string[];
  /** Where the numbers the answer states were read: each page and the numbers found there. */
  sources?: Array<{ url: string; values: string[] }>;
  blocked?: { category?: string; [key: string]: unknown };
  paused?: boolean;
  next?: string;
  costUsd?: number;
  [key: string]: unknown;
}

export interface Cost {
  modelUsd: number;
  proxyUsd: number;
  browserUsd: number;
  captchaUsd: number;
  totalUsd: number;
}

/** A task (a job) as the API shows it. */
export interface Task {
  id: string;
  /** The session it belongs to (its first task's id): follow-ups share it. */
  threadId: string;
  status: TaskStatus;
  task: string;
  question: Question | null;
  result: TaskResult | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
  project?: string;
  identity?: string;
  /** How it was started (`sdk_ts` for this SDK's); absent from an older server. */
  source?: TaskSource;
  /** A paused task (out of its per-task spend, a question unanswered): `next` says how to carry on. */
  paused?: boolean;
  /** What to do next: `continue` (follow up), `answer`, `sign_in`, `retry_region`. */
  next?: "continue" | "answer" | "sign_in" | "retry_region";
  /** On creation: the task in the API, its page in the app, and where a person answers its questions. */
  url?: string;
  appUrl?: string;
  answerUrl?: string;
  /** GET /jobs/:id: the settings it ran with, its cost so far, the live view while it runs. */
  settings?: Record<string, unknown>;
  cost?: Cost;
  control?: string | null;
  live?: { sessionId: string; viewToken: string; controlToken?: string; shareUrl: string } | null;
  /** GET /jobs/:id: waiting in line for an account's session on a site another run is using (first come, first served). */
  waiting?: SessionWait;
  [key: string]: unknown;
}

/** A task waiting for another run on the same account's session: it starts by itself when the runs before it end. */
export interface SessionWait {
  reason: "session_busy";
  site: string;
  /** When it joined the line (ms since the epoch). */
  since: number;
  /** Runs before it in the line. */
  ahead: number;
  message: string;
}

/** One of a task's events (steps, questions, files…). */
export interface TaskEvent {
  seq?: number;
  at: number;
  type: string;
  data: Record<string, unknown>;
  [key: string]: unknown;
}

/** An answer to a task's question. */
export type Answer =
  | { type: "yes" }
  | { type: "no" }
  | { type: "done" }
  | { type: "skip" }
  | { type: "cancel"; reason?: string }
  | { type: "text"; text: string }
  | { type: "resend" }
  | { type: "signup" }
  /** A code or a sign-in link. Sent here it reaches only the run's secret store (never the model, events or webhooks). */
  | { type: "code"; code: string }
  /**
   * A login for a sign-in question that takes one (`question.acceptsCredentials`); kept like a code. No `username`:
   * only the password, for the identifier the person already gave in this sign-in (`signIn.identifier`).
   */
  | { type: "credentials"; username?: string; password: string; provider?: string }
  /** One of the person's saved provider accounts the question offers (`signIn.accounts`). Nothing secret: fine in a chat. */
  | { type: "saved_account"; provider: string }
  /** Sign in with no password: the phone number (sms) or email a one-time code goes to. */
  | { type: "code_login"; identifier: string; channel: "sms" | "email" }
  /** An email or phone alone, for a page that asks for it first (`identifier_first`): what the site asks next is asked then. */
  | { type: "identifier"; identifier: string }
  /** A payment question's way to pay: an option's id, "new_upi" (with `upi`), "approve" or "not_now". Card numbers go on `answerUrl` only. */
  | { type: "pay"; choice: string; upi?: string; save?: boolean };

/** A file of a task's session (attached, or downloaded by the run). */
export interface SessionFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  origin: string;
  url: string;
  createdAt?: number;
  [key: string]: unknown;
}

/** How hard a task thinks and checks (`reasoning`). */
export type Reasoning = "low" | "medium" | "high" | "extra";

/** A follow-up: the next instruction in the same session (same browser while it is kept, same sign-ins). */
export interface FollowUpRequest {
  text: string;
  model?: string;
  region?: string;
  /** This turn's answer schema; `null` drops the session's. */
  outputSchema?: Record<string, unknown> | null;
  files?: UploadFile[];
  /** A login to sign in with (`{site, username, password}` or a code login), sealed on the server and typed as placeholders. */
  login?: Record<string, unknown>;
  /** This turn's ask mode; omitted keeps the session's. */
  askMode?: "auto" | "manual" | "accept_all";
  /** This turn's reasoning; omitted keeps the session's. */
  reasoning?: Reasoning;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

// ------------------------------------------------------------------------------------------------- batches

export type BatchStatus = "running" | "done" | "cancelled" | "stopped";

/** POST /batches: up to 100 tasks, run one after another. */
export interface BatchRequest {
  /** The tasks, in order: each its words, or a whole task request. */
  tasks: Array<string | TaskRequest>;
  /** Settings every task gets unless it sets its own. */
  defaults?: Omit<Partial<TaskRequest>, "task">;
  name?: string;
  /** Where `batch.finished` goes, signed (verifyWebhook). */
  webhookUrl?: string;
}

export interface BatchItem {
  index: number;
  task: string;
  /** `pending` (not started), the task's status once started, `failed` (refused at its start), or `skipped` (never run). */
  status: "pending" | TaskStatus | "skipped";
  jobId: string | null;
  error?: string;
  costUsd: number;
  result: TaskResult | null;
  startedAt: number | null;
  endedAt: number | null;
  appUrl?: string;
  /** Where a person answers the task's questions: in the batch's own view for its maker, never in a webhook. */
  answerUrl?: string;
}

export interface Batch {
  id: string;
  name: string | null;
  status: BatchStatus;
  /** Why a batch stopped early: its code, a colon, what happened (`no_credits: …`). */
  reason?: string;
  counts: { total: number; pending: number; running: number; done: number; failed: number; cancelled: number; skipped: number };
  costUsd: number;
  project: string;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
  url: string;
  /** Each task (GET /batches/:id; not in lists). */
  items?: BatchItem[];
}

// ------------------------------------------------------------------------------------------------- identities

/** One of your product's end users, in a shared project: their own logins, sessions, IP address and device. */
export interface Identity {
  id: string;
  label: string;
  externalUserId: string | null;
  project: string;
  country: string | null;
  deviceOs: "windows" | "macos" | "linux" | null;
  email: string | null;
  saveLogins: boolean;
  createdAt: number;
  lastUsedAt: number | null;
  /** GET /identities/:id: saved logins (masked) and signed-in sites. */
  logins?: Array<{ credential: string; site: string; account: string; username: string; hasPassword: boolean; hasTotp: boolean; default: boolean }>;
  signedIn?: Array<{ site: string; account: string }>;
  /** POST with an `externalUserId` you had already: the identity you had. */
  existed?: boolean;
  [key: string]: unknown;
}

export interface IdentityCreate {
  label?: string;
  externalUserId?: string;
  country?: string | null;
  deviceOs?: "windows" | "macos" | "linux" | null;
  email?: string | null;
  saveLogins?: boolean;
}

export interface CredentialCreate {
  site: string;
  username: string;
  password?: string;
  totp?: string;
  otp?: "email" | "sms";
  account?: string;
  default?: boolean;
}

export interface LoginLink {
  url: string;
  expiresAt: number;
  sites: string[];
  webhookUrl?: string;
}

// ------------------------------------------------------------------------------------------------- saved tasks and schedules

/** The settings a saved task keeps. */
export interface SavedTaskOptions {
  startUrl?: string;
  region?: string;
  sites?: string[];
  login?: string;
  /** Which account on each site: `{"shop.example": "work"}` (`""` the main one). */
  accounts?: Record<string, string>;
  preApproved?: PreApproved;
  model?: string;
  allowedHosts?: string[];
  stealth?: boolean;
  solve?: boolean;
  outputSchema?: Record<string, unknown>;
  askMode?: "auto" | "manual" | "accept_all";
  reasoning?: Reasoning;
}

export interface SavedTask {
  id: string;
  name: string;
  task: string;
  options: SavedTaskOptions;
  runs?: number;
  lastRunAt?: number | null;
  [key: string]: unknown;
}

/**
 * When a schedule runs: `repeat` once (with `date`), hourly (at `time`'s minute, every `every` hours (1, 2, 3, 4, 6, 8
 * or 12) from `time`'s hour, on `days` when given), daily, weekdays, weekly (with `days`, 1 = Monday) or monthly (with
 * `day`, 1-28), at `time` (HH:MM) in `tz`.
 */
export interface ScheduleRule {
  repeat: "once" | "hourly" | "daily" | "weekdays" | "weekly" | "monthly";
  time: string;
  tz: string;
  date?: string;
  days?: number[];
  day?: number;
  every?: number;
}

export interface Schedule {
  savedTaskId: string;
  rule: ScheduleRule;
  paused: boolean;
  nextRunAt: number | null;
  lastRunAt?: number | null;
  lastStatus?: string | null;
  describe?: string;
  task?: SavedTask | null;
  [key: string]: unknown;
}

/** GET /me/usage: spending by kind, day, model and task, and what is left of an allowance. */
export type Usage = Record<string, unknown>;

/**
 * A tool's health: `unchecked` (never checked yet), `healthy` (its last check passed), `needs_repair` (the site changed
 * or the output was wrong), `repairing`, `broken` (a repair failed), `blocked` (the site refused access: a bot check,
 * signed out; not the tool's fault). A connector's is its worst tool's, `empty` with no tools.
 */
export type ToolHealth = "unchecked" | "healthy" | "needs_repair" | "repairing" | "broken" | "blocked";

/** A connector: a site as typed tools (pilotfish's own `catalog`, or your project's `workspace`). */
export interface Connector {
  id: string;
  slug: string;
  site: string;
  name: string;
  description: string;
  kind: "catalog" | "workspace";
  health: ToolHealth | "empty";
  /** Whether any of its tools can run signed in as your account on the site. */
  signIn: "supported" | "none";
  /** On for this account: a connector whose tools sign in is enabled once its site has a saved login or a signed-in session (else calls are refused with 409 connector_not_enabled). */
  enabled?: boolean;
  /** How many tools it has. */
  tools: number;
  editable: boolean;
  /** Whether pilotfish's maintainer checks its tools daily (always for pilotfish's own; a project's own can turn it off). */
  checks: boolean;
  /** Its own MCP server's address (add it to an MCP client) and its tools' REST address. */
  mcp: string;
  rest: string;
  createdAt: number;
  updatedAt: number;
  [key: string]: unknown;
}

/** One tool: what it takes and returns (JSON Schema), whether it changes anything, and its health. */
export interface ConnectorTool {
  name: string;
  title?: string;
  description?: string;
  /** `write`: it changes something on the site when called (a post); `dryRun` stops before the final step. */
  effect?: "read" | "write";
  /** `required`: it runs signed in as your account on the site (a saved login, or a sign-in it asks you for). */
  signIn?: "none" | "required";
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
  version: number;
  status: ToolHealth;
  lastCheckAt: number | null;
  lastOkAt: number | null;
  brokenSince: number | null;
  cause: string | null;
  [key: string]: unknown;
}

/** One connector with its tools. */
export interface ConnectorDetail extends Connector {
  toolList: ConnectorTool[];
}

/**
 * A tool's call (a pilotfish task: billed like one, in History with its replay). `ok` is null while it runs, then
 * true with `data` (the tool's output), or false with `cause` (`site_changed`, `quiet_wrong`, `tool_bug`, `access`,
 * `input`, `infrastructure`), `code` and `message`.
 */
export interface ConnectorCall<T = Record<string, unknown>> {
  id: string;
  status: TaskStatus;
  connector: string;
  tool: string;
  version: number;
  dryRun: boolean;
  ok: boolean | null;
  data?: T;
  cause?: string;
  code?: string;
  message?: string;
  failedStep?: { at: string; op: string };
  /** A dry run that did every step up to the final one, which it did not take. */
  stoppedBeforeFinal?: { at: string; op: string; kind?: string };
  /** The account it ran as on the site, when it ran signed in. */
  account?: string;
  costUsd: number;
  createdAt: number;
  finishedAt: number | null;
  /** The call's page in the app. */
  appUrl: string;
  /** Where the person answers what it asks (given when the call is made). */
  answerUrl?: string;
  /** While it waits on the person (a sign-in, a code). */
  question?: { id: string; kind: string; message: string };
  [key: string]: unknown;
}

/**
 * A step of an errand: a connector tool call (`tool`: "<connector slug or id>/<tool>") or an agent task (`task`). Values
 * may be templates: `{{input.<name>}}` and `{{steps.<earlier step id>.output…}}`; a value that is one template whole keeps
 * its type. A tool that changes something needs `approval`: `pre_approved` (the errand's own yes) or `ask` (each run waits
 * for a person's). `onlyIfChanged` (a read): end the run quietly when its output is the same as the last finished run's.
 */
export type ErrandStep =
  | { id: string; tool: string; input?: Record<string, unknown>; approval?: "pre_approved" | "ask"; onlyIfChanged?: boolean }
  | { id: string; task: string; output?: Record<string, unknown>; sites?: string[]; approval?: "ask"; onlyIfChanged?: boolean };

/** An errand's spec. `inputs`: a JSON Schema of an object; `output`: what a run returns (templated), else the last step's. */
export interface ErrandSpec {
  inputs?: Record<string, unknown>;
  /** Per site: run signed in as this identity (`{ identity: "idn_…" }`, a shared project) or saved login (`{ login: "work" }`). */
  identities?: Record<string, { identity: string } | { login: string }>;
  steps: ErrandStep[];
  output?: unknown;
  /** How long a write whose tool needs repair waits for it (hours, 0-168; default 24) before the run stops. */
  repairWaitHours?: number;
}

/** An errand's schedule: the same rules as a saved task's; each run takes `input`. */
export interface ErrandSchedule {
  rule: ScheduleRule;
  describe: string;
  paused: boolean;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastStatus: string | null;
  lastRunId: string | null;
  lastError: string | null;
  input: Record<string, unknown>;
  /** What a run with nobody there will meet (a step that waits for a yes). */
  warnings?: Array<{ kind: string; step?: string; text: string }>;
  [key: string]: unknown;
}

/** A saved workflow of connector tool calls and agent tasks. Each change of its spec is a new `version`. */
export interface Errand {
  id: string;
  name: string;
  description: string;
  version: number;
  steps: Array<{ id: string; tool?: string; task?: string; approval?: string; onlyIfChanged?: boolean }>;
  tools: string[];
  inputs: Record<string, unknown>;
  /** One errand (get, create, update): its whole spec, and each tool step as the connector and tool it names. */
  spec?: ErrandSpec;
  resolved?: Record<string, { connectorId: string; site: string; tool: string; effect: "read" | "write" }>;
  webhookUrl: string | null;
  runs: number;
  lastRunAt: number | null;
  schedule: ErrandSchedule | null;
  project: string;
  createdAt: number;
  updatedAt: number;
  url: string;
  appUrl: string;
  /** Tools it uses that need repair: while not empty the errand is disabled (a run is refused, 409 `errand_blocked`). */
  blocked?: ErrandBlock[];
  [key: string]: unknown;
}

/** A step whose connector tool needs repair; the errand is disabled until it is repaired. */
export interface ErrandBlock {
  step: string;
  connector: string;
  connectorId: string;
  tool: string;
  status: string;
  text: string;
}

/** A Builder session: Claude building a connector, a tool or an errand, or repairing a tool, watched live in the app. */
export interface BuilderSession {
  id: string;
  kind: "connector" | "errand" | "tool" | "repair" | (string & {});
  state: string;
  plan?: unknown;
  /** The skill set it runs on ("<base>.<hash8>"). */
  skillsVersion?: string;
  connectorId?: string | null;
  toolId?: string | null;
  /** /connectors/sessions/:id in the app. */
  appUrl: string;
  [key: string]: unknown;
}

/** One message of a Builder session. */
export interface BuilderMessage {
  seq: number;
  at: number;
  channel: "main" | "side" | (string & {});
  role: string;
  [key: string]: unknown;
}

/** One Builder skill (build-connector-tool, build-errand, repair-tool) with the lessons it has learned. */
export interface Skill {
  name: string;
  description: string;
  version?: string;
  /** The SKILL.md text (getSkill only). */
  body?: string;
  lessons: unknown;
  [key: string]: unknown;
}

/** `waiting`: on a person's yes (`wait.kind` approval) or a tool's repair (`repair`). The others are where it ended. */
export type ErrandRunState = "running" | "waiting" | "done" | "failed" | "stopped" | "cancelled";

export interface ErrandRunStep {
  id: string;
  kind: "tool" | "task";
  tool?: string;
  state: "queued" | "waiting_approval" | "waiting_repair" | "starting" | "running" | "done" | "failed" | "skipped";
  /** Its latest task; `jobs` every task it made (a retry, the agent's read while the tool waits for repair). */
  jobId: string | null;
  jobs: string[];
  output?: unknown;
  error?: string;
  /** Read by the agent with the tool's output schema while the tool waits for repair. */
  assisted?: boolean;
  stoppedBeforeFinal?: { at: string; op: string; kind?: string };
  attempts: number;
  startedAt: number | null;
  endedAt: number | null;
}

/** What a waiting run waits for. */
export type ErrandRunWait =
  | { kind: "approval"; step: string; index: number; tool?: string; site?: string; input?: unknown; since: number }
  | { kind: "repair"; step: string; index: number; tool: string; site: string; until: number; since: number };

/** A run of an errand. `error` is `<code>: <message>` (`declined`, `write_unknown`, `repair_timeout`, `template`…). */
export interface ErrandRun<T = unknown> {
  id: string;
  errandId: string;
  errand: string | null;
  version: number;
  state: ErrandRunState;
  source: string;
  dryRun: boolean;
  input: Record<string, unknown>;
  output?: T;
  /** A watch (`onlyIfChanged`) that found nothing new: the later steps were skipped. */
  unchanged?: boolean;
  error?: string;
  wait?: ErrandRunWait;
  steps: ErrandRunStep[];
  costUsd: number;
  startedAt: number;
  updatedAt: number;
  endedAt: number | null;
  appUrl: string;
  [key: string]: unknown;
}

/** How to call a tool. */
export interface ConnectorCallOptions {
  input?: Record<string, unknown>;
  /** Every step up to the final one (a write's post or send), never that one. */
  dryRun?: boolean;
  /** Which of your saved logins on the site (its name); leave out for your default one. */
  login?: string;
  /** In a shared project: the identity (`idn_…`) to call as. */
  identity?: string;
  /** Seconds (0-300) the request waits for the result; past it the call goes on (read it with `getCall`). */
  wait?: number;
  /** Where `job.finished` goes when the call ends. */
  webhookUrl?: string;
}
