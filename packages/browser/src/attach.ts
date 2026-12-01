// Finding a browser the person already runs, to attach to it (connect) instead of launching one: their own profile,
// with its sign-ins, cookies and extensions.
//
// A Chromium browser whose remote debugging server is on writes the server's address to `DevToolsActivePort` in its
// user data directory (the port on the first line, the browser endpoint's path on the second). Chrome 144 and later
// turn that server on for the everyday profile from chrome://inspect/#remote-debugging (and ask the person to allow
// each client that connects); `--remote-debugging-port` is refused on the default profile since Chrome 136, so that
// flag needs a profile directory of its own (`--user-data-dir`).
//
// What PILOTFISH_CONNECT (the open MCP) or any caller may name:
//   - a browser by name (chrome, chrome-beta, chrome-dev, chrome-canary, chromium, edge, brave) or "auto" (the first
//     one of them found with its debugging server answering), read from its user data directory on this machine;
//   - a user data directory (an absolute path), read the same way;
//   - a debugging address: ws(s)://… as it is, or http(s)://host:port, host:port or a bare port, asked for its
//     browser endpoint at /json/version.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { connect as tcpConnect } from "node:net";

export const BROWSER_NAMES = ["chrome", "chrome-beta", "chrome-dev", "chrome-canary", "chromium", "edge", "brave"] as const;
export type BrowserName = (typeof BROWSER_NAMES)[number];

/** "auto" tries these in turn: the everyday browsers first. */
const AUTO_ORDER: readonly BrowserName[] = ["chrome", "edge", "brave", "chromium", "chrome-beta", "chrome-dev", "chrome-canary"];

const LABEL: Record<BrowserName, string> = {
  chrome: "Google Chrome",
  "chrome-beta": "Chrome Beta",
  "chrome-dev": "Chrome Dev",
  "chrome-canary": "Chrome Canary",
  chromium: "Chromium",
  edge: "Microsoft Edge",
  brave: "Brave",
};

/** The scheme each browser's own pages use (its inspect page is <scheme>://inspect). */
const SCHEME: Record<BrowserName, string> = { chrome: "chrome", "chrome-beta": "chrome", "chrome-dev": "chrome", "chrome-canary": "chrome", chromium: "chrome", edge: "edge", brave: "brave" };

/** The page where a person turns the browser's remote debugging on (Chromium 144 and later). */
export function inspectPage(name: BrowserName): string {
  return `${SCHEME[name]}://inspect/#remote-debugging`;
}

export function browserLabel(name: BrowserName): string {
  return LABEL[name];
}

export interface PlatformEnv {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  home?: string;
}

/** Where the browser keeps its user data on this platform (its default profile's parent); null where it has none. */
export function userDataDir(name: BrowserName, o: PlatformEnv = {}): string | null {
  const platform = o.platform ?? process.platform;
  const env = o.env ?? process.env;
  const home = o.home ?? homedir();
  const p = platform === "win32" ? (...s: string[]) => [env["LOCALAPPDATA"] ?? join(home, "AppData", "Local"), ...s].join("\\") : (...s: string[]) => join(...s);
  if (platform === "win32") {
    const dirs: Record<BrowserName, string> = {
      chrome: p("Google", "Chrome", "User Data"),
      "chrome-beta": p("Google", "Chrome Beta", "User Data"),
      "chrome-dev": p("Google", "Chrome Dev", "User Data"),
      "chrome-canary": p("Google", "Chrome SxS", "User Data"),
      chromium: p("Chromium", "User Data"),
      edge: p("Microsoft", "Edge", "User Data"),
      brave: p("BraveSoftware", "Brave-Browser", "User Data"),
    };
    return dirs[name];
  }
  if (platform === "darwin") {
    const support = join(home, "Library", "Application Support");
    const dirs: Record<BrowserName, string> = {
      chrome: join(support, "Google", "Chrome"),
      "chrome-beta": join(support, "Google", "Chrome Beta"),
      "chrome-dev": join(support, "Google", "Chrome Dev"),
      "chrome-canary": join(support, "Google", "Chrome Canary"),
      chromium: join(support, "Chromium"),
      edge: join(support, "Microsoft Edge"),
      brave: join(support, "BraveSoftware", "Brave-Browser"),
    };
    return dirs[name];
  }
  const config = env["XDG_CONFIG_HOME"]?.trim() || join(home, ".config");
  const dirs: Record<BrowserName, string | null> = {
    chrome: join(config, "google-chrome"),
    "chrome-beta": join(config, "google-chrome-beta"),
    "chrome-dev": join(config, "google-chrome-unstable"),
    "chrome-canary": null,
    chromium: join(config, "chromium"),
    edge: join(config, "microsoft-edge"),
    brave: join(config, "BraveSoftware", "Brave-Browser"),
  };
  return dirs[name];
}

