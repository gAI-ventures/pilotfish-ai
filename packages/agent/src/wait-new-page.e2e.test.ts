// A `wait` that ends as the page moves to another one, with a scripted model on local pages and no API tokens. A new
// document is empty from its commit until its server sends its content, so a wait that ended then showed an empty page,
// and took a loading line or a named text for gone. The page moved to here sends its head at once and its body later.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type Anthropic from "@anthropic-ai/sdk";
import { launch, type Browser, type Page } from "@pilotfish/browser";
import { Agent } from "./index.js";

const E2E = process.env.PILOTFISH_E2E === "1";
/** How long after its head a page's body comes. */
const BODY_LATE_MS = 1_500;

/** A block's or message's text, flattened (tool results included). */
function flat(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b: { type?: string; text?: string; content?: unknown }) => (b.type === "text" ? (b.text ?? "") : b.type === "tool_result" ? flat(b.content) : "")).join("\n");
}

describe.skipIf(!E2E)("a wait that ends as the page moves on shows the page it moved to once that has drawn", () => {
  let browser: Browser;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    const head = (title: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>`;
    server = createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      const late = (title: string, body: string) => {
        res.write(head(title));
        setTimeout(() => res.end(body), BODY_LATE_MS);
      };
      switch (req.url) {
        case "/landed":
          return late("Landed", "<h1>Landed here</h1><p>The page the first one went to.</p>");
        // Still working, on a new document: the first page's line is on it too.
        case "/still":
          return late("Working", `<h1>Your order</h1><p role="progressbar">Loading offers</p>`);
        case "/loading":
          return void res.end(`${head("Working")}<h1>Your order</h1><p role="progressbar">Loading offers</p>`);
      }
      res.end(`${head("One moment")}<h1>One moment</h1><p>Getting the offers for your area.</p>`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await launch({ headless: true });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  /** One `wait` on `path`; `asked` runs as the model asks for it. What the model was shown next, and the wait's time. */
  const waitOn = async (path: string, input: Record<string, unknown>, asked: (p: Page) => unknown): Promise<{ shown: string; ms: number }> => {
    const p = await browser.newPage();
    await p.navigate(`${origin}${path}`);
    const seen: string[] = [];
    const at: number[] = [];
    const create = async (params: Anthropic.MessageCreateParams): Promise<Anthropic.Message> => {
      seen.push(flat([...params.messages].reverse().find((m) => m.role === "user")?.content));
      const first = at.push(Date.now()) === 1;
      if (first) await asked(p);
      const call = first ? { name: "wait", input } : { name: "done", input: { success: true, result: "looked" } };
      return {
        id: `msg_${at.length}`,
        type: "message",
        role: "assistant",
        model: "fake",
        content: [{ type: "tool_use", id: `tu_${at.length}`, ...call }],
        stop_reason: "tool_use",
        stop_sequence: null,
        usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      } as unknown as Anthropic.Message;
    };
    const client = { messages: { create }, beta: { messages: { create } } } as unknown as Anthropic;
    await new Agent(p, { client, model: "fake", policy: { check: () => ({ kind: "allow" as const }) }, contextEditing: false, fastSettle: true }).run("Wait for the offers.");
    await p.close();
    return { shown: seen[1]!, ms: at[1]! - at[0]! };
  };
  const LANDED = `void (location.href = "/landed")`;
  const STILL = `void (location.href = "/still")`;
  /** Send the page on by script; returns once the new document has committed. */
  const move = async (p: Page, script: string) => {
    const seq = p.documentSeq;
    await p.main.evaluate(script);
    while (p.documentSeq === seq) await new Promise((r) => setTimeout(r, 5));
  };
  // The page moves on in the wait's first look at it after `afterMs`, not by a timer of its own: on a busy machine a
  // timer can come after the wait has ended. The last look is always taken once the time is up.
  const goes = (script: string, afterMs: number) => (p: Page) => {
    const from = Date.now();
    const evaluate = p.main.evaluate.bind(p.main);
    p.main.evaluate = (async (...args: Parameters<typeof evaluate>) => {
      if (Date.now() - from >= afterMs) {
        p.main.evaluate = evaluate;
        await move(p, script);
      }
      return await evaluate(...args);
    }) as typeof evaluate;
  };

  it("the page moves on just before the time is up", async () => {
    const { shown } = await waitOn("/", { seconds: 2 }, goes(LANDED, 1_700));
    expect(shown).toContain("Landed here");
    expect(shown).not.toContain("the page did not change");
  }, 60_000);

  it("the page moves on early in the wait, and its content is not there when the wait would end", async () => {
    const { shown } = await waitOn("/", { seconds: 2 }, goes(LANDED, 1_000));
    expect(shown).toContain("Landed here");
  }, 60_000);

  it("the page moves on while the wait's last look is taken", async () => {
    const { shown } = await waitOn("/", { seconds: 1 }, (p) => {
      const layoutMetrics = p.layoutMetrics.bind(p);
      p.layoutMetrics = async () => {
        p.layoutMetrics = layoutMetrics;
        await move(p, LANDED);
        return await layoutMetrics();
      };
    });
    expect(shown).toContain("Landed here");
    expect(shown).not.toContain("the page did not change");
  }, 60_000);

  it("a loading line is finished only once the page moved to has drawn without it", async () => {
    const gone = await waitOn("/loading", { seconds: 6 }, goes(LANDED, 500));
    expect(gone.shown).toMatch(/"Loading offers" finished after/);
    expect(gone.shown).toContain("Landed here");
    const still = await waitOn("/loading", { seconds: 3 }, goes(STILL, 500));
    expect(still.shown).toMatch(/the page still shows "Loading offers"/);
  }, 60_000);

  it("a text waited to go is gone only once the page moved to has drawn without it", async () => {
    const gone = await waitOn("/", { seconds: 6, gone: "Getting the offers" }, goes(LANDED, 500));
    expect(gone.shown).toMatch(/"Getting the offers" is gone after/);
    expect(gone.shown).toContain("Landed here");
    const still = await waitOn("/loading", { seconds: 3, gone: "Loading offers" }, goes(STILL, 500));
    expect(still.shown).toMatch(/still shows "Loading offers"/);
  }, 60_000);

  it("a text waited for comes with a page that moved in as the time was up", async () => {
    const { shown } = await waitOn("/", { seconds: 2, until: "Landed here" }, goes(LANDED, 1_700));
    expect(shown).toMatch(/"Landed here" is on the page after/);
  }, 60_000);

  it("a page that does not move is waited on no longer than asked", async () => {
    for (const input of [{ seconds: 2 }, { seconds: 2, until: "Landed here" }]) {
      const { shown, ms } = await waitOn("/", input, () => undefined);
      expect(shown).toMatch(/the page did not change|still does not show "Landed here"/);
      expect(ms).toBeGreaterThanOrEqual(1_950);
      expect(ms).toBeLessThan(5_000);
    }
  }, 60_000);
});
