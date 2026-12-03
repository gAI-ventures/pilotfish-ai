// The one browser an MCP server process drives: launched on first use, armed with the consent
// engine before any page loads, and acted on by the direct tools through one executor Agent.
//
// Open: the MCP client's own model reads the pages and decides every step. This package makes no
// model calls and needs no API key; the executor is given a stand-in client that refuses one.
//
// Plain and local: the browser starts fresh on this machine's own IP and keeps nothing after it
// closes (no site profiles, no saved logins); no proxy, bot-check handling or CAPTCHA solving.
//
// Or the person's own (PILOTFISH_CONNECT): a browser they already run, attached to over its debugging server, so
// pages open with their sign-ins. Its windows, tabs and settings stay theirs: pilotfish opens a window of its own,
// attaches only to the tabs it opens (and the tabs those open) or one the person's tab list names, never closes or
// changes another, and lets go of the browser instead of closing it.

import { AsyncLocalStorage } from "node:async_hooks";
import { connect, DebuggingOffError, launch, resolveAttachTarget, sleep, type AttachTarget, type Browser, type LaunchOptions, type Page } from "@pilotfish/browser";
import {
  Agent,
  DefaultPolicy,
  isPrivateHost,
  SecretBroker,
  TabManager,
  type ActionContext,
  type ActionPolicy,
  type ActOptions,
  type ActOutcome,
  type AgentOptions,
  type PolicyDecision,
  type ToolName,
} from "@pilotfish/agent";
import { attachInterrupts, type Interrupts } from "@pilotfish/interrupts";
import type { McpConfig } from "./config.js";
import { listUploads } from "./uploads.js";

/**
 * What Agent.obstacle() reports (kept structural): an obstacle, or a page that could not be verified (`unread`; `changed`
 * when a document change was seen while it was read), which is neither an obstacle nor a page that needs nobody.
 */
export type PageCheck = NonNullable<Awaited<ReturnType<Agent["obstacle"]>>>;
export type PageObstacle = Exclude<PageCheck, { unread: true }>;
export type PageUnread = Extract<PageCheck, { unread: true }>;

export interface SessionOptions {
  /** Extra launch options (tests pin a viewport, a Chromium path...). headless comes from the config. */
  launch?: Partial<LaunchOptions>;
  /** PILOTFISH_CONNECT: how long one call waits on the browser's Allow pop-up (default ATTACH_WAIT_MS; tests). */
  attachWaitMs?: number;
  /** PILOTFISH_CONNECT: how long the Allow request is held open across calls (default ALLOW_HOLD_MS; tests). */
  allowHoldMs?: number;
  /** PILOTFISH_CONNECT: how long a person asked to turn remote debugging on is waited for (default SETUP_WAIT_MS; tests). */
  setupWaitMs?: number;
}

/**
 * How long attaching to the person's browser may wait for the WebSocket: a browser whose debugging server was turned
 * on from its inspect page asks the person to allow each client, and holds the connection until they answer.
 */
export const ATTACH_WAIT_MS = 90_000;

/** After this long with the connection still waiting, the person is told to click Allow in the browser's pop-up. */
export const ALLOW_NOTICE_MS = 1_500;

/**
 * How long a request for the person's Allow is held open, across calls: the browser shows its pop-up for as long as the
 * request waits and drops it the moment the request is given up, so a call that gave up after its own wait would leave
 * nothing to click (1 Dec, live: the person read the agent's message, went to the browser, and the pop-up was gone; each
 * retry raised a new one with a new wait). The call returns; the request, and the pop-up, stay until answered or this.
 */
export const ALLOW_HOLD_MS = 600_000;

/** A wait as a person reads it: seconds under a minute, else whole minutes. */
function span(ms: number): string {
  return ms < 60_000 ? `${Math.max(1, Math.round(ms / 1_000))} s` : `${Math.round(ms / 60_000)} min`;
}

/**
 * The person's browser shows its "Allow remote debugging?" pop-up for pilotfish and has not been answered yet: a step
 * only they can take. Its message is a NEEDS A PERSON result; browser_resume (or any next call) takes up the same
 * request, so no new pop-up is raised.
 */
