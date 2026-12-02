// An action that leaves the page it acted on blank (2 Dec, live: typing a date into a form's date picker unmounted the
// whole app; the reply said only "changed", the next step failed with "Refs: ." and the model spent a snapshot and a
// screenshot finding the page empty). End to end with a scripted model against a real Chromium and a local form whose
// date field, given letters, does one of four things: empties the app (blank), puts a line of text in its place, a
// canvas, or empties it and draws it again 800 ms later. Only the first is blank.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type Anthropic from "@anthropic-ai/sdk";
import { launch, type Browser, type Page } from "@pilotfish/browser";
import { Agent, BLANK_NOTE } from "./index.js";

const E2E = process.env.PILOTFISH_E2E === "1";

type Call = { name: string; input: Record<string, unknown> };
type Step = (seen: string) => Call[];

/** A block's or message's text, flattened (tool results included). */
function flat(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b: { type?: string; text?: string; content?: unknown }) => (b.type === "text" ? (b.text ?? "") : b.type === "tool_result" ? flat(b.content) : ""))
    .join("\n");
}

/** A model that answers each call with the next step's tool calls; `seen` is the text of each call's last user turn. */
function scripted(steps: Step[]): { client: Anthropic; seen: string[] } {
  const seen: string[] = [];
  let i = 0;
  const create = async (params: Anthropic.MessageCreateParams): Promise<Anthropic.Message> => {
    const last = [...params.messages].reverse().find((m) => m.role === "user");
    const text = flat(last?.content);
    seen.push(text);
    const calls = (steps[i++] ?? (() => []))(text);
    const content = calls.map((c, k) => ({ type: "tool_use", id: `tu_${i}_${k}`, name: c.name, input: c.input })) as unknown as Anthropic.ContentBlock[];
    return {
      id: `msg_${i}`,
      type: "message",
      role: "assistant",
      model: "fake",
      content,
      stop_reason: content.length ? "tool_use" : "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    } as unknown as Anthropic.Message;
  };
  return { client: { messages: { create }, beta: { messages: { create } } } as unknown as Anthropic, seen };
}

/** The ref of the first element whose line carries `label`. */
function refOf(seen: string, label: string): string {
  const m = new RegExp(`\\[(e\\d+)\\]<[^\\n]*${label}`).exec(seen);
  if (!m) throw new Error(`no ref for ${label} in:\n${seen.slice(0, 3_000)}`);
  return m[1]!;
}

/** A form drawn by script into #root; its date field, given letters, does what `after` says. */
const FORM = `<!doctype html><html><head><meta charset="utf-8"><title>Sign up</title></head><body><div id="root"></div><script>
const mode = new URLSearchParams(location.search).get("after");
const root = document.getElementById("root");
function draw() {
  root.innerHTML = '<h1>Sign up</h1><label>First name <input id="first" aria-label="First name"></label> <label>Date of birth <input id="dob" aria-label="Date of birth"></label> <label>Last name <input id="last" aria-label="Last name"></label> <button type="button">Continue</button>';
  document.getElementById("dob").addEventListener("input", function (e) {
    if (!/[a-z]/i.test(e.target.value)) return;
    if (mode === "blank") root.innerHTML = "";
    else if (mode === "thanks") root.innerHTML = "<p>Thank you, we have your details.</p>";
    else if (mode === "canvas") root.innerHTML = '<canvas width="600" height="400"></canvas>';
    else if (mode === "redraw") { root.innerHTML = ""; setTimeout(draw, 800); }
  });
}
draw();
</script></body></html>`;

describe.skipIf(!E2E)("an action that leaves the page blank (scripted model)", () => {
  let browser: Browser;
  let server: Server;
  let origin = "";

  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(FORM);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await launch({ headless: true });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  /** One turn typing the three fields, then done; what the model was shown after that turn. */
  async function fillWith(after: string): Promise<{ seen: string[]; page: Page }> {
    const page = await browser.newPage();
    await page.navigate(`${origin}/form?after=${after}`);
    const { client, seen } = scripted([
      (s) => [
        { name: "type", input: { ref: refOf(s, "First name"), text: "Asha" } },
        { name: "type", input: { ref: refOf(s, "Date of birth"), text: "15 Aug 1995" } },
        { name: "type", input: { ref: refOf(s, "Last name"), text: "Rao" } },
      ],
      () => [{ name: "done", input: { success: true, result: "ok" } }],
    ]);
    const agent = new Agent(page, { client, model: "fake", policy: { check: () => ({ kind: "allow" }) }, contextEditing: false, fastSettle: true, awaitLoading: true, autoDismiss: true });
    await agent.run("Fill in the sign-up form: Asha Rao, born 15 August 1995.");
    return { seen, page };
  }

  it("a page the action emptied: said on that action, and the rest of the turn is skipped, not failed", async () => {
    const { seen, page } = await fillWith("blank");
    expect(seen[1]).toContain(BLANK_NOTE);
    expect(seen[1]).toContain("Skipped: an earlier action in this batch left the page blank");
    // Before: the next type failed on a ref that was gone ("Refs: ."), and nothing said the page was empty.
    expect(seen[1]).not.toMatch(/No element with ref|Refs: \./);
    await page.close();
  }, 60_000);

  it("a line of text in its place, or a canvas, is never called blank", async () => {
    for (const after of ["thanks", "canvas"]) {
      const { seen, page } = await fillWith(after);
      expect(seen[1], after).not.toContain("went blank");
      expect(seen[1], after).not.toContain("left the page blank");
      await page.close();
    }
  }, 90_000);

  it("a page emptied and drawn again 800 ms later is never called blank: the rest of the turn runs on the page drawn again", async () => {
    const { seen, page } = await fillWith("redraw");
    expect(seen[1]).not.toContain("went blank");
    expect(seen[1]).not.toContain("Skipped");
    expect(seen[1]).toContain('e3 now shows "Rao"');
    await page.close();
  }, 60_000);

  it("a field that only takes what is typed: nothing said, and no wait added", async () => {
    const page = await browser.newPage();
    await page.navigate(`${origin}/form?after=none`);
    const { client, seen } = scripted([(s) => [{ name: "type", input: { ref: refOf(s, "Date of birth"), text: "15 Aug 1995" } }], () => [{ name: "done", input: { success: true, result: "ok" } }]]);
    const agent = new Agent(page, { client, model: "fake", policy: { check: () => ({ kind: "allow" }) }, contextEditing: false, fastSettle: true, awaitLoading: true, autoDismiss: true });
    const t0 = Date.now();
    await agent.run("Type the date of birth.");
    expect(seen[1]).not.toContain("went blank");
    expect(Date.now() - t0).toBeLessThan(5_000);
    await page.close();
  }, 60_000);
});
