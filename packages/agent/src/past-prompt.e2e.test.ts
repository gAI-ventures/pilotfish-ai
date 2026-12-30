// The page behind a prompt that went away, with a scripted model on local pages and no API tokens. A new document shows
// no prompt from the moment it commits, so a look taken before its content came read as "past the prompt": the model was
// told to continue from an empty page, and a refused code was reported as accepted. The pages behind the prompt here
// send their head at once and their body a moment later, or draw it from a data request.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type Anthropic from "@anthropic-ai/sdk";
import { launch, type Browser } from "@pilotfish/browser";
import { Agent, type AgentOptions, type StepEvent } from "./index.js";

const E2E = process.env.PILOTFISH_E2E === "1";
/** How long after its head a page's body comes: longer than the moment the harness waits once a code is in (1.2 s). */
const BODY_LATE_MS = 2_000;
const CODE = "482913";

type Call = { name: string; input: Record<string, unknown> };

/** A block's or message's text, flattened (tool results included). */
function flat(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b: { type?: string; text?: string; content?: unknown }) => (b.type === "text" ? (b.text ?? "") : b.type === "tool_result" ? flat(b.content) : "")).join("\n");
}

/** A model that answers each call with the next step's tool calls, then calls done; `seen` is what each call showed it. */
function scripted(steps: Call[][]): { client: Anthropic; seen: string[] } {
  const seen: string[] = [];
  let i = 0;
  const create = async (params: Anthropic.MessageCreateParams): Promise<Anthropic.Message> => {
    seen.push(flat([...params.messages].reverse().find((m) => m.role === "user")?.content));
    const calls = steps[i++] ?? [{ name: "done", input: { success: true, result: "looked" } }];
    return {
      id: `msg_${i}`,
      type: "message",
      role: "assistant",
      model: "fake",
      content: calls.map((c, k) => ({ type: "tool_use", id: `tu_${i}_${k}`, name: c.name, input: c.input })),
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    } as unknown as Anthropic.Message;
  };
  return { client: { messages: { create }, beta: { messages: { create } } } as unknown as Anthropic, seen };
}

describe.skipIf(!E2E)("the page behind a prompt that went away is judged and shown once it has drawn", () => {
  let browser: Browser;
  let server: Server;
  let origin: string;
  const head = (title: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>`;
  const CODE_FORM = `<h1>Enter the 6-digit code</h1><p>We sent a code by SMS.</p><form method="post"><label for="c">Verification code</label><input id="c" name="otp" inputmode="numeric" autocomplete="one-time-code" maxlength="6"><button>Verify</button></form>`;
  const CART = `<h1>Your cart</h1><p>1 item: Veg Wrap</p>`;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      const type = { "content-type": "text/html; charset=utf-8" };
      const whole = (title: string, body: string) => void res.writeHead(200, type).end(head(title) + body);
      const late = (r: ServerResponse, title: string, body: string) => {
        r.writeHead(200, type).write(head(title));
        setTimeout(() => r.end(body), BODY_LATE_MS);
      };
      if (req.method === "POST") {
        let b = "";
        req.on("data", (c: Buffer) => (b += c.toString()));
        return void req.on("end", () => {
          const ok = new URLSearchParams(b).get("otp") === CODE;
          res.writeHead(303, { location: ok ? (url.searchParams.get("next") ?? "/cart") : `/verify?e=1` }).end();
        });
      }
      switch (url.pathname) {
        case "/verify":
          return url.searchParams.has("e") ? late(res, "Verify", `<p role="alert">That code is wrong.</p>${CODE_FORM}`) : whole("Verify", CODE_FORM);
        case "/cart":
          return late(res, "Cart", CART);
        case "/app":
          return whole("Cart", `<div id="app"></div><script>fetch("/app/data").then((r) => r.text()).then((t) => (document.getElementById("app").innerHTML = t));</script>`);
        case "/app/data":
          return void setTimeout(() => res.writeHead(200, type).end(CART), BODY_LATE_MS);
        case "/check":
          return whole("Just a moment...", `<h1>Checking your browser</h1><p>Checking your browser before you go on.</p><script>setTimeout(() => (location.href = "/cart"), 1200);</script>`);
      }
      whole("Home", "<h1>Home</h1>");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await launch({ headless: true });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  /** One run from `path`: what the model was shown, and how each prompt was reported to the host. */
  const run = async (path: string, extra: Partial<AgentOptions>) => {
    const p = await browser.newPage();
    const handled: string[] = [];
    const { client, seen } = scripted([[{ name: "navigate", input: { url: `${origin}${path}` } }]]);
    await new Agent(p, {
      client,
      model: "fake",
      policy: { check: () => ({ kind: "allow" as const }) },
      contextEditing: false,
      fastSettle: true,
      interruptions: true,
      interventionPollMs: 250,
      challenge: { defaults: { pollMs: 250 } },
      onStep: (e: StepEvent) => void (e.type === "interruption" && handled.push(e.handled)),
      ...extra,
    }).run("what is in my cart?");
    await p.close();
    return { shown: seen[1]!, handled };
  };
  const person = (code: string): Partial<AgentOptions> => ({ onIntervention: async () => ({ status: "code", code }) });

  for (const c of [
    { name: "its body comes after its head", next: "/cart" },
    { name: "it draws itself from a data request", next: "/app" },
  ]) {
    it(`a code the person gave, accepted: ${c.name}`, async () => {
      const { shown, handled } = await run(`/verify?next=${c.next}`, person(CODE));
      expect(handled).toContain("resolved");
      expect(shown).toContain("1 item: Veg Wrap");
    }, 60_000);

    it(`a code from the mailbox, accepted: ${c.name}`, async () => {
      const outcomes: string[] = [];
      const { shown, handled } = await run(`/verify?next=${c.next}`, { codeSource: async () => ({ code: CODE, from: "email", settle: (o) => void outcomes.push(o) }) });
      expect(handled).toContain("auto_filled");
      expect(outcomes).toEqual(["accepted"]);
      expect(shown).toContain("1 item: Veg Wrap");
    }, 60_000);
  }

  it("a code the person gave, refused on a page still on its way: not reported as handled", async () => {
    const { shown, handled } = await run("/verify", person("111111"));
    expect(handled).not.toContain("resolved");
    expect(shown).not.toContain("The person handled");
    expect(shown).toContain("That code is wrong.");
  }, 60_000);

  it("a code from the mailbox, refused on a page still on its way: its source is told so", async () => {
    const outcomes: string[] = [];
    let n = 0;
    const { handled } = await run("/verify", { codeSource: async () => (n++ ? null : { code: "111111", from: "email", settle: (o) => void outcomes.push(o) }) });
    expect(outcomes).toEqual(["refused"]);
    expect(handled).not.toContain("auto_filled");
  }, 60_000);

  it("a bot check that clears by itself: the page it leads to is shown drawn", async () => {
    const { shown, handled } = await run("/check", {});
    expect(handled).toContain("auto_cleared");
    expect(shown).toContain("1 item: Veg Wrap");
  }, 60_000);
});
