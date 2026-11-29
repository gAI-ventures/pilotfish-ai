// The harness-owned sign-in (29 Nov), with a scripted model on local pages and no API tokens: a code login the person
// picked is typed and sent by the harness itself and only the code is asked (split boxes filled and read back); a code
// on its way is never sent again (a resend that cancels the first code, pressed once); an email-only form given a phone
// number asks for the email; a passkey page goes the site's "other ways" route; a step only an account can take signs
// in late; a placeholder that stands for nothing is never typed; a take-control hand-off is never turned into a text
// question and its Done is checked on the page; `wait` waits until the page changes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type Anthropic from "@anthropic-ai/sdk";
import { launch, type Browser } from "@pilotfish/browser";
import { Agent, SecretBroker, type InterventionRequest, type StepEvent } from "./index.js";

const E2E = process.env.PILOTFISH_E2E === "1";

type Turn = Array<{ name: string; input: Record<string, unknown> }>;

/** The text of the last user message the model was shown (text blocks and tool results). */
function lastSeen(params: Anthropic.MessageCreateParams): string {
  const m = [...params.messages].reverse().find((x) => x.role === "user");
  const parts: string[] = [];
  const add = (c: unknown) => {
    if (typeof c === "string") parts.push(c);
    else if (Array.isArray(c)) c.forEach(add);
    else if (c && typeof c === "object") {
      const b = c as { type?: string; text?: string; content?: unknown };
      if (b.type === "text" && b.text) parts.push(b.text);
      if (b.type === "tool_result") add(b.content);
    }
  };
  if (m) add(m.content);
  return parts.join("\n");
}

