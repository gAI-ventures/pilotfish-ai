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
          // A box that refuses all but one value, with its own words (`say`), or only by marking the box (`mark`).
          case "/strict":
            if (body["who"] !== url.searchParams.get("ok")) return go(`/strict${url.search}${url.searchParams.has("bad") ? "" : "&bad=1"}`);
            newCode();
            return go("/verify");
          case "/cc":
            if (body["cc"] !== "+91" || body["mobile"] !== "9876543210") return go("/cc?bad=1");
            newCode();
            return go("/verify");
          case "/spw":
            site.signedIn = body["password"] === "hunter2";
            return go(site.signedIn ? "/home" : "/spw?bad=1");
          case "/id":
            return go(`/pass${url.search}`);
          case "/idotp":
            newCode();
            return go("/verify");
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
        case "/shop":
          return html(page("Shop", site.signedIn ? `<h1>Welcome back, Ada</h1>` : `<h1>Today's deals</h1><p>Kettle ₹899</p><p>Lamp ₹499</p><a href="/id">Hello, sign in</a>`));
        case "/acct":
          // A signed-out account page: its "sign in" and links that only name an account.
          return html(page("Your Account", `<a href="/id">Hello, sign in<br>Account &amp; Lists</a><h1>Your Account</h1><p><a href="/orders">Your Orders</a></p><p><a href="/security">Login &amp; security: edit login, name and mobile number</a></p><p><a href="/seller">Your seller account</a></p><p><a href="/close">Close your account</a></p>`));
        // Signed in everywhere but on the security page, which asks again.
        case "/me":
          return html(page("Shop", `<header><a href="/me">Hello, Ada</a></header><h1>Your account</h1><p>Member: Grace Hopper</p><a href="/me/security">Login and security</a>`));
        // Greets the account it remembers, signed out: the sign-in is still offered.
        case "/both":
          return html(page("Shop", `<header>Hello, Ada <a href="/login">Sign in</a></header><h1>Desks</h1>`));
        case "/me/security":
          return html(page("Sign in", `<h1>Sign in</h1><form method="post" action="/me/security"><label>Email <input name="email" type="email"></label><label>Password <input name="password" type="password"></label><button>Sign in</button></form>`));
        // The account remembered: a password box, a code instead of it, an approval on the phone, or on as a guest.
        case "/kept":
          return html(page("Sign in", `<h1>Sign in</h1><p>Ada<br>ada@example.com</p><form method="post" action="/pass"><label>Password <input name="password" type="password"></label><button>Sign in</button></form><a href="/kept/code">Sign in with a code</a> <a href="/kept/tap">Sign in with our app</a> <a href="/still">Continue as guest</a>`));
        case "/kept/code":
          newCode();
          return go("/verify?next=/me");
        case "/kept/tap":
          return html(page("Approve sign-in", `<h1>Check your phone</h1><p>We sent a notification to your phone. Tap Yes on it to sign in.</p><script>setInterval(() => fetch("/kept/tapped").then((r) => r.text()).then((t) => { if (t === "ok") location.href = "/me"; }), 300);</script>`));
        case "/kept/tapped":
          return void (res.writeHead(200, { "content-type": "text/plain" }), res.end(site.signedIn ? "ok" : "wait"));
        case "/puzzle":
          // A check after the sign-in: with ?login, beside the site's password form.
          return html(page("Just a moment", `<h1>One more step</h1><p>Move the piece into the gap.</p><canvas width="300" height="160" style="border:1px solid #888"></canvas>${url.searchParams.has("login") ? `<form method="post" action="/pass"><label for="u">Email</label><input id="u" name="who" type="email"><label for="p">Password</label><input id="p" name="password" type="password"><button>Sign in</button></form>` : ""}`));
        case "/pop":
          // The site's button opens its sign-in in a dialog on the same page.
          return html(page("Shop", `<h1>Deals</h1><button type="button" onclick="document.getElementById('d').hidden=false">Login / Sign up</button><a href="/partner">Partner login</a><div id="d" role="dialog" aria-modal="true" hidden><form method="post" action="/send"><label for="m">Mobile number</label><input id="m" name="mobile" type="tel" maxlength="10"><button>Get OTP</button></form></div>`));
        case "/chooser":
          return html(page("Portal", `<h1>Portal</h1><a href="/id">Partner login</a><p><a href="/id">Employee login</a></p><p><a href="/close">Close your account</a></p>`));
        case "/menu-only":
          return html(page("Shop", site.signedIn ? `<h1>Welcome back, Ada</h1>` : `<h1>Today's deals</h1><p>Kettle ₹899</p><a href="/id">Your things</a>`));
        case "/id":
          // One box for the phone number, email or username; the next page wants a password (and, with no ?plain, offers a code).
          return html(page("Sign in", `<h1>Sign in</h1><form method="post" action="/id${url.search}"><label for="i">Enter mobile number or email</label><input id="i" name="who" type="text"><button>Continue</button></form>`));
        case "/strict": {
          const bad = url.searchParams.has("bad");
          const say = url.searchParams.get("say");
          return html(page("Sign in", `<h1>Sign in</h1><p>Need help? Enter a valid number or email to get a code.</p><form method="post" action="/strict${url.search.replace(/"/g, "")}">${bad && say ? `<p role="alert">${say}</p>` : ""}<label for="i">${url.searchParams.get("label")}</label><input id="i" name="who" type="${url.searchParams.get("type") ?? "text"}"${bad && !say ? ` aria-invalid="true"` : ""}><button>Continue</button></form>`));
        }
        case "/cc":
          // Set to another country's code; the box takes the national number alone.
          return html(page("Sign in", `<h1>Sign in</h1>${url.searchParams.has("bad") ? "<p>Invalid mobile number</p>" : ""}<form method="post" action="/cc"><select name="cc" aria-label="Country code"><option value="+91">India (+91)</option><option value="+1" selected>United States (+1)</option><option value="+44">United Kingdom (+44)</option></select><label for="m">Mobile number</label><input id="m" name="mobile" type="tel" maxlength="10"><button>Get OTP</button></form>`));
        case "/spw":
          return html(page("Sign in", `<h1>Sign in</h1>${url.searchParams.has("bad") ? "<p>Incorrect password. Try again.</p>" : ""}<form method="post" action="/spw"><label for="u">Email</label><input id="u" name="user" type="email" autocomplete="username"><label for="p">Password</label><input id="p" name="password" type="password"><button>Sign in</button></form>`));
        case "/pass":
          return html(page("Sign in", `<h1>Sign in</h1><form method="post" action="/pw"><label for="p">Password</label><input id="p" name="password" type="password"><button>Sign in</button></form><p><a href="/pw">Forgot password?</a></p>${url.searchParams.has("plain") ? "" : `<form method="post" action="/idotp"><button>Get an OTP on your phone</button></form>`}`));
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
    const { client } = scripted((seen, turn, all) => (turn === 0 || /Not asked yet: this sign-in page takes only an email address/.test(seen) ? [{ name: "ask_user", input: { kind: "login", question: "The account page needs you signed in." } }] : done(/Welcome back, Ada/.test(all) ? "signed in" : "not signed in", /Welcome back, Ada/.test(all))));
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
    expect(asked[1]!.message).toMatch(/asks for an email address, not the phone number (?:you gave|given before)/);
    // The phone never went into the email field; the email did, once.
    expect(posts.filter((x) => x.path === "/esend").map((x) => x.body["email"])).toEqual(["ada@example.com"]);
    expect(r.success).toBe(true);
    await p.close();
  }, 120_000);

  /** The person answers what is asked: the box's number, a code, or a password; every request is kept. */
  const person = (asked: InterventionRequest[], id: { identifier: string; channel: "sms" | "email"; username?: true } = { identifier: "9876543210", channel: "sms" }) => ({
    onIntervention: async (req: InterventionRequest) => {
      asked.push(req);
      if (req.category !== "login") return { status: "code" as const, code: site.code };
      if (req.signIn?.ways.includes("password")) return { status: "credentials" as const, username: id.identifier, password: "hunter2" };
      return { status: "code_login" as const, ...id, firstStep: true as const };
    },
  });

  // 29 Dec, a real run: the number asked as a plain question (its card titled with the call's own markup), asked again on
  // the sign-in form beside a password the page did not ask for, then the password, where the page offered a code.
  // 30 Dec, a real run: asked on a signed-out account page, the card asked how the person signs in and offered that
  // page's links ("Close your account"); told the way, the model asked again on the same page.
  for (const c of [
    { name: "a signed-out account page", at: "/acct", ways: ["identifier_first"], sent: "/id" },
    { name: "a button that opens a dialog", at: "/pop", ways: ["phone_code"], sent: "/send" },
  ])
    it(`the login asked before the sign-in is open: the harness opens it and the person is asked once, for what it takes (${c.name})`, async () => {
      reset();
      const p = await browser.newPage();
      await p.navigate(`${origin}${c.at}`);
      const asked: InterventionRequest[] = [];
      const { client } = scripted((_s, turn, all) => (/Welcome back, Ada/.test(all) ? done("signed in") : turn < 2 ? [{ name: "ask_user", input: { kind: "login", question: "I need your account to read the name on it." } }] : done("not signed in", false)));
      const r = await agentFor(p, client, person(asked)).run("tell me the name on my account");
      expect(asked[0]!.signIn?.ways).toEqual(c.ways);
      expect(asked.map((a) => a.category === "login")).toEqual([true, false]);
      expect(posts.filter((x) => x.path === c.sent).length).toBe(1);
      expect(r.success).toBe(true);
      await p.close();
    }, 120_000);

  // 30 Dec, a real run: an "I am human" box was put to the person as an email and password form.
  for (const c of [
    { name: "nothing to type: the browser only", at: "/puzzle", login: undefined },
    { name: "beside a password form: the login too", at: "/puzzle?login=1", login: true },
  ])
    it(`a check asks for a login only where its page has the form (${c.name})`, async () => {
      reset();
      const p = await browser.newPage();
      await p.navigate(`${origin}${c.at}`);
      const asked: InterventionRequest[] = [];
      const { client } = scripted((_s, turn) => (turn === 0 ? [{ name: "ask_user", input: { kind: "check", question: "The site shows a piece to move into a gap before it goes on." } }] : done("asked", false)));
      await agentFor(p, client, { onIntervention: async (req: InterventionRequest) => (asked.push(req), { status: "done" as const }) }).run("read the name on my account");
      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatchObject({ category: "captcha", needs: "solve_in_live_view" });
      expect(asked[0]!.acceptsCredentials).toBe(c.login);
      expect(/sign in there/.test(asked[0]!.message)).toBe(!!c.login);
      await p.close();
    }, 60_000);

  it("one page asking a signed-in person to sign in again is not a lost session: the model is told once, and asks only if the task needs that page", async () => {
    for (const greeted of [true, false]) {
      reset();
      const p = await browser.newPage();
      const asked: InterventionRequest[] = [];
      const events: Array<{ handled: string; stillSignedIn?: boolean }> = [];
      const go = (path: string) => [{ name: "navigate", input: { url: `${origin}${path}` } }];
      const { client, seen } = scripted((_s, turn) => (turn === 0 ? go(greeted ? "/me" : "/puzzle") : turn === 1 ? go("/me/security") : turn === 2 ? go(greeted ? "/me" : "/puzzle") : turn === 3 ? go("/me/security") : done("Ada in the header, Grace Hopper on the account page")));
      const r = await agentFor(p, client, {
        onIntervention: async (req: InterventionRequest) => (asked.push(req), { status: "cancel" as const }),
        onStep: (e: { type: string; category?: string; handled?: string; stillSignedIn?: boolean }) => void (e.type === "interruption" && e.category === "login" && events.push(e as never)),
      } as never).run("tell me the name on my account");
      expect(r.success).toBe(true);
      expect(asked).toEqual([]);
      const again = seen.filter((s) => /asks to sign in again for this page, but its other pages in this run showed the person signed in \("Hello, Ada"\)/.test(s));
      expect(again).toHaveLength(greeted ? 1 : 0);
      expect(events.filter((e) => e.stillSignedIn)).toHaveLength(greeted ? 1 : 0);
      // Met again: the usual sign-in note.
      expect(events.at(-1)).toMatchObject({ handled: "left_to_model" });
      expect(events.at(-1)!.stillSignedIn).toBeUndefined();
      await p.close();
    }
  }, 90_000);

  it("signing in on the one page that asks again: the system goes back to the signed-in page once, asks nobody; opened again, it asks", async () => {
    const go = (path: string) => [{ name: "navigate", input: { url: `${origin}${path}` } }];
    const ask = [{ name: "ask_user", input: { kind: "login", question: "Please sign in." } }];
    const starts: Array<[string, (s: string) => Array<{ name: string; input: Record<string, unknown> }>, boolean]> = [
      ["asks the person", () => ask, true],
      ["presses its button", (s) => [{ name: "click", input: { ref: lastRef(s, /button.*Sign in/) } }], true],
      ["types a saved login", (s) => [{ name: "type", input: { ref: lastRef(s, /input.*Email|Email.*input|textbox.*Email/), text: "{{acct_user}}" } }], true],
      ["asks something else", () => [{ name: "ask_user", input: { kind: "question", question: "Which of the two shops do you mean?" } }], false],
    ];
    for (const [what, act, held] of starts) {
      reset();
      const p = await browser.newPage();
      const asked: string[] = [];
      const urls: string[] = [];
      const { client, seen } = scripted((s, turn) => (urls.push(p.url), turn === 0 ? go("/me") : turn === 1 ? go("/me/security") : turn === 2 ? act(s) : turn === 3 && held ? go("/me/security") : turn === 4 && held ? ask : done("Ada")));
      await agentFor(p, client, {
        secrets: { acct_user: { value: "ada@example.com", allowedHosts: ["127.0.0.1"] } },
        onIntervention: async (req: InterventionRequest) => (asked.push(`${req.category} ${urls.length}`), { status: "cancel" as const }),
      }).run("tell me the name on my account");
      expect(seen.filter((s) => /Not done, and nobody was asked/.test(s)).length > 0, what).toBe(held);
      if (held) {
        expect(urls[3], what).toBe(`${origin}/me`);
        // Opened again on purpose: the sign-in goes ahead, asked once and only then.
        expect(asked, what).toEqual(["login 5"]);
      }
      await p.close();
    }
  }, 120_000);

  it("giving up because the one page asks again: sent there once; a finished answer, or no way to sign in, is taken as it is", async () => {
    const give = (success: boolean) => [{ name: "done", input: { success, result: "That page asks to sign in." } }];
    for (const [success, person, sent] of [[false, true, true], [true, true, false], [false, false, false]] as const) {
      reset();
      const p = await browser.newPage();
      const { client, seen } = scripted((_s, turn) => (turn < 2 ? [{ name: "navigate", input: { url: `${origin}${["/me", "/me/security"][turn]}` } }] : give(success)));
      const r = await agentFor(p, client, person ? { onIntervention: async () => ({ status: "cancel" as const }) } : {}).run("tell me the name on my account");
      expect(r.success).toBe(success);
      expect(seen.filter((s) => /asked to sign in again and was left/.test(s)).length, `${success} ${person}`).toBe(sent ? 1 : 0);
      await p.close();
    }
  }, 90_000);

  for (const [way, link, counts] of [
    ["the code alone", /Sign in with a code/, true],
    ["an approval on the phone", /Sign in with our app/, true],
    ["a guest path past the form", /Continue as guest/, false],
  ] as const)
    it(`a site that remembers the account, with a saved login never typed: ${way} ${counts ? "finishes the sign-in, told once" : "is no sign-in"}`, async () => {
      reset();
      const p = await browser.newPage();
      const signedIn: Array<{ site: string; by: string; password?: true }> = [];
      const greeted: string[] = [];
      const { client } = scripted((s, turn) => (turn === 0 ? [{ name: "navigate", input: { url: `${origin}/kept` } }] : turn === 1 ? [{ name: "click", input: { ref: lastRef(s, link) } }] : done("read")));
      const r = await agentFor(p, client, {
        secrets: { acct_user: { value: "ada@example.com", allowedHosts: ["127.0.0.1"] } },
        onIntervention: async (req: InterventionRequest) => (req.category === "otp" ? { status: "code" as const, code: site.code } : ((site.signedIn = true), { status: "done" as const })),
        onSignedIn: (e: { site: string; by: string; password?: true }) => void signedIn.push({ site: e.site, by: e.by, ...(e.password ? { password: e.password } : {}) }),
        onGreeted: (e: { site: string }) => void greeted.push(e.site),
      }).run("read my name on the shop");
      expect(r.success).toBe(true);
      expect(signedIn).toEqual(counts ? [{ site: "127.0.0.1", by: "saved" }] : []);
      // The greeting after a sign-in is that sign-in's own.
      expect(greeted).toEqual([]);
      await p.close();
    }, 90_000);

  it("a page that greets the person is told to the host once a site; not one that also offers signing in", async () => {
    for (const [paths, times] of [[["/me", "/still", "/me"], 1], [["/both", "/me"], 1], [["/both"], 0], [["/acct"], 0]] as const) {
      reset();
      const p = await browser.newPage();
      const greeted: string[] = [];
      const { client } = scripted((_s, turn) => (paths[turn] ? [{ name: "navigate", input: { url: `${origin}${paths[turn]}` } }] : done("read")));
      await agentFor(p, client, { onGreeted: (e: { site: string }) => void greeted.push(e.site) }).run("read my name on the shop");
      expect(greeted, paths.join(" ")).toEqual(Array(times).fill("127.0.0.1"));
      await p.close();
    }
  }, 90_000);

  it("a page with only other people's sign-ins: none is pressed, and only those are offered", async () => {
    reset();
    const p = await browser.newPage();
    await p.navigate(`${origin}/chooser`);
    const asked: InterventionRequest[] = [];
    const { client } = scripted((_s, turn) => (turn === 0 ? [{ name: "ask_user", input: { kind: "login", question: "The portal needs you signed in." } }] : done("asked", false)));
    await agentFor(p, client, { onIntervention: async (req: InterventionRequest) => (asked.push(req), { status: "how" as const, text: "Partner login" }) }).run("open the portal");
    expect(asked[0]!.signIn).toMatchObject({ ways: [], choices: ["Partner login", "Employee login"] });
    expect(log.filter((l) => l !== "GET /favicon.ico")).toEqual(["GET /chooser"]);
    await p.close();
  }, 60_000);

  it("the number asked where the page shows no way to sign in: the model is sent to open it first", async () => {
    reset();
    const p = await browser.newPage();
    await p.navigate(`${origin}/menu-only`);
    const { client, seen } = scripted((_s, turn) => (turn === 0 ? [{ name: "ask_user", input: { question: "Which mobile number should I use to sign in?" } }] : done("not signed in", false)));
    const plain: string[] = [];
    await agentFor(p, client, { ...person([]), askUser: async (q: string) => (plain.push(q), "9876543210") }).run("show my past orders");
    expect(seen[1]).toMatch(/Not asked yet: this page shows no sign-in form/);
    expect(plain).toEqual([]);
    await p.close();
  }, 60_000);

  it("the number asked before any sign-in page: the page is opened first, its one box is asked once, and the page's code is taken over its password", async () => {
    reset();
    const p = await browser.newPage();
    await p.navigate(`${origin}/shop`);
    const asked: InterventionRequest[] = [];
    const plain: string[] = [];
    const ask: Turn = [{ name: "ask_user", input: { question: '<parameter name="questions">[{"question":"Which mobile number should I use to sign in? The site will text a code to it, and you will need to give me that code next."}]' } }];
    const { client, seen } = scripted((_s, turn, all) => (/Welcome back, Ada/.test(all) ? done("signed in") : turn === 0 ? ask : done("not signed in", false)));
    const r = await agentFor(p, client, { ...person(asked), askUser: async (q: string) => (plain.push(q), "9876543210") }).run("show my past orders");
    expect(plain).toEqual([]);
    expect(asked.map((a) => a.category === "login")).toEqual([true, false]);
    expect(asked[0]!.signIn).toMatchObject({ ways: ["identifier_first"], takes: "email_or_phone" });
    expect(posts.filter((x) => x.path === "/id").map((x) => x.body["who"])).toEqual(["9876543210"]);
    expect(site.sends).toBe(1);
    expect(posts.some((x) => x.path === "/pw")).toBe(false);
    expect(seen.join("\n")).not.toContain("9876543210");
    expect(r.success).toBe(true);
    await p.close();
  }, 120_000);

  for (const c of [
    { name: "with no code on offer: the password alone is asked, for the number given", at: "/id?plain=1", task: "show my past orders", id: { identifier: "9876543210", channel: "sms" as const } },
    { name: "when their words chose the password: the code is left alone", at: "/id", task: "show my past orders, I will sign in with my password", id: { identifier: "9876543210", channel: "sms" as const } },
    { name: "with a username: it goes in alone, then the password is asked", at: "/id?plain=1", task: "show my past orders", id: { identifier: "ada_l", channel: "email" as const, username: true as const } },
  ])
    it(`a password page after the first box, ${c.name}`, async () => {
      reset();
      const p = await browser.newPage();
      await p.navigate(`${origin}${c.at}`);
      const asked: InterventionRequest[] = [];
      const { client, seen } = scripted((_s, turn, all) => {
        if (/Welcome back, Ada/.test(all)) return done("signed in");
        const pw = /\{\{([^}]*password[^}]*)\}\}/.exec(all)?.[1];
        if (pw) return [{ name: "type", input: { ref: lastRef(all, /type="password"/), text: `{{${pw}}}`, submit: true } }];
        return turn < 3 ? [{ name: "ask_user", input: { kind: "login", question: "Sign in to see the orders." } }] : done("not signed in", false);
      });
      const r = await agentFor(p, client, person(asked, c.id)).run(c.task);
      expect(asked.length).toBe(2);
      expect(asked[1]!.signIn?.ways).toContain("password");
      expect(asked[1]!.given).toBe(c.id.identifier);
      expect(posts.filter((x) => x.path === "/id").map((x) => x.body["who"])).toEqual([c.id.identifier]);
      expect(site.sends).toBe(0);
      expect(seen.join("\n")).not.toContain(c.id.identifier);
      expect(r.success).toBe(true);
      await p.close();
    }, 120_000);

  // 30 Dec, a real run: the site answered "Invalid mobile number", the same number was sent again, and the run gave up.
  for (const c of [
    { name: "a number, with the site's words", label: "Mobile number or email", say: "Invalid mobile number", bad: "9876500000", good: "+919876543210", kind: "phone number" },
    { name: "an email the site does not know", label: "Email", type: "email", say: "We cannot find an account with that email address", bad: "adaa@example.com", good: "ada@example.com", kind: "email" },
    { name: "a username", label: "Email, phone or username", say: "This user does not exist", bad: "adaa_l", good: "ada_l", kind: "username" },
    { name: "a number, the box only marked", label: "Mobile number or email", say: "", bad: "9876500000", good: "+919876543210", kind: "phone number" },
  ])
    it(`what the site refuses is asked again, never sent twice: ${c.name}`, async () => {
      reset();
      const p = await browser.newPage();
      await p.navigate(`${origin}/strict?${new URLSearchParams({ label: c.label, ok: c.good, ...(c.say ? { say: c.say } : {}), ...(c.type ? { type: c.type } : {}) })}`);
      const asked: InterventionRequest[] = [];
      const { client, seen } = scripted((_s, turn, all) => (/Welcome back, Ada/.test(all) ? done("signed in") : turn < 2 ? [{ name: "ask_user", input: { kind: "login", question: "Sign in to see the orders." } }] : done("not signed in", false)));
      const r = await agentFor(p, client, {
        onIntervention: async (req: InterventionRequest) => {
          asked.push(req);
          if (req.category !== "login") return { status: "code" as const, code: site.code };
          const identifier = asked.length === 1 ? c.bad : c.good;
          return { status: "code_login" as const, identifier, channel: /@/.test(identifier) ? ("email" as const) : ("sms" as const), firstStep: true as const, ...(c.kind === "username" ? { username: true as const } : {}) };
        },
      }).run("show my past orders");
      expect(asked.map((a) => a.category === "login")).toEqual([true, true, false]);
      expect(asked[1]!.message).toContain(`did not accept the ${c.kind} you gave`);
      if (c.say) expect(asked[1]!.message).toContain(c.say);
      expect(posts.filter((x) => x.path === "/strict").map((x) => x.body["who"])).toEqual([c.bad, c.good]);
      expect(seen.join("\n")).not.toContain(c.bad);
      expect(r.success).toBe(true);
      await p.close();
    }, 120_000);

  it("a page set to another country's code: the number's own is picked in its list, and only the national number typed", async () => {
    reset();
    const p = await browser.newPage();
    await p.navigate(`${origin}/cc`);
    const asked: InterventionRequest[] = [];
    const { client } = scripted((_s, turn, all) => (/Welcome back, Ada/.test(all) ? done("signed in") : turn < 2 ? [{ name: "ask_user", input: { kind: "login", question: "Sign in to see the orders." } }] : done("not signed in", false)));
    const r = await agentFor(p, client, person(asked, { identifier: "+919876543210", channel: "sms" })).run("show my past orders");
    expect(posts.filter((x) => x.path === "/cc").map((x) => x.body)).toEqual([{ cc: "+91", mobile: "9876543210" }]);
    expect(asked.length).toBe(2);
    expect(r.success).toBe(true);
    await p.close();
  }, 120_000);

  it("a wrong password the person gave: they are asked again with the site's words, and the second one signs in", async () => {
    reset();
    const p = await browser.newPage();
    await p.navigate(`${origin}/spw`);
    const asked: InterventionRequest[] = [];
    const { client } = scripted((s, turn, all) => {
      if (/Welcome back, Ada/.test(all)) return done("signed in");
      if (turn > 5) return done("not signed in", false);
      const names = [...all.matchAll(/\{\{([^}]*password[^}]*)\}\}/g)].map((m) => m[1]!);
      const typed = posts.filter((x) => x.path === "/spw").length;
      if (!names.length || (typed === 1 && asked.length === 1)) return [{ name: "ask_user", input: { kind: "login", question: "Sign in to see the orders." } }];
      return [{ name: "type", input: { ref: lastRef(all, /type="password"/), text: `{{${names.pop()}}}`, submit: true } }];
    });
    const r = await agentFor(p, client, {
      onIntervention: async (req: InterventionRequest) => (asked.push(req), { status: "credentials" as const, username: "ada@example.com", password: asked.length === 1 ? "hunter1" : "hunter2" }),
    }).run("show my past orders");
    expect(asked.length).toBe(2);
    expect(asked[1]!.message).toMatch(/did not accept the sign-in details you gave: "Incorrect password/);
    expect(posts.filter((x) => x.path === "/spw").map((x) => x.body["password"])).toEqual(["hunter1", "hunter2"]);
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