export class AllowPending extends Error {
  override readonly name = "AllowPending";
  constructor(who: string, holdMs: number) {
    super(
      `NEEDS A PERSON: ${who} is showing an "Allow remote debugging?" pop-up for pilotfish and is waiting for the user's answer. Tell the user to click Allow in it (not Cancel); it stays up for about ${span(holdMs)}. Then call browser_resume: it takes up this same request, with no new pop-up.`,
    );
  }
}

/** How long browser_close waits, in the person's browser, for pilotfish's closed tabs to be gone before it replies. */
const CLOSE_WAIT_MS = 3_000;

/** How long a person who said they turned remote debugging on (elicitation) is waited for before the steps are given back. */
export const SETUP_WAIT_MS = 180_000;

/**
 * The person's browser has remote debugging off, so nothing can attach: a step only they can take. Its message is a
 * NEEDS A PERSON result the client's model relays, with the steps in order; browser_resume waits for it.
 */
export class AttachSetupNeeded extends Error {
  override readonly name = "AttachSetupNeeded";
  constructor(off: DebuggingOffError) {
    super(
      [
        `NEEDS A PERSON: pilotfish works in the user's own ${off.label === "your browser" ? "browser" : off.label}, and it is not reachable: its remote debugging is off (or it is not running). Tell the user these steps, in order:`,
        ...off.steps.map((st, i) => `${i + 1}. ${st}`),
        "Then call browser_resume: it waits until the browser is reachable and carries on (the browser then asks the user to Allow pilotfish once).",
      ].join("\n"),
    );
  }
}

/** What a tool call lends the session for the person behind its client (each only when that client supports it). */
export interface CallChannel {
  /** A question with a free answer (policy confirmations). */
  asker?: (question: string) => Promise<string | null>;
  /** A line for the person while the call waits (a progress notification and a log message). */
  notify?: (message: string) => void;
  /** Ask the person to do a step outside the browser: true once they say it is done, false when they decline. */
  confirmDone?: (message: string, title: string) => Promise<boolean>;
}

/** At most this many of the person's own tabs are listed (browser_tabs). */
const PERSON_TABS_LISTED = 40;

/** One of the person's own tabs, as browser_tabs lists it: `u<n>` until it is worked in (it then gets a `t` id). */
export interface PersonTab {
  id: string;
  url: string;
  title: string;
}

/**
 * Whether pilotfish may list or work in one of the person's tabs at `url`: an http(s) page on a host the configured
 * list allows, and (unless private networks are allowed) not localhost or a private address. A public site by name is
 * always public here: only an address literal or a local name is private (1 Dec: an address check that read every
 * name as private left every site out of the person's tab list).
 */
export function mayWorkIn(url: string, config: Pick<McpConfig, "allowedHosts" | "allowPrivateNetwork">): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!config.allowPrivateNetwork && isPrivateHost(host)) return false;
  const allowed = config.allowedHosts;
  return !allowed.length || allowed.some((g) => g === host || (g.startsWith("*.") && (host === g.slice(2) || host.endsWith(g.slice(1)))));
}

/** What a model call through the executor's client fails with: none of the direct tools makes one. */
const NO_MODEL_CALLS = "pilotfish's open MCP makes no model calls: the MCP client's own model reads the page and decides the next step";

/**
 * The executor's client. Without one the Agent would build a model client from the environment; this one builds
 * nothing and refuses every call, so no API key is read and nothing is spent on one that happens to be set.
 */
const noModelClient = (): NonNullable<AgentOptions["client"]> => {
  const refuse = async (): Promise<never> => {
    throw new Error(NO_MODEL_CALLS);
  };
  return { messages: { create: refuse }, beta: { messages: { create: refuse } } } as unknown as NonNullable<AgentOptions["client"]>;
};

/**
 * A "confirm" needs a person. When the calling client cannot ask one (no elicitation), the action
 * is refused with that reason, instead of an agent reading the missing answer as the person's "no".
 */
class ConfirmThrough implements ActionPolicy {
  constructor(
    private readonly inner: ActionPolicy,
    private readonly canAsk: () => boolean,
  ) {}
  async check(ctx: ActionContext): Promise<PolicyDecision> {
    const d = await this.inner.check(ctx);
    if (d.kind !== "confirm" || this.canAsk()) return d;
    return { kind: "deny", reason: `${d.reason}. This needs a person's confirmation, and this MCP client cannot ask for one (no elicitation support)` };
  }
}