/** The debugging server's port and browser path from a DevToolsActivePort file's text; null when it is not one. */
export function parseDevToolsActivePort(text: string): { port: number; path: string } | null {
  const [portLine, pathLine] = text.split(/\r?\n/).map((l) => l.trim());
  const port = Number(portLine);
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) return null;
  if (!pathLine || !/^\/devtools\/browser\/[\w-]+$/.test(pathLine)) return null;
  return { port, path: pathLine };
}

/** The address a user data directory's DevToolsActivePort file gives, or null (no file, or not one). */
export function devToolsActivePort(dir: string): { port: number; path: string } | null {
  try {
    return parseDevToolsActivePort(readFileSync(join(dir, "DevToolsActivePort"), "utf8"));
  } catch {
    return null;
  }
}

/** Whether something answers on 127.0.0.1:port (a file left by a browser that has since closed points at nothing). */
export function portOpen(port: number, host = "127.0.0.1", timeoutMs = 1_000): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = tcpConnect({ host, port });
    const done = (ok: boolean) => {
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
  });
}

export interface AttachTarget {
  /** The browser endpoint to connect to. */
  wsUrl: string;
  /** How to name it to a person: "Brave", "the browser at 127.0.0.1:9222". */
  label: string;
  /** For a named browser: where it is turned on (its inspect page). */
  inspect?: string;
}

export class AttachError extends Error {
  override readonly name: string = "AttachError";
}

/**
 * The browser is not reachable because its remote debugging is off (or it is not running): something only the person
 * can change. `steps` is what they do, in order; `label` names the browser ("Brave", "your browser").
 */
export class DebuggingOffError extends AttachError {
  override readonly name = "DebuggingOffError";
  constructor(
    readonly label: string,
    readonly steps: string[],
    lead: string,
  ) {
    super(`${lead} To let pilotfish work in it: ${steps.map((st, i) => `${i + 1}. ${st}`).join(" ")}`);
  }
}

/**
 * What a person does so pilotfish can attach to their browser, in order: open its inspect page, turn remote debugging
 * on, and click Allow when the browser asks (it asks each time pilotfish connects: once per session).
 */
export function attachSteps(name?: BrowserName): string[] {
  const label = name ? LABEL[name] : "your browser";
  const page = name ? inspectPage(name) : "chrome://inspect/#remote-debugging (edge://… in Edge, brave://… in Brave)";
  return [
    `Open ${label} (version 144 or later) and go to ${page}.`,
    "Turn remote debugging on there (it stays on until you turn it off).",
    `When ${label} asks whether to allow pilotfish to connect, click Allow (it asks once each time pilotfish starts working in it).`,
  ];
}

type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface ResolveOptions extends PlatformEnv {
  fetch?: Fetch;
  /** Whether a port answers (tests); default a TCP connect to 127.0.0.1. */
  portOpen?: (port: number) => Promise<boolean>;
}

/** A person's browser that was not found with its debugging server on: the steps that turn it on. */
function notOn(name: BrowserName): DebuggingOffError {
  return new DebuggingOffError(LABEL[name], attachSteps(name), `${LABEL[name]} is not running with remote debugging on.`);
}

