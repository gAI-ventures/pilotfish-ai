// The hosted client against a scripted fetch: requests as the API takes them, typed errors from the error envelope,
// retries (429 after retryAfterS whatever the method; 5xx and network failures for reads only), wait, stream, pages.
import { describe, expect, it } from "vitest";
import { Pilotfish } from "./client.js";
import { AuthenticationError, BadRequestError, ConflictError, ConnectionError, NotFoundError, PaymentRequiredError, PilotfishError, RateLimitError, ServerError, WaitTimeoutError } from "./errors.js";
import { parseWebhook, signWebhook, verifyWebhook } from "./webhooks.js";
import { SIGN_IN_WAYS, fieldsAnswer, signInOf, type QuestionReply } from "./types.js";

type Call = { method: string; url: URL; headers: Record<string, string>; body: unknown };

function scripted(answers: Array<(c: Call) => Response | Promise<Response>>) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const c: Call = { method: init?.method ?? "GET", url: new URL(String(input)), headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    const next = answers.shift();
    if (!next) throw new Error(`no answer scripted for ${c.method} ${c.url.pathname}`);
    return next(c);
  }) as typeof fetch;
  return { calls, client: (o: { maxRetries?: number } = {}) => new Pilotfish({ apiKey: "pf_test", baseUrl: "https://api.example/", fetch: fetchImpl, ...o }) };
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const job = (o: Record<string, unknown> = {}) => ({ id: "job_1", threadId: "job_1", status: "queued", task: "t", question: null, result: null, createdAt: 1, updatedAt: 1, finishedAt: null, ...o });