export class BrowserSession {
  private browser: Browser | null = null;
  private launching: Promise<Browser> | null = null;
  private interrupts: Interrupts | null = null;
  private tabs: TabManager | null = null;
  /** Executor for the direct tools, built on first use for the open browser. */
  private agent: Agent | null = null;
  /**
   * Output guard (18 Nov): how many scrubbed strings held a secret value in this server's life (every browser; it never
   * goes down). A tool call during which it rose is withheld whole (server.ts), whichever path printed the value.
   */
  secretOutputs = 0;
  /** The configured secrets, for the boundary scan while no browser (and so no executor) exists. */
  private configSecrets: SecretBroker | null = null;
  /** Direct tool calls run one at a time, in arrival order. */
  private queue: Promise<unknown> = Promise.resolve();
  /** The configured allowlist and private-network rule, for every tool. */
  private readonly policy: ActionPolicy;
  /**
   * browser_upload's files (PILOTFISH_UPLOAD_DIR), name → path: one object the executor holds by reference, refilled in
   * place from the folder before each upload (refreshUploads), so a file added while the browser is open is found.
   */
  private readonly uploads: Record<string, string> = {};
  /** A request's confirmation channel must not be overwritten by another connection. */
  private readonly callContext = new AsyncLocalStorage<CallChannel>();

  get asker(): ((question: string) => Promise<string | null>) | undefined {
    return this.callContext.getStore()?.asker;
  }

  /**
   * Serialize the complete MCP request, including all steps in a batch and its hand-off. `more`: the call's notices and
   * done-questions (a call inside a request keeps the request's when it gives none).
   */
  run<T>(asker: ((question: string) => Promise<string | null>) | undefined, task: () => Promise<T>, more: Omit<CallChannel, "asker"> = {}): Promise<T> {
    return this.enqueue(() => {
      const outer = this.callContext.getStore();
      return this.callContext.run({ asker, notify: more.notify ?? outer?.notify, confirmDone: more.confirmDone ?? outer?.confirmDone }, task);
    });
  }

  /** Tell the person behind the current call something while it waits (no-op when the client cannot show it). */
  private notify(message: string): void {
    try {
      this.callContext.getStore()?.notify?.(message);
    } catch {
      /* a notice is best effort */
    }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    // act/obstacle/close called inside a request already hold its place in the queue.
    if (this.callContext.getStore()) return task();
    const next = this.queue.then(task);
    this.queue = next.catch(() => undefined);
    return next;
  }

  constructor(
    readonly config: McpConfig,
    private readonly opts: SessionOptions = {},
  ) {
    this.policy = new DefaultPolicy({ allowedHosts: config.allowedHosts, allowPrivateNetwork: config.allowPrivateNetwork });
  }

  get launched(): boolean {
    return !!this.browser && !this.browser.closed;
  }

  /** Whether this server works in a browser the person runs (PILOTFISH_CONNECT), not one of its own. */
  get attached(): boolean {
    return !!this.config.connect;
  }

  /** How the attached browser is named to a person ("Brave"); "" before the first attach, or for a browser of our own. */
  browserLabel = "";
  /**
   * How many times this server connected to the person's browser: each one asked them to Allow it. browser_close keeps
   * the connection (one ask per session); only the person closing the browser, or the client going away, ends it.
   */
  attaches = 0;
  /** The person's tabs whose "Leave site?" is answered by staying (see adoptPersonTab). */
  private readonly guarded = new WeakSet<Page>();
  /** The request the person's browser holds for its Allow pop-up: it outlives the call that made it (see attachTo). */
  private pendingAttach: { spec: string; target: AttachTarget; done: Promise<Browser>; abort: AbortController; since: number } | null = null;
  /** How long the current call waits on the Allow pop-up when not the default (browser_resume: what is left of its wait). */
  private allowWaitMs: number | null = null;
  /** The person's tabs pilotfish was told to work in: never closed by it. */
  private readonly adopted = new Set<string>();
  /** The person's tabs as listed (`u<n>`), by target id: stable for the browser's life. */
  private readonly personIds = new Map<string, string>();

  /** The tab the agents work in, launching the browser on first use. */
  async page(): Promise<Page> {
    await this.ensure();
    await this.syncViewport();
    return this.tabs!.current;
  }

  get tabTable(): TabManager | null {
    return this.tabs;
  }

  private reopening: Promise<void> | null = null;