function scripted(next: (seen: string, turn: number, all: string) => Turn): { client: Anthropic; seen: string[] } {
  const seen: string[] = [];
  let i = 0;
  let all = "";
  const create = async (params: Anthropic.MessageCreateParams): Promise<Anthropic.Message> => {
    const s = lastSeen(params);
    seen.push(s);
    all += `\n${s}`;
    const turn = next(s, i++, all);
    const content = turn.map((t, k) => ({ type: "tool_use", id: `tu_${i}_${k}`, name: t.name, input: t.input }));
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

/** The last ref in `text` whose line matches `re`. */
const lastRef = (text: string, re: RegExp) => {
  const line = text.split("\n").filter((l) => /\[(?:f\d+)?e\d+\]/.test(l) && re.test(l)).pop();
  if (!line) throw new Error(`no ref for ${re} in:\n${text.slice(-3_000)}`);
  return /\[((?:f\d+)?e\d+)\]/.exec(line)![1]!;
};

const allow = { check: () => ({ kind: "allow" as const }) };
const done = (result: string, success = true): Turn => [{ name: "done", input: { success, result } }];

describe.skipIf(!E2E)("the harness-owned sign-in (scripted model)", () => {
  let browser: Browser;
  let server: Server;
  let origin: string;
  /** Every request the site took, in order (method and path), and every form it was sent. */
  const log: string[] = [];
  const posts: Array<{ path: string; body: Record<string, string> }> = [];
  /** The site's codes: each send makes a new one and cancels the one before (a resend pressed twice burns the first). */
  const site = { sends: 0, code: "", signedIn: false, loc: false };
  const newCode = () => (site.code = String(240000 + ++site.sends * 1111).slice(0, 6));
  const page = (title: string, body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><main style="width:480px;margin:40px auto">${body}</main></body></html>`;
  const read = (req: IncomingMessage) =>
    new Promise<Record<string, string>>((r) => {
      let b = "";
      req.on("data", (c: Buffer) => (b += c.toString()));
      req.on("end", () => r(Object.fromEntries(new URLSearchParams(b))));
    });
  const reset = () => {
    log.length = 0;
    posts.length = 0;
    Object.assign(site, { sends: 0, code: "", signedIn: false, loc: false });
  };

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      log.push(`${req.method} ${url.pathname}`);
      const html = (h: string) => (res.writeHead(200, { "content-type": "text/html; charset=utf-8" }), res.end(h));
      const go = (to: string) => (res.writeHead(303, { location: to }), res.end());
      if (req.method === "POST") {
        const body = await read(req);
        posts.push({ path: url.pathname, body });
        switch (url.pathname) {
          case "/send":
            if (!/^\d{10}$/.test(body["mobile"] ?? "")) return go("/login?e=number");
            newCode();
            return go(`/verify${url.search}`);
          case "/resend":
            newCode();
            return go(`/verify${url.search}`);
          case "/verify": {
            const code = body["otp"] ?? ["d1", "d2", "d3", "d4", "d5", "d6"].map((k) => body[k] ?? "").join("");
            if (code !== site.code) return go(`/verify?e=1${url.search ? `&${url.search.slice(1)}` : ""}`);
            site.signedIn = true;
            return go(url.searchParams.get("next") ?? "/home");
          }
          case "/esend":
            if (!/@/.test(body["email"] ?? "")) return go("/elogin?e=email");
            newCode();
            return go("/ecode");
          case "/ecode":
            if (body["otp"] !== site.code) return go("/ecode?e=1");
            site.signedIn = true;
            return go("/home");
          case "/loc":
            site.loc = true;
            return go("/menu");
          case "/cart/add":
            return site.signedIn ? go("/cart") : go("/login?next=/cart");
          case "/pw":
            site.signedIn = body["password"] === "hunter2";
            return go(site.signedIn ? "/home" : "/pw?e=1");
          case "/agree":
            return go("/agreed");
        }
        return go("/");
      }
      const next = url.searchParams.get("next");
      const keep = next ? `?next=${encodeURIComponent(next)}` : "";
      switch (url.pathname) {
        case "/login":
          return html(page("Login", `<h1>Login</h1>${url.searchParams.get("e") ? "<p>Enter a 10-digit mobile number.</p>" : ""}<form method="post" action="/send${keep}"><label for="m">Mobile number</label><input id="m" name="mobile" type="tel" maxlength="10"><button>Get OTP</button></form>`));
        case "/verify":
          return html(
            page(
              "Verify",
              `<h1>Enter the 6-digit code</h1><p>We sent a code by SMS.</p>${url.searchParams.get("e") ? "<p>Wrong code.</p>" : ""}<form method="post" action="/verify${keep}">${[1, 2, 3, 4, 5, 6]
                .map((i) => `<input name="d${i}" aria-label="Digit ${i}" maxlength="1" inputmode="numeric" style="width:36px">`)
                .join("")}<button>Verify</button></form><form method="post" action="/resend${keep}"><button>Resend code</button></form>`,
            ),
          );
        case "/elogin":
          // An email-only form, with nothing saying it sends a code: an email (or username) first, the rest next.
          return html(page("Sign in", `<h1>Sign in</h1><form method="post" action="/esend"><label for="e">Email</label><input id="e" name="email" type="email"><button>Continue</button></form>`));
        case "/ecode":
          return html(page("Check your email", `<h1>Enter the code we emailed you</h1><form method="post" action="/ecode"><input name="otp" autocomplete="one-time-code" inputmode="numeric" maxlength="6" aria-label="Code"><button>Verify</button></form>`));
        case "/pk":
          return html(page("Sign in", `<h1>Sign in</h1><p>Use your passkey to sign in to your work account.</p><button type="button">Sign in with a passkey</button><p><a href="/pw">Other ways to sign in</a></p>`));
        case "/pw":
          return html(page("Sign in", `<h1>Sign in</h1><form method="post" action="/pw"><label for="u">Email</label><input id="u" name="user" type="email" autocomplete="username"><label for="p">Password</label><input id="p" name="password" type="password"><button>Sign in</button></form>`));
        case "/store":
          return html(page("Store", `<h1>Order food</h1><form method="post" action="/loc"><label for="a">Delivery area</label><input id="a" name="area"><button>Set location</button></form>`));
        case "/menu":
          return html(page("Menu", site.loc ? `<h1>Menu</h1><p>Delivering to Riverside</p><form method="post" action="/cart/add"><p>Veg Wrap ₹120</p><button>Add to cart</button></form>` : `<h1>Set your location first</h1>`));
        case "/cart":
          return html(page("Cart", site.signedIn ? `<h1>Your cart</h1><p>1 item: Veg Wrap ₹120</p>` : `<h1>Sign in to see your cart</h1>`));
        case "/home":
          return html(page("Home", site.signedIn ? `<h1>Welcome back, Ada</h1><a href="/account">Account</a>` : `<h1>Home</h1>`));
        case "/form":
          return html(page("Register", `<h1>Supplier registration</h1><form method="post" action="/agree"><label><input type="checkbox" name="ok" required> I agree to the terms</label><button>Agree</button></form>`));
        case "/agreed":
          return html(page("Registered", `<h1>Thanks: terms agreed</h1>`));
        case "/idle":
          return html(page("Idle", `<h1>Nothing happens here</h1>`));
        case "/late":
          return html(page("Late", `<h1>Waiting</h1><script>setTimeout(() => { const p = document.createElement("p"); p.textContent = "The person ticked the box"; document.body.append(p); }, 1200);</script>`));
        // A page with controls that nothing changes.
        case "/still":
          return html(page("Settings", `<h1>Settings</h1><label for="n">Name</label><input id="n" value="Ada"><button type="button">Save</button><a href="/home">Home</a>`));
        // Results in two parts: the first drawn at once while the rest is still on its way (answered 1.8 s later).
        case "/parts":
          return html(
            page(
              "Results",
              `<h1>Results</h1><button type="button">Refresh</button><script>setTimeout(() => { const a = document.createElement("p"); a.textContent = "First result"; document.body.append(a); fetch("/rest").then((r) => r.text()).then((t) => { const b = document.createElement("p"); b.textContent = t; document.body.append(b); }); }, 300);</script>`,
            ),
          );
        case "/rest":
          return void setTimeout(() => (res.writeHead(200, { "content-type": "text/plain" }), res.end("Second result")), 1_800);
      }
      html(page("Home", "<h1>Home</h1>"));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await launch({ headless: true });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  const agentFor = (p: Awaited<ReturnType<Browser["newPage"]>>, client: Anthropic, extra: Record<string, unknown> = {}) =>
    new Agent(p, { client, model: "fake", policy: allow, contextEditing: false, fastSettle: true, interruptions: true, interventionPollMs: 250, ...extra });

  it("a phone and code login the person picked: the harness types the number, presses send once, asks only for the code and fills the split boxes", async () => {
    reset();
    const p = await browser.newPage();
    await p.navigate(`${origin}/login`);
    const asked: InterventionRequest[] = [];
    const { client, seen } = scripted((_s, turn, all) => (turn === 0 ? [{ name: "ask_user", input: { kind: "login", question: "The shop needs you signed in to order." } }] : done(/Welcome back, Ada/.test(all) ? "signed in" : "not signed in", /Welcome back, Ada/.test(all))));
    const r = await agentFor(p, client, {
      onIntervention: async (req: InterventionRequest) => {
        asked.push(req);
        return asked.length === 1 ? { status: "code_login", identifier: "9876543210", channel: "sms" } : { status: "code", code: site.code };
      },
    }).run("order my usual from the shop");
    // One sign-in question, then the code's: the number typed and sent by the harness, never the model.
    expect(asked.map((a) => a.category)).toEqual(["login", "otp"]);
    expect(seen[1]).toMatch(/The harness typed \{\{127\.0\.0\.1\.entered_phone\}\} into the phone number field, then pressed "Get OTP"/);
    expect(site.sends).toBe(1);
    expect(posts.filter((x) => x.path === "/send").map((x) => x.body["mobile"])).toEqual(["9876543210"]);
    expect(posts.filter((x) => x.path === "/verify").length).toBe(1);
    expect(r.success).toBe(true);
    await p.close();
  }, 120_000);

  it("a code on its way is never sent again: the model's resend and its second submit of the number are refused, and the first code signs in", async () => {
    reset();
    const p = await browser.newPage();
    await p.navigate(`${origin}/login`);
    const broker = new SecretBroker();
    const name = broker.addIdentifier("127.0.0.1", "9876543210", "phone");
    const events: StepEvent[] = [];
    // The model drives every step here (no hand-overs): the guard is the harness's, whatever the model does.
    const { client, seen } = scripted((s, turn, all) => {
      if (turn === 0) return [{ name: "type", input: { ref: lastRef(s, /type="tel"/), text: `{{${name}}}` } }, { name: "click", input: { ref: lastRef(s, /Get OTP/) } }];
      if (turn === 1) return [{ name: "click", input: { ref: lastRef(all, /Resend code/) } }];
      if (turn === 2) return [{ name: "navigate", input: { url: `${origin}/login` } }];
      if (turn === 3) return [{ name: "type", input: { ref: lastRef(s, /type="tel"/), text: `{{${name}}}`, submit: true } }];
      if (turn === 4) return [{ name: "navigate", input: { url: `${origin}/verify` } }];
      if (turn === 5) return [{ name: "ask_user", input: { kind: "code", question: "Enter the code the shop texted you." } }];
      if (turn === 6) return [{ name: "type", input: { ref: lastRef(all, /Digit 1/), text: "{{user_code}}", submit: true } }];
      return done(/Welcome back, Ada/.test(all) ? "signed in" : "not signed in", /Welcome back, Ada/.test(all));
    });
    const r = await agentFor(p, client, { interruptions: false, secretBroker: broker, givenLogins: [{ site: "127.0.0.1", way: "phone", names: [name] }], onStep: (e: StepEvent) => events.push(e), askUser: async () => site.code }).run("sign in to the shop with my phone");
    expect(seen[2]).toMatch(/Not pressed: 127\.0\.0\.1 sent a sign-in code \d+ s ago, and it is still on its way/);
    expect(seen[4]).toMatch(/Not typed: the phone number or email for 127\.0\.0\.1 was already sent/);
    // Pressed once: the code the person read is the one the site takes.
    expect(site.sends).toBe(1);
    expect(log.filter((l) => l === "POST /resend")).toEqual([]);
    expect(r.success).toBe(true);
    await p.close();
  }, 120_000);

  it("an email-only form given a phone number: the person is asked once for the email it takes, and the harness signs in with it", async () => {
    reset();
    const p = await browser.newPage();
    await p.navigate(`${origin}/elogin`);
    const asked: InterventionRequest[] = [];
    const { client } = scripted((_s, turn, all) => (turn === 0 ? [{ name: "ask_user", input: { kind: "login", question: "The account page needs you signed in." } }] : done(/Welcome back, Ada/.test(all) ? "signed in" : "not signed in", /Welcome back, Ada/.test(all))));
    const r = await agentFor(p, client, {
      onIntervention: async (req: InterventionRequest) => {
        asked.push(req);
        if (asked.length === 1) return { status: "code_login", identifier: "+91 98765 43210", channel: "sms" };
        if (asked.length === 2) return { status: "code_login", identifier: "ada@example.com", channel: "email" };
        return { status: "code", code: site.code };
      },
    }).run("check my account");
    expect(asked.length).toBe(3);
    expect(asked[1]!.category).toBe("login");
    expect(asked[1]!.message).toMatch(/asks for an email address, not the phone number you gave/);
    // The phone never went into the email field; the email did, once.
    expect(posts.filter((x) => x.path === "/esend").map((x) => x.body["email"])).toEqual(["ada@example.com"]);
    expect(r.success).toBe(true);
    await p.close();
  }, 120_000);

  it("a passkey page with another way: the harness takes the site's other route, and the person is asked on the form there", async () => {
    reset();
    const p = await browser.newPage();
    await p.navigate(`${origin}/pk`);
    const asked: InterventionRequest[] = [];
    const { client } = scripted((_s, turn) => (turn === 0 ? [{ name: "ask_user", input: { kind: "login", question: "The work form needs your account." } }] : done("asked")));
    await agentFor(p, client, { onIntervention: async (req: InterventionRequest) => (asked.push(req), { status: "cancel", reason: "test over" }) }).run("fill in the work form");
    expect(asked.length).toBe(1);
    expect(asked[0]!.url).toMatch(/\/pw$/);
    expect(asked[0]!.signIn?.ways).toContain("password");
    expect(asked[0]!.signIn?.ways).not.toContain("passkey");
    await p.close();
  }, 120_000);

  it("a step only an account can take signs in late: the location and the menu work signed out, the cart's sign-in goes back to the cart", async () => {
    reset();
    const p = await browser.newPage();
    await p.navigate(`${origin}/store`);
    const asked: InterventionRequest[] = [];
    const { client } = scripted((s, turn, all) => {
      if (turn === 0) return [{ name: "type", input: { ref: lastRef(s, /Delivery area|name="area"/), text: "Riverside" } }, { name: "click", input: { ref: lastRef(s, /Set location/) } }];
      if (turn === 1) return [{ name: "click", input: { ref: lastRef(s, /Add to cart/) } }];
      if (turn === 2) return [{ name: "ask_user", input: { kind: "login", question: "Adding to the cart needs your account." } }];
      return done(/1 item: Veg Wrap/.test(all) ? "added" : "not added", /1 item: Veg Wrap/.test(all));
    });
    const r = await agentFor(p, client, {
      onIntervention: async (req: InterventionRequest) => {
        asked.push(req);
        return asked.length === 1 ? { status: "code_login", identifier: "9876543210", channel: "sms" } : { status: "code", code: site.code };
      },
    }).run("add a veg wrap to my cart");
    // Signed out first (the location, the menu), the sign-in only at the cart, and the cart reached after it.
    const at = (l: string) => log.indexOf(l);
    expect(at("POST /loc")).toBeGreaterThanOrEqual(0);
    expect(at("POST /loc")).toBeLessThan(at("GET /login"));
    expect(at("GET /menu")).toBeLessThan(at("GET /login"));
    expect(site.sends).toBe(1);
    expect(log.lastIndexOf("GET /cart")).toBeGreaterThan(at("POST /verify"));
    expect(r.success).toBe(true);
    await p.close();
  }, 120_000);

  it("a placeholder that stands for nothing here is never typed into a field", async () => {
    reset();
    const p = await browser.newPage();
    await p.navigate(`${origin}/elogin`);
    const { client, seen } = scripted((s, turn) => (turn === 0 ? [{ name: "type", input: { ref: lastRef(s, /type="email"/), text: "{{othershop.test.username}}" } }] : done("refused", false)));
    await agentFor(p, client).run("sign in");
    expect(seen[1]).toMatch(/Not typed: \{\{othershop\.test\.username\}\} stands for nothing on 127\.0\.0\.1/);
    expect(await p.main.evaluate<string>("document.querySelector('#e').value")).toBe("");
    await p.close();
  }, 60_000);

  it("a take-control hand-off reaches the person as one (never sorted into a text question); Done is checked on the page, and can't-do-it carries its reason", async () => {
    reset();
    const p = await browser.newPage();
    await p.navigate(`${origin}/form`);
    const asked: InterventionRequest[] = [];
    let sorted = 0;
    const { client, seen } = scripted((_s, turn) =>
      turn === 0 ? [{ name: "ask_user", input: { kind: "control", question: "Please tick 'I agree to the terms' and press Agree yourself, as you asked." } }] : turn === 1 ? [{ name: "ask_user", input: { kind: "control", question: "Please upload your certificate on this page." } }] : done("agreed"),
    );
    await agentFor(p, client, {
      sortQuestion: async () => ((sorted += 1), "page"),
      onIntervention: async (req: InterventionRequest) => {
        asked.push(req);
        if (asked.length === 1) {
          // The person does it in the live view.
          await p.main.evaluate("(() => { document.querySelector('input[name=ok]').checked = true; document.querySelector('form').submit(); })()");
          return { status: "done" };
        }
        return { status: "cancel", reason: "I don't have the certificate with me" };
      },
    }).run("register as a supplier; give me control to click Agree");
    expect(sorted).toBe(0);
    expect(asked.map((a) => a.control?.instructions)).toEqual(["Please tick 'I agree to the terms' and press Agree yourself, as you asked.", "Please upload your certificate on this page."]);
    expect(seen[1]).toMatch(/The person says they did it .*Check on the page below that it is done/);
    expect(seen[1]).toMatch(/Thanks: terms agreed/);
    expect(seen[2]).toMatch(/The person could not do it: "I don't have the certificate with me"/);
    await p.close();
  }, 120_000);

  it("wait waits: the whole time on a page that does not change, and only until it changes on one that does", async () => {
    const p = await browser.newPage();
    await p.navigate(`${origin}/idle`);
    const idle = scripted((_s, turn) => (turn === 0 ? [{ name: "wait", input: { seconds: 3 } }] : done("waited")));
    const t0 = Date.now();
    await agentFor(p, idle.client).run("wait for the person");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(2_900);
    expect(idle.seen[1]).toMatch(/Waited 3\.\d s; the page did not change/);
    await p.navigate(`${origin}/late`);
    const late = scripted((_s, turn) => (turn === 0 ? [{ name: "wait", input: { seconds: 20 } }] : done("waited")));
    const t1 = Date.now();
    await agentFor(p, late.client).run("wait for the person");
    expect(Date.now() - t1).toBeLessThan(10_000);
    expect(late.seen[1]).toMatch(/The page changed after \d+\.\d s/);
    // A page with controls is waited on the same way: the whole time, said so.
    await p.navigate(`${origin}/still`);
    const still = scripted((_s, turn) => (turn === 0 ? [{ name: "wait", input: { seconds: 2 } }] : done("waited")));
    const t2 = Date.now();
    await agentFor(p, still.client).run("wait for the person");
    expect(Date.now() - t2).toBeGreaterThanOrEqual(1_900);
    expect(still.seen[1]).toMatch(/Waited 2\.\d s; the page did not change/);
    // Results in parts: the wait ends once the rest has come, not at the first change while it is on its way.
    await p.navigate(`${origin}/parts`);
    const parts = scripted((_s, turn) => (turn === 0 ? [{ name: "wait", input: { seconds: 10 } }] : done("waited")));
    const t3 = Date.now();
    await agentFor(p, parts.client).run("wait for the results");
    expect(Date.now() - t3).toBeLessThan(8_000);
    expect(parts.seen[1]).toMatch(/The page changed after \d+\.\d s/);
    expect(parts.seen[1]).toContain("Second result");
    await p.close();
  }, 120_000);
});
