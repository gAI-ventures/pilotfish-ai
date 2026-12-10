# pilotfish SDK for TypeScript and JavaScript

Browser tasks from code, two ways, with the same names in TypeScript and [Python](https://pypi.org/project/pilotfish-ai/) (`pip install pilotfish-ai`):

- **Hosted** (`Pilotfish`): send a whole web task to pilotfish's cloud browser and get the answer back. pilotfish
  plans it, signs in with your saved logins, clears bot checks, and checks the result before it says done. Paid from
  your organization's credits.
- **Local** (`LocalBrowser`): drive Chrome on your own machine from your code, through the open MCP's browser tools.
  No account, no API key, no model calls: your code decides each step.

Both send pages as compact outlines and, after the first look, only what changed, so an agent reading them spends far
fewer tokens and each step comes back sooner.

```sh
npm install @gaiventures/pilotfish
```

Node.js 20.3 or later. Docs: <https://pilotfish.gai.ventures/docs/sdk> · REST API: <https://pilotfish.gai.ventures/docs/api>

## Hosted: tasks in pilotfish's cloud

Make an API key in the app (Org settings → API keys) and set `PILOTFISH_API_KEY`, or pass `apiKey`.

```ts
import { Pilotfish } from "@gaiventures/pilotfish";

const pf = new Pilotfish(); // reads PILOTFISH_API_KEY

const task = await pf.tasks.run({
  task: "Find the cheapest non-stop flight from Delhi to Mumbai on 12 December and report the airline, times and fare",
  startUrl: "https://www.google.com/travel/flights",
});
console.log(task.status, task.result?.result);
```

`tasks.run` starts the task and waits until it ends, or until it waits on a question for the person
(`status: "needs_input"`; pass `returnOnQuestion: false` to wait through questions). `tasks.create` returns at once with
the task's `id`, `url`, `appUrl` (watch it in the app) and `answerUrl` (where a person answers what it asks).

### Steer, answer, follow up

```ts
const t = await pf.tasks.create("Book a table for two at 8 pm tomorrow at Olive, Bandra");
for await (const event of pf.tasks.stream(t.id)) console.log(event.type);   // each event once, until it ends

await pf.tasks.message(t.id, "make it 8:30 instead");     // read before its next step
const waiting = await pf.tasks.wait(t.id);
if (waiting.question) {
  const { resumed } = await pf.tasks.answer(t.id, waiting.question.id, "yes");
  if (resumed) await pf.tasks.wait(resumed.id);   // a paused task's question: a new task in the session picks it up
}
// In your own UI or chat: question.reply has the answers the app's card offers, each with the exact answer to send.
const reply = waiting.question?.reply;   // { where: "chat" | "page" | "browser", options: [{ label, answer }], own? }
if (reply?.where === "chat") {
  const said = await askInYourUi(waiting.question!.message, reply.options.map((o) => o.label));   // yours
  const picked = reply.options.find((o) => o.label === said);
  await pf.tasks.answer(t.id, waiting.question!.id, picked ? picked.answer : { type: "text", text: said });
}   // several things at once (reply.own.as "fields"): fieldsAnswer(question.fields, values) as the text
// Codes and passwords: best entered by the person on waiting.answerUrl, never through your servers. Sent with answer()
// ({ type: "code", code }), they reach only the run's secret store: never the model, events or webhooks.

// A sign-in question names the ways the site's page offers, read from the live page: show those and no others.
const signIn = signInOf(waiting.question);   // import { signInOf } from "@gaiventures/pilotfish"
// Unclear: how they sign in, never a password. `choices` are the page's own sign-in buttons ("Partner login"), when it has some.
if (signIn?.unclear) await pf.tasks.answer(t.id, waiting.question!.id, { type: "text", text: signIn.choices?.[0] ?? "a code to my phone" });
else if (signIn) console.log(signIn.ways, signIn.providers, signIn.opensOn);  // e.g. ["phone_code", "password"], ["Google"], "phone_code"
// The person's saved accounts with a provider the page offers come first: { type: "saved_account", provider } signs in with one.
// signIn.identifier: the email they gave a step ago, so only { type: "credentials", password } is asked (on answerUrl).

const next = await pf.tasks.followUp(t.id, "now add a note: window seat");  // same browser, same sign-ins
const paused = await pf.tasks.get(next.id);
if (paused.paused && paused.next === "continue") await pf.tasks.continue(next.id);
await pf.tasks.cancel(next.id);
```

How much a task asks the person: `askMode: "auto"` (the default, only what it can't do without them),
`"manual"` (also every choice the task leaves open) or `"accept_all"` (decides every choice itself from the task, the
session and the site). Sign-ins, codes and final steps the person hasn't approved stay theirs in every mode.

How hard a task thinks and checks: `reasoning: "low"` (cheapest and quickest: one cheap check at the end),
`"medium"`, `"high"` (the default: a cheap check first and a stronger one when in doubt, the plan revised when an
answer is rejected or the run stalls, a stronger model for a few steps on a stall) or `"extra"` (a stronger model does
the task, every milestone is checked, a second judge settles disagreements). Under Auto, Claude Opus plans at every
level but `"low"`. A follow-up keeps the session's unless it sets its own; with a picked `model`, that model does every
step.

```ts
await pf.tasks.run({ task: "Compare the three cheapest 65-inch TVs on example.com", reasoning: "extra" });
```

Also: `get`, `list` (one page) and `iterate` (all pages), `events`, `pause` / `resume` (take the browser and hand it
back), `rerun`, `thread` (the whole session), `files` and `downloadFile`, `frames`, `replayMp4`, `deleteSession`.
Each task has `source`, how it was started: `sdk_ts` for this SDK's, `sdk_python`, `api`, `app`, `mcp`, `schedule`,
`batch`, or `unknown` for one from before pilotfish recorded it; `list({ source })` lists only those.

### Structured output

```ts
const t = await pf.tasks.run({
  task: "Price and stock of the Logitech MX Master 3S on amazon.in",
  outputSchema: { type: "object", properties: { price: { type: "number" }, inStock: { type: "boolean" } }, required: ["price", "inStock"] },
});
t.result?.data;      // { price: 8995, inStock: true } when it validates
t.result?.dataError; // else why not: { code: "schema_mismatch" | "no_answer", errors }
```

### Batches: many tasks, one request

```ts
const batch = await pf.batches.run({
  name: "Prices",
  tasks: ["Price of the MX Master 3S on amazon.in", "Price of the MX Master 3S on flipkart.com", { task: "Price on croma.com", region: "in" }],
  defaults: { maxSteps: 40 },
  webhookUrl: "https://example.com/hooks/pilotfish", // batch.finished, signed
});
for (const item of batch.items ?? []) console.log(item.status, item.result?.result, item.costUsd);
```

Up to 100 tasks run one after another under the one-task-at-a-time rule, and their results are collected together.
Each task is charged when it runs; if credits run out, the rest are skipped, never run or charged. `batches.create`,
`get`, `wait`, `list` and `cancel` (the running task is cancelled, the rest skipped).

### Identities: tasks for your own users

With an org API key (it works in a shared project), each of your end users is an identity with their own logins,
sessions, IP address and device:

```ts
const user = await pf.identities.create({ externalUserId: "user-42", label: "Ada" });
const link = await pf.identities.loginLink(user.id, { sites: ["linkedin.com"] }); // they type their own login there
await pf.tasks.run({ task: "List my 5 newest LinkedIn messages", identity: user.id });
```

Also `get`, `list`, `update`, `delete`, `usage`, `addCredential` (from your own server), `credentials`,
`setDefaultCredential`, `deleteCredential`.

### Saved tasks, schedules, usage

```ts
const saved = await pf.savedTasks.create({ name: "Daily fares", task: "Cheapest DEL-BOM fare tomorrow", options: { model: "gpt-6-luna" } });
await pf.schedules.create({ savedTaskId: saved.id, rule: { repeat: "daily", time: "08:00", tz: "Asia/Kolkata" } });
await pf.savedTasks.run(saved.id, { extraInstructions: "only non-stop" });
const usage = await pf.usage.get({ days: 30 });
```

Saved tasks and schedules live in your Personal project (a person's own key); an org key's shared project answers
`409 shared_project`.

### Connectors and errands

A connector is a site's typed tools: each runs fixed browser steps as your account on the site, with no model, and
returns typed data (pilotfish's own for Reddit and LinkedIn; your own through the REST API). An errand chains tools
and tasks, one step's output feeding the next, on demand or on a schedule. A connector is on for you once you test it: every tool run once as your account (reads for real, writes as a dry run) and passed, in the app (Connectors → Test and enable) or with `POST /connectors/<slug>/tests`; until then its calls are refused with `connector_not_enabled`.

```ts
const call = await pf.connectors.run("reddit", "list_top_posts", { community: "programming", window: "week", limit: 5 });
if (call.ok) console.log(call.data);
else console.log(call.cause, call.message);

const errand = await pf.errands.create({
  name: "Share the week's top post",
  spec: {
    inputs: { type: "object", properties: { community: { type: "string" } }, required: ["community"] },
    steps: [
      { id: "top", tool: "reddit/list_top_posts", input: { community: "{{input.community}}", window: "week", limit: 1 } },
      { id: "share", tool: "linkedin/create_post", input: { text: "This week's top post: {{steps.top.output.posts.0.url}}" }, approval: "ask" },
    ],
  },
});
const run = await pf.errands.run(errand.id, { community: "programming" });
if (run.state === "waiting") await pf.errands.approve(run.id, run.wait?.step); // only with the person's say-so
await pf.errands.setSchedule(errand.id, { rule: { repeat: "weekly", days: [1], time: "09:00", tz: "Asia/Kolkata" }, input: { community: "programming" } });
```

`connectors`: `list`, `get`, `tools`, `call` (at once, or after `wait` seconds), `getCall` and `run` (waits for the
end). `dryRun: true` does every step of a write up to its final one and stops. `errands`: `list`, `get`, `create`,
`update`, `delete`, `start`, `getRun`, `runs`, `run`, `approve`, `decline`, `cancel`, `getSchedule`, `setSchedule`
and `deleteSchedule`. A call and each errand step are tasks, billed like one. A write step needs `approval`: `ask`
(each run waits for a yes) or `pre_approved`. A schedule's `rule.repeat` is `once`, `hourly` (with `every`: 1, 2, 3,
4, 6, 8 or 12 hours), `daily`, `weekdays`, `weekly` or `monthly`. A schedule is refused (`409 not_ready`, with `blockers`) while a run
with nobody there could not finish. While a tool an errand uses needs repair, the errand lists it in `blocked` and is
disabled (a run answers `409 errand_blocked`).
Runs on one account's session (calls, tasks signed in to that site, errand steps) go one at a time, in the order they
came: a waiting one's `tasks.get(id).waiting` says so (`{ site, ahead, message }`), and it starts by itself.

pilotfish's Builder builds and repairs connectors in a session you can watch live in the app (`session.appUrl`):

```ts
const s = await pf.connectors.repairTool("my-site", "list_items", { message: "the list moved" }); // a tool that needs repair
await pf.connectors.addTool("my-site", { message: "read one item's details" });                  // a new tool
await pf.connectors.startBuilderSession({ kind: "connector", site: "example.com", message: "list my orders" });
const { session, messages } = await pf.connectors.getBuilderSession(s.id);
```

Also `sendBuilderMessage`, `answerBuilderApproval`, `stopBuilderSession`, and `listSkills` / `getSkill` (the skills
the Builder works by, with the lessons they have learned). A `tool` message has the step's `line`, `ok` and `ms`. A
repair or a new tool on pilotfish's own connectors is for super admins; on your project's, for whoever can edit it.

### Errors and retries

Every error is the API's `{error, code, hint, docs, fields, retryAfterS}` as an exception: `BadRequestError` (400,
with `fields`), `AuthenticationError` (401), `PaymentRequiredError` (402: `no_credits`, `allocation_used`,
`org_limit`), `PermissionDeniedError` (403), `NotFoundError` (404), `ConflictError` (409: `one_session`,
`identity_busy`), `RateLimitError` (429, with `retryAfterS`), `ServerError` (5xx), `ConnectionError`, and
`WaitTimeoutError` from `wait` (the task carries on). All extend `PilotfishError`.

A 429 is retried after its `retryAfterS` (it refused before anything was made, so a POST is safe to send again); a 5xx
or a network failure is retried for reads only. `maxRetries` (default 2), `timeoutMs` (default 60 s per request).

### Webhooks

`job.needs_input`, `job.finished`, `job.question_withdrawn`, `identity.login_saved` and `batch.finished` are signed
with your org's webhook secret (Org settings):

```ts
import { parseWebhook } from "@gaiventures/pilotfish";

const event = await parseWebhook(process.env.PILOTFISH_WEBHOOK_SECRET!, req.headers["pilotfish-signature"], rawBody);
```

`verifyWebhook` returns true or false instead; both refuse a signature over 5 minutes old. Pass the raw body as
received, before any JSON parsing.

## Local: Chrome on your machine

```ts
import { LocalBrowser } from "@gaiventures/pilotfish";

const browser = await LocalBrowser.start({ headless: false });
await browser.navigate("https://news.ycombinator.com");
const titles = await browser.query<string[]>("[...document.querySelectorAll('.titleline > a')].slice(0, 5).map((a) => a.textContent)");
console.log(titles.value);
const page = await browser.snapshot();            // the page as an outline with refs: [e12]<a>new
await browser.click("e12");
await browser.close();
```

It starts the open MCP ([`@gaiventures/pilotfish-mcp`](https://www.npmjs.com/package/@gaiventures/pilotfish-mcp))
and talks to it over stdio: the installed package when there is one (`npm install @gaiventures/pilotfish-mcp` to pin
it), else `npx -y @gaiventures/pilotfish-mcp`. Every browser tool is a method: `navigate`, `snapshot`, `click`,
`type`, `select`, `upload` (files from `uploadDir`, by name), `press`, `scroll`, `actions` (up to 30 steps in one call), `query`, `find`, `getText`,
`screenshot`, `wait`, `resume`, `search` (the web, without the browser), `tabs`, `pageTool`, plus `call(name, args)` for any tool by name and `close`. Each
returns `{text, images, structured, isError}`; a tool's error is thrown as `LocalToolError` (`throwOnError: false`
returns it instead).

Options: `headless`, `allowedHosts`, `allowPrivate` (localhost, for testing your own app), `secrets` (typed as
`{{name}}`, never in any result), `chrome`, `uploadDir` (a folder `upload` attaches files from, by name only),
`env` (any of the MCP's settings), `command`, `timeoutMs`.

A step that looks irreversible (pay, place an order, send, delete) needs a yes, and a page that needs a person (a
sign-in, a code, a CAPTCHA) is theirs to handle in the window. Pass `onQuestion` to answer:

```ts
const browser = await LocalBrowser.start({
  onQuestion: async ({ kind, message }) => (kind === "confirm" ? await askTheUser(message) : await waitUntilDone(message)),
});
```

Without it, an irreversible step is refused, and a page that needs a person says `NEEDS A PERSON` in the result (call
`resume()` once it is handled).

## Links

- Docs: <https://pilotfish.gai.ventures/docs/sdk> · REST API reference: <https://pilotfish.gai.ventures/docs/api>
- Source: [gAI-ventures/pilotfish-ai](https://github.com/gAI-ventures/pilotfish-ai/tree/main/packages/sdk) on GitHub.
  Issues: <https://github.com/gAI-ventures/pilotfish-ai/issues>.

## License

MIT