  private async ensure(): Promise<Browser> {
    if (this.browser && !this.browser.closed) {
      // The person closed pilotfish's window (every tab of ours) and kept their browser, or browser_close started over
      // in the same connection: a new window to work in, with no new Allow.
      if (this.attached && (!this.tabs || !this.tabs.pages().length)) {
        this.reopening ??= this.reopenWindow().finally(() => {
          this.reopening = null;
        });
        await this.reopening;
      }
      return this.browser;
    }
    this.launching ??= this.start().finally(() => {
      this.launching = null;
    });
    return this.launching;
  }

  private async start(): Promise<Browser> {
    const browser = this.config.connect ? await this.attachTo(this.config.connect) : await launch({ ...this.opts.launch, headless: this.config.headless });
    // Cookie banners are rejected by site rules before any model sees them, and ads and trackers
    // are blocked. Armed before the first navigation so every document gets it from its first byte
    // (in a person's browser, on pilotfish's own tabs only: nothing else is attached).
    this.interrupts = await attachInterrupts(browser, { consent: true, adblock: true }).catch(() => null);
    // The person's browser: a window of pilotfish's own, so their windows and tabs stay as they left them.
    let page: Page;
    try {
      page = this.config.connect ? await browser.newPage({ newWindow: true }) : (browser.allPages()[0] ?? (await browser.newPage()));
    } catch (e) {
      this.interrupts?.detach();
      this.interrupts = null;
      if (this.config.connect) await browser.disconnect().catch(() => undefined);
      else await browser.close().catch(() => undefined);
      throw e;
    }
    this.useTabs(page);
    this.browser = browser;
    browser.on("disconnected", () => {
      // The window was closed or the browser crashed: the next call starts a fresh one.
      if (this.browser !== browser) return;
      this.reset();
    });
    return browser;
  }

  /** The tab table for a first tab; in the person's browser, with their lent tabs let go of as pilotfish moves on. */
  private useTabs(page: Page): void {
    this.tabs = new TabManager(page);
    // A tab of the person's is ours only while pilotfish works in it, or in a tab it opened (a sign-in popup that
    // closes back into it): once pilotfish works elsewhere, it is theirs again.
    if (this.config.connect) this.tabs.onChange(() => void this.releaseLent());
  }

  /**
   * A fresh window of pilotfish's own in the attached browser, its tab the one the tools work in. After the person closed
   * pilotfish's window the executor and its guards stay (a password typed earlier is still guarded until browser_close);
   * after browser_close, a new tab table.
   */
  private async reopenWindow(): Promise<void> {
    const page = await this.browser!.newPage({ newWindow: true });
    if (!this.tabs) return this.useTabs(page);
    this.tabs.adopt(page);
    await this.tabs.switchTo(page);
  }

  /** Let go of every tab of the person's that is neither the current tab nor one it was opened from (see useTabs). */
  private async releaseLent(): Promise<void> {
    const table = this.tabs;
    if (!table || !this.browser) return;
    const open = table.pages();
    const keep = new Set<string>();
    for (let at: Page | undefined = table.current; at && !keep.has(at.targetId); at = open.find((p) => p.targetId === at!.openerId)) keep.add(at.targetId);
    for (const page of open) {
      if (keep.has(page.targetId) || !this.adopted.has(page.targetId)) continue;
      this.adopted.delete(page.targetId);
      await this.browser.release(page).catch(() => undefined);
    }
  }

  /**
   * Find the person's browser (PILOTFISH_CONNECT). Remote debugging off: a client that can ask is asked to have the
   * person turn it on, and the browser is waited for; otherwise (or when it does not come) the steps go back to the
   * client's model (AttachSetupNeeded) for browser_resume.
   */
  private async findBrowser(spec: string): Promise<AttachTarget> {
    try {
      return await resolveAttachTarget(spec);
    } catch (e) {
      if (!(e instanceof DebuggingOffError)) throw new Error(`Could not attach to your browser: ${(e as Error).message}`);
      const confirm = this.callContext.getStore()?.confirmDone;
      if (confirm) {
        const steps = e.steps.map((st, i) => `${i + 1}. ${st}`).join("\n");
        const done = await confirm(`pilotfish works in your own ${e.label === "your browser" ? "browser" : e.label}, and its remote debugging is off. Please:\n${steps}`, "I have turned remote debugging on").catch(() => false);
        if (done) {
          const found = await this.browserWhenReady(spec, this.opts.setupWaitMs ?? SETUP_WAIT_MS);
          if (found) return found;
        }
      }
      throw new AttachSetupNeeded(e);
    }
  }