describe("Pilotfish (hosted client)", () => {
  it("needs a key, and sends it with each request to the base URL", async () => {
    const before = process.env["PILOTFISH_API_KEY"];
    delete process.env["PILOTFISH_API_KEY"];
    expect(() => new Pilotfish()).toThrow(/No API key/);
    if (before !== undefined) process.env["PILOTFISH_API_KEY"] = before;
    const s = scripted([() => json(job(), 201)]);
    const t = await s.client().tasks.create({ task: "find the lamp", maxSteps: 12, outputSchema: { type: "object" } });
    expect(t.id).toBe("job_1");
    const c = s.calls[0]!;
    expect(c.method).toBe("POST");
    expect(c.url.href).toBe("https://api.example/jobs");
    expect(c.headers["authorization"]).toBe("Bearer pf_test");
    expect(c.headers["user-agent"]).toMatch(/^pilotfish-sdk-ts\//);
    expect(c.body).toEqual({ task: "find the lamp", maxSteps: 12, outputSchema: { type: "object" } });
  });

  it("turns each error status into its class, with code, hint, docs, fields and the body", async () => {
    const cases: Array<[number, unknown]> = [
      [400, BadRequestError],
      [401, AuthenticationError],
      [402, PaymentRequiredError],
      [404, NotFoundError],
      [409, ConflictError],
      [500, ServerError],
    ];
    for (const [status, cls] of cases) {
      const s = scripted([() => json({ error: "nope", code: `c${status}`, hint: "do x", docs: "https://d", fields: [{ path: "task", message: "too short" }], balanceUsd: 0 }, status)]);
      const err = await s.client({ maxRetries: 0 }).tasks.create("x").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(cls as typeof PilotfishError);
      expect(err).toMatchObject({ status, code: `c${status}`, message: "nope", hint: "do x", docs: "https://d", fields: [{ path: "task", message: "too short" }], body: { balanceUsd: 0 } });
    }
    // A body with no code: the status as the code.
    const s = scripted([() => new Response("gateway", { status: 502 })]);
    expect(await s.client({ maxRetries: 0 }).tasks.create("x").catch((e: PilotfishError) => e.code)).toBe("502");
  });

  it("retries a 429 after its retryAfterS, also for a POST (nothing was made), and gives up after maxRetries", async () => {
    const s = scripted([() => json({ error: "slow down", code: "start_rate", retryAfterS: 0 }, 429), () => json(job(), 201)]);
    expect((await s.client().tasks.create("x")).id).toBe("job_1");
    expect(s.calls.map((c) => c.method)).toEqual(["POST", "POST"]);
    const gives = scripted([0, 1, 2].map(() => () => json({ error: "slow down", code: "rate_limited" }, 429, { "retry-after": "0" })));
    const err = (await gives.client().tasks.get("job_1").catch((e: unknown) => e)) as RateLimitError;
    expect(err).toBeInstanceOf(RateLimitError);
    expect(err.retryAfterS).toBe(0);
    expect(gives.calls).toHaveLength(3);
  });

  it("retries 5xx and network failures on reads only", async () => {
    const read = scripted([() => json({ error: "boom" }, 503), () => Promise.reject(new TypeError("fetch failed")), () => json(job({ status: "done" }))]);
    expect((await read.client().tasks.get("job_1")).status).toBe("done");
    const write = scripted([() => json({ error: "boom" }, 503)]);
    expect(await write.client().tasks.create("x").catch((e: unknown) => e)).toBeInstanceOf(ServerError);
    const down = scripted([() => Promise.reject(new TypeError("fetch failed"))]);
    expect(await down.client().tasks.create("x").catch((e: unknown) => e)).toBeInstanceOf(ConnectionError);
  });

  it("waits for the end or a question; times out without stopping the task", async () => {
    const s = scripted([() => json(job({ status: "running" })), () => json(job({ status: "needs_input", question: { id: "q1", kind: "confirm" } })), () => json(job({ status: "running" })), () => json(job({ status: "done", result: { success: true, result: "42" } }))]);
    const c = s.client();
    expect((await c.tasks.wait("job_1", { pollMs: 1 })).question?.id).toBe("q1");
    expect((await c.tasks.wait("job_1", { pollMs: 1, returnOnQuestion: false })).result?.result).toBe("42");
    const slow = scripted([() => json(job({ status: "running" }))]);
    expect(await slow.client().tasks.wait("job_1", { timeoutMs: 0 }).catch((e: unknown) => e)).toBeInstanceOf(WaitTimeoutError);
  });

  it("answers, messages, follows up, continues and cancels with the API's bodies", async () => {
    const ok = () => json({ ok: true });
    // A paused task's question is picked up by a new task in the session: answer() gives it back to wait on.
    const resumed = () => json({ ok: true, resumed: job({ id: "job_5" }) }, 202);
    const s = scripted([ok, ok, resumed, ok, () => json(job({ id: "job_2" }), 201), () => json(job({ id: "job_3" }), 201), ok]);
    const c = s.client();
    expect(await c.tasks.answer("job_1", "q1", "yes")).toEqual({ ok: true });
    await c.tasks.answer("job_1", "q2", "the blue one");
    expect((await c.tasks.answer("job_1", "q3", "resend")).resumed?.id).toBe("job_5");
    await c.tasks.message("job_1", "use the cheaper one");
    await c.tasks.followUp("job_1", { text: "now the chair", region: "us" });
    await c.tasks.continue("job_1");
    await c.tasks.cancel("job_1");
    expect(s.calls.map((x) => `${x.method} ${x.url.pathname}`)).toEqual(["POST /jobs/job_1/answer", "POST /jobs/job_1/answer", "POST /jobs/job_1/answer", "POST /jobs/job_1/message", "POST /jobs/job_1/followup", "POST /jobs/job_1/followup", "DELETE /jobs/job_1"]);
    expect(s.calls.map((x) => x.body)).toEqual([
      { questionId: "q1", answer: { type: "yes" } },
      { questionId: "q2", answer: { type: "text", text: "the blue one" } },
      { questionId: "q3", answer: { type: "resend" } },
      { text: "use the cheaper one" },
      { text: "now the chair", region: "us" },
      { text: "Continue the task from where you left off." },
      undefined,
    ]);
  });

  it("streams each event once, asking only for what is new, until the task ends", async () => {
    const e = (seq: number) => ({ seq, at: seq, type: `e${seq}`, data: {} });
    const s = scripted([() => json(job({ status: "running" })), () => json({ events: [e(1), e(2)] }), () => json(job({ status: "done" })), () => json({ events: [e(3)] }), () => json({ events: [] })]);
    const seen: string[] = [];
    for await (const ev of s.client().tasks.stream("job_1", { pollMs: 1 })) seen.push(ev.type);
    expect(seen).toEqual(["e1", "e2", "e3"]);
    expect(s.calls.filter((c) => c.url.pathname.endsWith("/events")).map((c) => c.url.searchParams.get("after"))).toEqual([null, "2", "3"]);
  });

  it("pages through tasks by cursor, and runs a batch to its end", async () => {
    const s = scripted([() => json({ jobs: [job({ id: "a" })], nextCursor: "c1" }), () => json({ jobs: [job({ id: "b" })], nextCursor: null })]);
    const ids: string[] = [];
    for await (const t of s.client().tasks.iterate({ limit: 1 })) ids.push(t.id);
    expect(ids).toEqual(["a", "b"]);
    expect(s.calls[1]!.url.searchParams.get("cursor")).toBe("c1");
    expect(s.calls[0]!.url.searchParams.get("mine")).toBe("1");
    const batch = (status: string) => ({ id: "bat_1", name: null, status, counts: { total: 2 }, costUsd: 0, project: "default", createdAt: 1, updatedAt: 1, finishedAt: null, url: "u" });
    const b = scripted([() => json(batch("running"), 201), () => json(batch("running")), () => json(batch("done"))]);
    expect((await b.client().batches.run(["a", { task: "b", region: "us" }], { pollMs: 1 })).status).toBe("done");
    expect(b.calls[0]!.body).toEqual({ tasks: ["a", { task: "b", region: "us" }] });
  });

  it("lists the tasks started one way, each with its source", async () => {
    const s = scripted([() => json({ jobs: [job({ source: "sdk_ts" })], nextCursor: null })]);
    const page = await s.client().tasks.list({ source: "sdk_ts", limit: 5 });
    expect(page.items.map((t) => t.source)).toEqual(["sdk_ts"]);
    expect(["source", "mine", "limit"].map((k) => s.calls[0]!.url.searchParams.get(k))).toEqual(["sdk_ts", "1", "5"]);
  });

  it("connectors: lists them and their tools, calls one with the API's body, and runs one to its end or to a question", async () => {
    const view = (o: Record<string, unknown> = {}) => ({ id: "job_c", status: "queued", connector: "reddit", tool: "list_top_posts", version: 1, dryRun: false, ok: null, costUsd: 0, createdAt: 1, finishedAt: null, appUrl: "https://app/tasks/job_c", ...o });
    const s = scripted([
      () => json({ connectors: [{ id: "con_1", slug: "reddit", site: "reddit.com", tools: 5 }] }),
      () => json({ connector: "reddit", tools: [{ name: "list_top_posts", effect: "read" }] }),
      () => json({ id: "con_1", slug: "reddit", toolList: [] }),
      () => json({ ...view(), answerUrl: "https://api/a/job_c?t=x" }, 202),
      () => json(view({ status: "running" })),
      () => json(view({ status: "done", ok: true, data: { posts: [] } })),
    ]);
    const c = s.client();
    expect((await c.connectors.list()).map((x) => x.slug)).toEqual(["reddit"]);
    expect((await c.connectors.tools("reddit"))[0]!.name).toBe("list_top_posts");
    expect((await c.connectors.get("reddit")).toolList).toEqual([]);
    const done = await c.connectors.run<{ posts: unknown[] }>("reddit", "list_top_posts", { community: "rentals" }, { dryRun: false, pollMs: 1 });
    expect(done.ok).toBe(true);
    expect(done.data?.posts).toEqual([]);
    // The answer link given when it was made stays on what run returns.
    expect(done.answerUrl).toBe("https://api/a/job_c?t=x");
    expect(s.calls[3]!.method).toBe("POST");
    expect(s.calls[3]!.url.pathname).toBe("/connectors/reddit/tools/list_top_posts/calls");
    expect(s.calls[3]!.body).toEqual({ dryRun: false, input: { community: "rentals" } });
    expect(s.calls[4]!.url.pathname).toBe("/connectors/calls/job_c");
    // A sign-in it waits on comes back; returnOnQuestion: false keeps waiting; a time limit throws and leaves the call.
    const q = scripted([() => json(view(), 202), () => json(view({ status: "needs_input", question: { id: "q1", kind: "login", message: "Sign in to Reddit" } }))]);
    expect((await q.client().connectors.run("reddit", "create_post", { community: "x", title: "y" }, { pollMs: 1 })).question?.id).toBe("q1");
    const slow = scripted([() => json(view(), 202)]);
    expect(await slow.client().connectors.run("reddit", "list_top_posts", {}, { timeoutMs: 0 }).catch((e: unknown) => e)).toBeInstanceOf(WaitTimeoutError);
    const one = scripted([() => json(view({ status: "failed", ok: false, cause: "access", code: "signed_out", message: "not signed in" }))]);
    expect(await one.client().connectors.getCall("job_c")).toMatchObject({ ok: false, cause: "access" });
  });

  it("builder: repairs and adds tools, starts, reads, steers and stops sessions, reads skills, with the API's bodies", async () => {
    const session = { id: "bs_1", kind: "repair", state: "running", skillsVersion: "1.abcd1234", connectorId: "con_1", toolId: "t1", appUrl: "/connectors/sessions/bs_1" };
    const s = scripted([
      () => json({ session }, 201),
      () => json({ session: { ...session, kind: "tool" } }, 201),
      () => json({ session: { ...session, kind: "errand" } }, 201),
      () => json({ session, messages: [{ seq: 3, at: 1, channel: "main", role: "assistant", text: "hi" }], next: 3 }),
      () => json({ session }, 202),
      () => json({ session }, 202),
      () => json({ stopped: true, session: { ...session, state: "stopped" } }),
      () => json({ version: "1.abcd1234", base: "1", skills: [{ name: "repair-tool", description: "d", lessons: 0 }] }),
      () => json({ name: "repair-tool", description: "d", version: "1.abcd1234", body: "# x", lessons: [] }),
    ]);
    const c = s.client();
    expect((await c.connectors.repairTool("my-site", "list_items", { message: "the list moved" })).id).toBe("bs_1");
    expect([s.calls[0]!.method, s.calls[0]!.url.pathname, s.calls[0]!.body]).toEqual(["POST", "/connectors/my-site/tools/list_items/repair", { message: "the list moved" }]);
    expect((await c.connectors.addTool("my-site", { message: "read one item" })).kind).toBe("tool");
    expect([s.calls[1]!.url.pathname, s.calls[1]!.body]).toEqual(["/connectors/my-site/tools", { message: "read one item" }]);
    expect((await c.connectors.startBuilderSession({ kind: "errand", message: "each morning" })).kind).toBe("errand");
    expect([s.calls[2]!.url.pathname, s.calls[2]!.body]).toEqual(["/builder/sessions", { kind: "errand", message: "each morning" }]);
    const read = await c.connectors.getBuilderSession("bs_1", { after: 2 });
    expect([read.next, read.messages[0]!.seq, s.calls[3]!.url.pathname, s.calls[3]!.url.searchParams.get("after")]).toEqual([3, 3, "/builder/sessions/bs_1", "2"]);
    await c.connectors.sendBuilderMessage("bs_1", "why?", "side");
    expect([s.calls[4]!.url.pathname, s.calls[4]!.body]).toEqual(["/builder/sessions/bs_1/messages", { text: "why?", channel: "side" }]);
    await c.connectors.answerBuilderApproval("bs_1", "ap_1", true);
    expect([s.calls[5]!.url.pathname, s.calls[5]!.body]).toEqual(["/builder/sessions/bs_1/approvals/ap_1", { yes: true }]);
    expect((await c.connectors.stopBuilderSession("bs_1")).state).toBe("stopped");
    expect(s.calls[6]!.url.pathname).toBe("/builder/sessions/bs_1/stop");
    expect((await c.connectors.listSkills()).skills[0]!.name).toBe("repair-tool");
    expect((await c.connectors.getSkill("repair-tool")).body).toBe("# x");
    expect(s.calls[8]!.url.pathname).toBe("/skills/repair-tool");
  });

  it("errands: made, changed and run with the API's bodies; a run waits on a yes or ends; schedules", async () => {
    const run = (o: Record<string, unknown> = {}) => ({ id: "erun_1", errandId: "err_1", errand: "Top note", version: 1, state: "running", source: "sdk_ts", dryRun: false, input: {}, steps: [], costUsd: 0, startedAt: 1, updatedAt: 1, endedAt: null, appUrl: "https://app/errands/err_1?run=erun_1", ...o });
    const errand = { id: "err_1", name: "Top note", description: "", version: 1, steps: [], tools: [], inputs: {}, webhookUrl: null, runs: 0, lastRunAt: null, schedule: null, project: "personal", createdAt: 1, updatedAt: 1, url: "u", appUrl: "a" };
    const spec = { steps: [{ id: "top", tool: "reddit/list_top_posts", input: { community: "{{input.c}}" } }], inputs: { type: "object", properties: { c: { type: "string" } } } };
    const s = scripted([
      () => json(errand, 201),
      () => json({ ...errand, version: 2 }),
      () => json({ errands: [errand] }),
      () => json(run(), 202),
      () => json(run()),
      () => json(run({ state: "done", output: { posts: [] }, endedAt: 2 })),
      () => json({ runs: [run({ state: "done" })], nextBefore: 1 }),
    ]);
    const c = s.client();
    expect((await c.errands.create({ name: "Top note", spec })).id).toBe("err_1");
    expect(s.calls[0]!.body).toEqual({ name: "Top note", spec });
    expect((await c.errands.update("err_1", { webhookUrl: null })).version).toBe(2);
    expect([s.calls[1]!.method, s.calls[1]!.url.pathname, s.calls[1]!.body]).toEqual(["PUT", "/errands/err_1", { webhookUrl: null }]);
    expect((await c.errands.list()).map((e) => e.id)).toEqual(["err_1"]);
    const done = await c.errands.run<{ posts: unknown[] }>("err_1", { c: "rentals" }, { dryRun: true, pollMs: 1 });
    expect(done.state).toBe("done");
    expect(done.output?.posts).toEqual([]);
    expect([s.calls[3]!.method, s.calls[3]!.url.pathname, s.calls[3]!.body]).toEqual(["POST", "/errands/err_1/runs", { dryRun: true, input: { c: "rentals" } }]);
    expect(s.calls[4]!.url.pathname).toBe("/errands/runs/erun_1");
    const page = await c.errands.runs("err_1", { limit: 1 });
    expect([page.nextBefore, s.calls[6]!.url.searchParams.get("limit")]).toEqual([1, "1"]);

    // A run that waits on a yes comes back with what it waits for; approve answers it; a time limit throws.
    const wait = { kind: "approval", step: "post", index: 1, tool: "reddit/create_post", site: "reddit.com", input: { title: "Hi" }, since: 1 };
    const w = scripted([() => json(run(), 202), () => json(run({ state: "waiting", wait })), () => json(run({ state: "done" }))]);
    const waiting = await w.client().errands.run("err_1", {}, { pollMs: 1 });
    expect(waiting.wait).toEqual(wait);
    expect((await w.client().errands.approve("erun_1", "post")).state).toBe("done");
    expect([w.calls[2]!.url.pathname, w.calls[2]!.body]).toEqual(["/errands/runs/erun_1/approve", { step: "post" }]);
    const slow = scripted([() => json(run(), 202)]);
    expect(await slow.client().errands.run("err_1", {}, { timeoutMs: 0 }).catch((e: unknown) => e)).toBeInstanceOf(WaitTimeoutError);

    // Schedules: set with its input; refused while not ready (409 with what to settle).
    const rule = { repeat: "daily" as const, time: "09:00", tz: "Asia/Kolkata" };
    const sc = scripted([
      () => json({ rule, describe: "Daily at 09:00", paused: false, nextRunAt: 5, lastRunAt: null, lastStatus: null, lastRunId: null, lastError: null, input: { c: "rentals" }, warnings: [] }, 201),
      () => json({ error: "settle these first", code: "not_ready", blockers: [{ kind: "sign_in", site: "reddit.com", text: "Sign in" }] }, 409),
    ]);
    expect((await sc.client().errands.setSchedule("err_1", { rule, input: { c: "rentals" } })).describe).toBe("Daily at 09:00");
    expect([sc.calls[0]!.method, sc.calls[0]!.url.pathname, sc.calls[0]!.body]).toEqual(["PUT", "/errands/err_1/schedule", { rule, input: { c: "rentals" } }]);
    const refused = await sc.client().errands.setSchedule("err_1", { rule }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ConflictError);
    expect((refused as ConflictError).code).toBe("not_ready");
  });

  it("downloads a file with its name and type", async () => {
    const s = scripted([() => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="r_sum_.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf` } })]);
    const f = await s.client().tasks.downloadFile("job_1", "file_1");
    expect([...f.data]).toEqual([1, 2, 3]);
    expect(f).toMatchObject({ contentType: "application/pdf", filename: "résumé.pdf" });
  });
});

describe("webhooks", () => {
  it("verifies a signature made with the secret, refuses a changed body, another secret or an old one", async () => {
    const body = JSON.stringify({ type: "batch.finished", batchId: "bat_1", at: 1, data: { status: "done" } });
    const now = 1_800_000_000;
    const sig = await signWebhook("whsec", body, now);
    expect(sig).toMatch(/^t=1800000000,v1=[0-9a-f]{64}$/);
    expect(await verifyWebhook("whsec", sig, body, { now })).toBe(true);
    expect(await verifyWebhook("whsec", sig, new TextEncoder().encode(body), { now })).toBe(true);
    expect(await verifyWebhook("whsec", sig, `${body} `, { now })).toBe(false);
    expect(await verifyWebhook("other", sig, body, { now })).toBe(false);
    expect(await verifyWebhook("whsec", sig, body, { now: now + 301 })).toBe(false);
    expect(await verifyWebhook("whsec", null, body)).toBe(false);
    expect((await parseWebhook("whsec", sig, body, { now })).batchId).toBe("bat_1");
    await expect(parseWebhook("other", sig, body, { now })).rejects.toThrow(/does not match/);
  });

  it("matches the server's own signature (a fixed vector)", async () => {
    // HMAC-SHA256("secret", "1700000000.{}") as the server signs it (packages/server/src/webhooks.ts signWebhook).
    expect(await signWebhook("secret", "{}", 1_700_000_000)).toBe("t=1700000000,v1=b8569b78799ff9e3cbff0fc2d63a33a2b57f3282abd07c37ae5e8e7d79a5f163");
  });
});

describe("a question's reply: the answers to offer and what each sends", () => {
  it("sends the option the person picks as it is, and several answers as one text", async () => {
    const reply: QuestionReply = { where: "chat", options: [{ label: "Allow", answer: { type: "yes" } }, { label: "Don't allow", answer: { type: "no" } }] };
    const s = scripted([() => json(job({ status: "needs_input", question: { id: "q1", kind: "authorize_site", message: "Allow shop.example?", reply } })), () => json({ ok: true })]);
    const c = s.client();
    const t = await c.tasks.get("job_1");
    const picked = t.question!.reply!.options.find((o) => o.label === "Don't allow")!;
    await c.tasks.answer("job_1", t.question!.id, picked.answer);
    expect(s.calls[1]!.body).toEqual({ questionId: "q1", answer: { type: "no" } });
    // As the app and the server join them (question-reply.ts).
    expect(fieldsAnswer([{ label: "Dates " }, { label: "Guests" }], ["4-6 Dec", ""])).toBe("1. Dates\n   Answer: 4-6 Dec\n2. Guests\n   Answer: (leave this blank)");
  });
});

describe("a sign-in question's ways (signInOf)", () => {
  it("reads the question's signIn from a task as the API gives it", async () => {
    const question = { id: "q1", kind: "live_view", category: "login", message: "Please sign in to food.example", signIn: { ways: ["phone_code", "password"], providers: ["Google"], opensOn: "phone_code", pageWords: "Login" } };
    const s = scripted([() => json(job({ status: "needs_input", question }))]);
    const t = await s.client().tasks.get("job_1");
    expect(signInOf(t.question)).toEqual({ ways: ["phone_code", "password"], providers: ["Google"], opensOn: "phone_code", pageWords: "Login", unclear: false });
    expect(SIGN_IN_WAYS).toEqual(["password", "phone_code", "email_code", "identifier_first", "passkey"]);
  });

  it("checks it: unknown ways left out, opensOn only among them, asked only when not offered; nothing read is unclear", () => {
    const q = (signIn: unknown) => ({ id: "q1", category: "login", signIn });
    expect(signInOf(q({ ways: ["password", "magic_wand", "password"], providers: ["Apple", ""], opensOn: "phone_code", asked: "password" }))).toEqual({ ways: ["password"], providers: ["Apple"], unclear: false });
    expect(signInOf(q({ ways: ["passkey"], providers: [], opensOn: "passkey", asked: "email_code" }))).toEqual({ ways: ["passkey"], providers: [], asked: "email_code", unclear: false });
    expect(signInOf(q({ ways: [], providers: [], pageWords: "Members area" }))).toEqual({ ways: [], providers: [], pageWords: "Members area", unclear: true });
    // The page's own sign-in buttons, offered as answers when nothing else was read: strings only, each once.
    expect(signInOf(q({ ways: [], providers: [], choices: ["Partner login", "Partner login", 3, " "] }))).toEqual({ ways: [], providers: [], choices: ["Partner login"], unclear: true });
    // Saved provider accounts (only for a provider offered), the identifier given a step ago (only with a password), the person's own way.
    const accounts = [{ provider: "Google", account: "a•••@example.com" }, { provider: "Apple", account: "x" }, { provider: 3 }];
    expect(signInOf(q({ ways: ["password"], providers: ["Google"], accounts, identifier: "a•••@example.com", byPerson: true }))).toEqual({ ways: ["password"], providers: ["Google"], accounts: [{ provider: "Google", account: "a•••@example.com" }], identifier: "a•••@example.com", byPerson: true, unclear: false });
    expect(signInOf(q({ ways: ["phone_code"], providers: [], identifier: "a•••@example.com", byPerson: "yes" }))).toEqual({ ways: ["phone_code"], providers: [], unclear: false });
    expect(signInOf(q("password"))).toBeNull();
    expect(signInOf({ id: "q2", category: "captcha", signIn: { ways: ["password"], providers: [] } })).toBeNull();
    expect(signInOf(null)).toBeNull();
  });
});