/** A debugging address given as ws(s)://, http(s)://host:port, host:port or a bare port; null when `spec` is none of them. */
function addressOf(spec: string): { ws: string } | { http: string } | null {
  if (/^wss?:\/\//i.test(spec)) return { ws: spec };
  if (/^https?:\/\//i.test(spec)) return { http: spec.replace(/\/+$/, "") };
  if (/^\d{2,5}$/.test(spec)) return { http: `http://127.0.0.1:${spec}` };
  if (/^[\w.-]+:\d{2,5}$/.test(spec) || /^\[[\da-f:]+\]:\d{2,5}$/i.test(spec)) return { http: `http://${spec}` };
  return null;
}

/** Whether `spec` is a value PILOTFISH_CONNECT accepts (checked when the server starts; resolved on first use). */
export function attachSpecProblem(spec: string): string | null {
  const s = spec.trim();
  if (!s) return "is empty";
  if ((BROWSER_NAMES as readonly string[]).includes(s.toLowerCase()) || s.toLowerCase() === "auto") return null;
  if (addressOf(s)) return null;
  if (isAbsolute(s)) return null;
  return `must be a browser name (${BROWSER_NAMES.join(", ")}, or auto), a user data directory (an absolute path), or a debugging address (ws://…, http://host:port, host:port or a port)`;
}

/** The browser endpoint behind an http(s) debugging address, from its /json/version. */
async function endpointAt(http: string, f: Fetch): Promise<string> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 5_000);
  try {
    const r = await f(`${http}/json/version`, { signal: ctl.signal });
    if (!r.ok) throw new AttachError(`${http}/json/version answered HTTP ${r.status}`);
    const body = (await r.json()) as { webSocketDebuggerUrl?: unknown };
    if (typeof body.webSocketDebuggerUrl !== "string" || !/^wss?:\/\//.test(body.webSocketDebuggerUrl)) throw new AttachError(`${http}/json/version gave no browser endpoint (webSocketDebuggerUrl)`);
    return body.webSocketDebuggerUrl;
  } catch (e) {
    if (e instanceof AttachError) throw e;
    throw new AttachError(`Nothing answered at ${http} (${(e as Error).message}): is the browser running with --remote-debugging-port on that port?`);
  } finally {
    clearTimeout(timer);
  }
}

/** A user data directory's live endpoint, or null (no file, or a file its browser left behind). */
async function liveEndpoint(dir: string, open: (port: number) => Promise<boolean>): Promise<string | null> {
  const at = devToolsActivePort(dir);
  if (!at || !(await open(at.port))) return null;
  return `ws://127.0.0.1:${at.port}${at.path}`;
}

/** Where to connect for `spec` (see the file's head). Throws an AttachError that says what the person can do. */
export async function resolveAttachTarget(spec: string, o: ResolveOptions = {}): Promise<AttachTarget> {
  const s = spec.trim();
  const f: Fetch = o.fetch ?? ((url, init) => fetch(url, init));
  const open = o.portOpen ?? ((port: number) => portOpen(port));
  const address = addressOf(s);
  if (address) {
    if ("ws" in address) return { wsUrl: address.ws, label: `the browser at ${new URL(address.ws).host}` };
    return { wsUrl: await endpointAt(address.http, f), label: `the browser at ${new URL(address.http).host}` };
  }
  const lower = s.toLowerCase();
  if (lower === "auto") {
    for (const name of AUTO_ORDER) {
      const dir = userDataDir(name, o);
      const ws = dir ? await liveEndpoint(dir, open) : null;
      if (ws) return { wsUrl: ws, label: LABEL[name], inspect: inspectPage(name) };
    }
    throw new DebuggingOffError("your browser", attachSteps(), `No running browser with remote debugging on was found (looked for ${AUTO_ORDER.map((n) => LABEL[n]).join(", ")}).`);
  }
  if ((BROWSER_NAMES as readonly string[]).includes(lower)) {
    const name = lower as BrowserName;
    const dir = userDataDir(name, o);
    if (!dir) throw new AttachError(`${LABEL[name]} has no profile directory on this platform: set PILOTFISH_CONNECT to its user data directory or a debugging address.`);
    const ws = await liveEndpoint(dir, open);
    if (!ws) throw notOn(name);
    return { wsUrl: ws, label: LABEL[name], inspect: inspectPage(name) };
  }
  if (isAbsolute(s)) {
    // The user data directory, or a profile inside it (chrome://version's "Profile Path", …\User Data\Default).
    const ws = (await liveEndpoint(s, open)) ?? (await liveEndpoint(dirname(s), open));
    if (!ws) throw new DebuggingOffError("your browser", attachSteps(), `No browser with remote debugging on is running on the profile directory ${s} (no live DevToolsActivePort there or in the folder above it).`);
    return { wsUrl: ws, label: "your browser" };
  }
  throw new AttachError(`PILOTFISH_CONNECT ${attachSpecProblem(s) ?? "is not understood"}`);
}