  /** The person's browser once its remote debugging is on, looked for every second up to `ms`; null when it is not. */
  private async browserWhenReady(spec: string, ms: number): Promise<AttachTarget | null> {
    const until = Date.now() + ms;
    for (;;) {
      try {
        return await resolveAttachTarget(spec);
      } catch (e) {
        if (!(e instanceof DebuggingOffError)) throw new Error(`Could not attach to your browser: ${(e as Error).message}`);
        if (Date.now() >= until) return null;
        await sleep(1_000);
      }
    }
  }

  /**
   * Attach to the person's running browser (PILOTFISH_CONNECT), or throw what they can do about it. The browser asks its
   * person to Allow the connection and holds it until they answer: one request at a time, held across calls for up to
   * ALLOW_HOLD_MS, so its pop-up stays up while the agent tells the person; a call that waits its own time out throws
   * AllowPending and the next one takes up the same request.
   */
  private async attachTo(spec: string): Promise<Browser> {
    let pending = this.pendingAttach;
    if (!pending || pending.spec !== spec) {
      this.cancelPendingAttach();
      const target = await this.findBrowser(spec);
      const abort = new AbortController();
      const done = connect(target.wsUrl, { ownTabsOnly: true, connectTimeoutMs: this.opts.allowHoldMs ?? ALLOW_HOLD_MS, signal: abort.signal });
      const held = { spec, target, done, abort, since: Date.now() };
      // Answered while no call waits: an Allow keeps the connection for the next call; anything else ends the request.
      done.then(
        (b) => {
          if (this.pendingAttach !== held) void b.disconnect().catch(() => undefined);
        },
        () => {
          if (this.pendingAttach === held) this.pendingAttach = null;
        },
      );
      this.pendingAttach = pending = held;
    }
    const { target } = pending;
    this.browserLabel = target.label;
    const who = target.label.charAt(0).toUpperCase() + target.label.slice(1);
    const wait = this.allowWaitMs ?? this.opts.attachWaitMs ?? ATTACH_WAIT_MS;
    const hold = this.opts.allowHoldMs ?? ALLOW_HOLD_MS;
    // The browser holds the connection until its person answers its pop-up: say so while it waits.
    const shown = Date.now() - pending.since >= ALLOW_NOTICE_MS;
    const notice = setTimeout(() => this.notify(`${who} is ${shown ? "still showing its pop-up asking" : "asking"} whether to allow pilotfish to control it: click Allow in its pop-up.`), shown ? 0 : ALLOW_NOTICE_MS);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const browser = await Promise.race([pending.done, new Promise<null>((r) => (timer = setTimeout(() => r(null), wait)))]);
      // Not answered yet: the request stays, and with it the pop-up, for the next call.
      if (!browser) throw new AllowPending(who, Math.max(0, hold - (Date.now() - pending.since)));
      this.pendingAttach = null;
      // Allowed, then the browser closed before a call took it up: a new request.
      if (browser.closed) return this.attachTo(spec);
      this.attaches++;
      return browser;
    } catch (e) {
      if (e instanceof AllowPending) throw e;
      if (this.pendingAttach === pending) this.pendingAttach = null;
      const m = (e as Error).message;
      const again = `${target.inspect ? ` Remote debugging must stay on (${target.inspect}).` : ""} Ask the user to click Allow when ${target.label} asks, then call browser_resume (or this tool again).`;
      if (/timed out/i.test(m)) throw new Error(`Could not attach to ${target.label}: Allow was not chosen in its pop-up within ${span(hold)}, so it is gone.${again}`);
      if (/called off/i.test(m)) throw new Error(`Could not attach to ${target.label}: the request was called off.${again}`);
      throw new Error(`Could not attach to ${target.label}: it refused the connection (${m}): Cancel was chosen in its pop-up, or remote debugging was turned off.${again}`);
    } finally {
      clearTimeout(notice);
      clearTimeout(timer);
    }
  }

  /** Give up a request the person's browser holds for its Allow (its pop-up goes), or a connection allowed but not taken up. */
  private cancelPendingAttach(): void {
    const pending = this.pendingAttach;
    if (!pending) return;
    this.pendingAttach = null;
    pending.abort.abort();
    void pending.done.then(
      (b) => b.disconnect().catch(() => undefined),
      () => undefined,
    );
  }

  /**
   * browser_resume while no browser is attached (PILOTFISH_CONNECT): wait up to `ms` for the person's browser to be
   * reachable, then attach. Null once attached; else what is still in the way.
   */
  async attachWhenReady(ms: number): Promise<string | null> {
    return this.enqueue(async () => {
      if (!this.attached || this.launched) return null;
      const started = Date.now();
      const found = await this.browserWhenReady(this.config.connect!, ms).catch((e: unknown) => (e as Error).message);
      if (typeof found === "string") return found;
      if (!found) {
        try {
          await resolveAttachTarget(this.config.connect!);
        } catch (e) {
          if (e instanceof DebuggingOffError) return `${new AttachSetupNeeded(e).message.replace(/\nThen call browser_resume[^\n]*$/, "")}\nStill not reachable after ${Math.round(ms / 1_000)} s: call browser_resume again once the user has done it.`;
          return (e as Error).message;
        }
      }
      // The Allow pop-up waits as long as browser_resume was asked to.
      this.allowWaitMs = Math.max(1_000, ms - (Date.now() - started));
      try {
        await this.ensure();
        return null;
      } catch (e) {
        return (e as Error).message;
      } finally {
        this.allowWaitMs = null;
      }
    });
  }

  /**
   * The person's own tabs in the attached browser that pilotfish is not working in (a browser of its own: none): each
   * with a `u<n>` id browser_tabs' switch_to takes. Only http(s) pages the configured hosts allow, in the profile
   * pilotfish's window is in (never Incognito or another profile), each by its address without query or fragment
   * (which can hold tokens and codes) and its title.
   */
  async personTabs(): Promise<PersonTab[]> {
    return this.enqueue(async () => {
      if (!this.attached || !this.launched) return [];
      const { targetInfos } = await this.browser!.root.send("Target.getTargets");
      const out: PersonTab[] = [];
      for (const t of targetInfos) {
        if (!this.mayLend(t)) continue;
        let id = this.personIds.get(t.targetId);
        if (!id) this.personIds.set(t.targetId, (id = `u${this.personIds.size + 1}`));
        // The site only: a path, query or fragment can hold tokens and codes (a reset link, a document id). An untitled
        // page's title is its whole address: no title then.
        const title = t.title.replace(/\s+/g, " ").trim();
        out.push({ id, url: new URL(t.url).origin, title: !title || t.url.includes(title) ? "" : title.slice(0, 80) });
        if (out.length >= PERSON_TABS_LISTED) break;
      }
      return out;
    });
  }

  /** Whether a target is a tab of the person's that pilotfish may list and work in (see personTabs). */
  private mayLend(t: { type: string; targetId: string; url: string; browserContextId?: string }): boolean {
    if (t.type !== "page" || !this.mayWorkIn(t.url)) return false;
    const ours = this.tabs?.pages() ?? [];
    if (ours.some((p) => p.targetId === t.targetId)) return false;
    const profile = this.tabs?.current.targetInfo.browserContextId;
    return !profile || t.browserContextId === profile;
  }

  private mayWorkIn(url: string): boolean {
    return mayWorkIn(url, this.config);
  }

  /**
   * Work in one of the person's own tabs (a `u<n>` id from personTabs): attached, tracked with a `t` id, and never
   * closed by pilotfish. Returns that id, or null when no such tab is open (or it may not be worked in).
   */
  async adoptPersonTab(id: string): Promise<string | null> {
    return this.enqueue(async () => {
      await this.ensure();
      const targetId = [...this.personIds].find(([, v]) => v === id.trim().toLowerCase())?.[0];
      if (!targetId) return null;
      const { targetInfos } = await this.browser!.root.send("Target.getTargets");
      const info = targetInfos.find((t) => t.targetId === targetId);
      if (!info || !this.mayLend(info)) return null;
      const page = await this.browser!.adopt(targetId, { lent: true });
      this.adopted.add(targetId);
      const tabId = this.tabs!.adopt(page);
      // Never leave the person's own page for them: a "Leave site? Changes you made may not be saved" is answered by
      // staying (their unsaved work kept); every other dialog as on pilotfish's own tabs.
      if (!this.guarded.has(page)) {
        this.guarded.add(page);
        const answer = page.dialogHandler;
        page.dialogHandler = (d) => (d.type === "beforeunload" ? { accept: false } : answer ? answer(d) : { accept: d.type === "alert" });
      }
      return tabId;
    });
  }

  /** Whether a tab is one of the person's own that pilotfish was told to work in. */
  isPersonTab(page: Page): boolean {
    return this.adopted.has(page.targetId);
  }

  /**
   * The person's window is whatever size they left it: the browser's viewport (click bounds, the screenshot's line)
   * follows the current tab's, read before each action. A browser of our own keeps the size it was launched at.
   */
  private async syncViewport(): Promise<void> {
    if (!this.attached || !this.tabs) return;
    const m = await this.tabs.current.session.send("Page.getLayoutMetrics").catch(() => null);
    const v = m?.cssLayoutViewport;
    if (!v || v.clientWidth < 50 || v.clientHeight < 50) return;
    this.browser!.viewport.width = Math.round(v.clientWidth);
    this.browser!.viewport.height = Math.round(v.clientHeight);
  }

  private reset(): void {
    this.agent?.dispose();
    this.agent = null;
    this.tabs?.dispose();
    this.tabs = null;
    this.interrupts?.detach();
    this.interrupts = null;
    this.browser = null;
    this.adopted.clear();
    this.personIds.clear();
  }

  /** Whether a password was typed into a password field in this browser (browser_close starts a fresh one). */
  hasTypedPasswords(): boolean {
    return !!this.agent?.hasTypedPasswords();
  }

  /**
   * Whether `text`, as given, holds a recognized form of a secret value (configured, issued, retired or typed in this
   * browser): the server's final scan of every outgoing reply. No side effect.
   */
  holdsSecret(text: string): boolean {
    if (this.agent) return this.agent.holdsSecretOutput(text);
    this.configSecrets ??= new SecretBroker(this.config.secrets);
    return this.configSecrets.holdsSecret(text);
  }

  /** A reply's text through the session's scrubber (secrets and typed passwords); as it is before a browser exists. */
  scrubReply(text: string): string {
    return this.agent ? this.agent.scrubOutput(text) : text;
  }

  /** The upload folder's file names now, refilling the map the executor holds; none without PILOTFISH_UPLOAD_DIR. */
  refreshUploads(): string[] {
    for (const k of Object.keys(this.uploads)) delete this.uploads[k];
    if (this.config.uploadDir) Object.assign(this.uploads, listUploads(this.config.uploadDir));
    return Object.keys(this.uploads);
  }

  private executor(): Agent {
    this.agent ??= new Agent(this.tabs!.current, {
      tabs: this.tabs!,
      client: noModelClient(),
      secrets: this.config.secrets,
      // The channel is read at question time, so it follows whichever client is calling.
      policy: new ConfirmThrough(this.policy, () => !!this.asker),
      consent: this.interrupts?.consent ?? undefined,
      allowScreenshots: this.config.allowScreenshots,
      askUser: (q) => this.asker?.(q) ?? Promise.resolve(null),
      // What the orchestrator's own executor uses for model-free actions.
      fastSettle: true,
      // browser_query: the client's model reads just the values it needs (read-only JavaScript in a world of its
      // own, page writes blocked) instead of a whole page's text in its context (a store's results page ran to
      // ~20,000 characters of text, where the values needed were ~2,900).
      enableQuery: true,
      // The same elements and words in lighter markup (link targets as paths, no generated ids): 3-23% smaller
      // screens on the sites measured, nothing a reader acts on or quotes left out.
      compactSnapshots: true,
      roleTags: true,
      actionReceipts: true,
      // Any secret value in output withholds the reply whole; never a readable placeholder in its grammar.
      guardSecretOutput: true,
      onSecretOutput: () => {
        this.secretOutputs++;
      },
      autoDismiss: true,
      // A page that says it is still loading is shown once it has finished (up to 6 s): a model answered from Google
      // Flights' Cheapest tab while it read "Fetching results" and an interim price (4 Nov).
      awaitLoading: true,
      // An action returns the visible screen, with counts of what is above and below: the client's model reads every
      // result again on each later call, and three screens of a results page ran to 24,000 characters (4 Nov).
      actionSnapshotBand: 0,
      // Nor anything off it to the side (a sideways calendar printed about 330 day buttons for two months shown), nor a
      // tracker's empty frame (18 Nov).
      screenOnly: true,
      // A suggestion list whose options share a name says so while the pick is open (19 Nov: Booking's North Goa town).
      sameNameNotes: true,
      snapshotMoreHint: "browser_scroll for the next screen, browser_get_text for the page's text, or browser_snapshot (whole_page) for every element",
      // A page's WebMCP tools are listed with its snapshot, for browser_page_tool (enabled once a page offers one).
      pageToolCall: "browser_page_tool",
      // The page notes (still loading, nothing shown, a PDF, a canvas) name this server's tools, not the agent's.
      noteTools: { wait: "browser_wait", read: "browser_snapshot", text: "browser_get_text", screenshot: "browser_screenshot", pointer: null },
      // browser_upload: files from the upload folder, by name (the model never gives a path). The map is refilled before
      // each upload, so upload_file stays on even while the folder is empty.
      ...(this.config.uploadDir ? { files: this.uploads, enableUpload: true } : {}),
    });
    return this.agent;
  }

  /**
   * One tool through the executor pipeline (policy gate, ref check, hit test, settle, evidence,
   * secret scrubbing), without a model call. Calls are serialized.
   */
  async act(name: ToolName, input: Record<string, unknown>, o: ActOptions = {}): Promise<ActOutcome> {
    return this.enqueue(async () => {
      await this.ensure();
      await this.syncViewport();
      return this.executor().act(name, input, "", o);
    });
  }

  /**
   * What on the current page only a person can deal with (a sign-in, a code, a device approval, a CAPTCHA), or a
   * block nobody can (see Agent.obstacle); `unread` when the page could not be verified (a look that failed is one too:
   * never taken for a page that needs nobody); null when the page was read and needs nobody, or when no browser is
   * open. Serialized with the actions.
   */
  async obstacle(o: { fresh?: boolean } = {}): Promise<PageCheck | null> {
    return this.enqueue(async () => (this.launched ? this.executor().obstacle(o) : null)).catch((): PageUnread => ({ unread: true, changed: false, message: "Could not verify the page for a sign-in, a code or a bot check: the look at it failed.", host: "", url: "" }));
  }

  /**
   * Close the browser; the next tool call launches a fresh one. The person's own (PILOTFISH_CONNECT), on browser_close:
   * pilotfish's tabs are closed, any tab of theirs it worked in is let go of, and the connection stays (the browser asks
   * its person to Allow each new one), so the next call opens a new pilotfish window. `clientGone` (the client went away):
   * the browser is let go of, pilotfish's tabs left where the person can see what was done. Never closes their browser.
   */
  async close(o: { clientGone?: boolean } = {}): Promise<boolean> {
    // The client went away: a request still waiting for the person's Allow goes, and its pop-up with it.
    if (o.clientGone) this.cancelPendingAttach();
    return this.enqueue(async () => {
      const browser = this.browser ?? (this.launching ? await this.launching.catch(() => null) : null);
      if (!browser) return false;
      if (this.attached && o.clientGone) {
        this.reset();
        await browser.disconnect().catch(() => undefined);
        return true;
      }
      if (this.attached) {
        const open = this.tabs?.pages() ?? [];
        const lent = new Set(this.adopted);
        this.agent?.dispose();
        this.agent = null;
        this.tabs?.dispose();
        this.tabs = null;
        this.adopted.clear();
        this.personIds.clear();
        await Promise.all(open.map((p) => (lent.has(p.targetId) ? browser.release(p) : p.close()).catch(() => undefined)));
        // Chrome answers a close before the tab is gone (a moment later on a loaded machine): the reply says closed
        // once they are, within CLOSE_WAIT_MS.
        const closing = new Set(open.filter((p) => !lent.has(p.targetId)).map((p) => p.targetId));
        for (const until = Date.now() + CLOSE_WAIT_MS; closing.size && Date.now() < until; await sleep(100)) {
          const left = await browser.root.send("Target.getTargets").catch(() => null);
          if (!left) break;
          const ids = new Set(left.targetInfos.map((t) => t.targetId));
          for (const id of [...closing]) if (!ids.has(id)) closing.delete(id);
        }
        return true;
      }
      this.reset();
      await browser.close().catch(() => undefined);
      return true;
    });
  }
  }
