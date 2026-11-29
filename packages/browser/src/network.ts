// Per-session network activity tracker. Feeds the "settled" heuristic and the
// per-action evidence (how many requests an action triggered, and which write
// requests it caused). Network.enable is required on the session before
// constructing.

import { BlockList, isIP } from "node:net";
import type { CDPSession, Protocol } from "@pilotfish/cdp";
import { parse as parseDomain } from "tldts";

export interface NetworkStats {
  inflight: number;
  totalRequests: number;
  failed: number;
  lastActivityAt: number;
}

/** A state-changing request (POST/PUT/PATCH/DELETE, or a GraphQL mutation) seen on this session. */
export interface WriteRequest {
  requestId: string;
  method: string;
  url: string;
  startedAt: number;
  status?: number;
  endedAt?: number;
  failed?: string;
  /** Request body mentions a GraphQL mutation. */
  mutation: boolean;
}

/** Hosts and paths that carry analytics/telemetry rather than the user's action. */
const NOISE_HOST = /(^|\.)(unagi[\w-]*|fls-[\w-]*|aax[\w-]*|[\w-]*analytics[\w-]*|[\w-]*telemetry[\w-]*|[\w-]*metrics[\w-]*|[\w-]*beacon[\w-]*|[\w-]*pixel[\w-]*|[\w-]*tracking[\w-]*|[\w-]*adsystem[\w-]*|doubleclick|googletagmanager|google-analytics|sentry|datadoghq|newrelic|hotjar|segment|mixpanel|amplitude)\./i;
const NOISE_PATH = /((^|[\/_-])(marketing|analytics|tracking|tracker|data-?layer)|\/events?(\/|$)|\/log(ging)?(\/|$)|metric|beacon|telemetry|\/track(ing)?(\/|$)|\/collect(\/|$)|\/batch(\/|$)|uedata|\/csm(\/|$)|impression|\/rd\/|\/pixel|\/ping(\/|$)|\/v\d+\/(t|e|p)(\/|$))/i;

/**
 * The site a host belongs to, as browsers draw the line: its registrable domain under the Public
 * Suffix List, private section included (each *.github.io is its own site). IP addresses and
 * single-label hosts (localhost) are their own site.
 */
export function siteOf(host: string): string {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!h) return "";
  const p = parseDomain(h, { allowPrivateDomains: true });
  return p.isIp ? h : (p.domain ?? h);
}

/**
 * The registrable domain of a host under a public (ICANN) suffix, else null: words that only look like one ("e.g",
 * "node.js"), IP addresses and single labels are no site.
 */
export function publicSiteOf(host: string): string | null {
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  const p = parseDomain(h);
  return !p.isIp && p.isIcann && p.domain ? p.domain : null;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

const AD_FRAME_HOST = /(^|\.)(doubleclick\.net|googlesyndication\.com|googleadservices\.com|adtrafficquality\.google|amazon-adsystem\.com|adnxs\.com|criteo\.(com|net)|taboola\.com|outbrain\.com|pubmatic\.com|rubiconproject\.com|openx\.net|casalemedia\.com|moatads\.com|scorecardresearch\.com|adsrvr\.org|teads\.tv|yieldmo\.com|3lift\.com|sharethrough\.com|indexww\.com|bidswitch\.net|smartadserver\.com|media\.net|innovid\.com|serving-sys\.com)$/i;

/**
 * An iframe that only serves ads or tracking (a 1x1 sync pixel, an ad slot). Snapshots skip them:
 * their renderers are often busy (seconds per capture) and they hold nothing a task needs.
 */
export function isAdFrameUrl(url: string): boolean {
  const host = hostOf(url);
  return !!host && (AD_FRAME_HOST.test(host) || NOISE_HOST.test(host + "."));
}

/** True for third-party or telemetry traffic relative to the page's site. */
// Static files fetched by script (animation JSON, icons, fonts): never the data a page renders results from.
const STATIC_PATH = /^\/(assets?|static|images?|img|icons?|fonts?|media|dist|build)\/.*\.(json|svg|png|jpe?g|gif|webp|avif|woff2?|ttf|otf|css|m?js|map)$/i;

export function isNoiseRequest(url: string, pageHost: string): boolean {
  const host = hostOf(url);
  if (!host) return true;
  if (pageHost && siteOf(host) !== siteOf(pageHost)) return true;
  if (NOISE_HOST.test(host + ".")) return true;
  let path = "";
  try {
    path = new URL(url).pathname;
  } catch {
    return true;
  }
  return NOISE_PATH.test(path) || STATIC_PATH.test(path);
}

/**
 * A soft block: the page's document loaded, but one of its own data requests (a fetch or XHR to its own site) was
 * refused by the site's bot manager (401/403/429, an AWS WAF 202/405), so what that request was to fill stays empty or
 * drawn as placeholders. Nothing on the page says so: on 29 Nov a search page kept its grey cards for 50 s while its
 * product API answered 403 (a 711-byte "Access Denied" from the CDN) and the run asked the person for a postal code.
 */
export interface DataRefusal {
  url: string;
  status: number;
  /** The bot manager its answer names (a header, or a short body's own words); none for a bare rate limit (429). */
  vendor?: string;
  /** What named it: "server: AkamaiGHost", "cf-mitigated: challenge", "body: Access Denied … Reference #", "429". */
  signal: string;
  /** When its answer came. */
  at: number;
  frameId?: string;
  /** The document that made it (Network.requestWillBeSent loaderId). */
  loaderId?: string;
}

/** A request's answer, for `classifyRefusal`. Header names in any case; `body` only when it was read (short answers). */
export interface RefusalInput {
  url: string;
  status: number;
  /** CDP resource type: only "XHR" and "Fetch" are data requests. */
  type: string;
  /** The document that made it: a request to another site is never the page's own data. */
  documentUrl?: string;
  headers: Record<string, string>;
  body?: string;
}

/** Account and session endpoints: a 401 or a bare refusal there is how a signed-out visitor is answered, not a block. */
const AUTH_API = /(^|\/)(auth|oauth2?|login|logout|sign-?in|sign-?out|session|sessions|token|tokens|refresh|account|accounts|me|user|users|profile|identity|sso|whoami|csrf)(\/|$|\.)/i;

/** An answer's status a bot manager refuses with: 401/403/429; AWS WAF also answers 202 (challenge) and 405 (captcha). */
function refusedStatus(status: number, waf: boolean): boolean {
  return status === 401 || status === 403 || status === 429 || (waf && (status === 202 || status === 405));
}

/** The bot manager a refused answer names, from its headers (lower-cased names) or its short body (lower-cased). */
function refusalVendor(h: Record<string, string>, body: string): { vendor: string; signal: string } | null {
  const names = Object.keys(h);
  const named = (pre: string) => names.find((k) => k.startsWith(pre));
  if (h["cf-mitigated"]) return { vendor: "cloudflare", signal: `cf-mitigated: ${h["cf-mitigated"]}` };
  if (h["x-amzn-waf-action"]) return { vendor: "aws-waf", signal: `x-amzn-waf-action: ${h["x-amzn-waf-action"]}` };
  const dd = named("x-datadome") ?? (h["x-dd-b"] !== undefined ? "x-dd-b" : undefined);
  if (dd) return { vendor: "datadome", signal: `${dd} header` };
  const px = named("x-px");
  if (px) return { vendor: "human", signal: `${px} header` };
  const kp = named("x-kpsdk-");
  if (kp) return { vendor: "kasada", signal: `${kp} header` };
  if (h["x-iinfo"] !== undefined) return { vendor: "imperva", signal: "x-iinfo header" };
  if (h["x-vercel-mitigated"]) return { vendor: "vercel", signal: `x-vercel-mitigated: ${h["x-vercel-mitigated"]}` };
  // The CDN's own error answer (an origin's answer through it carries the origin's server header).
  if (/akamaighost/i.test(h["server"] ?? "")) return { vendor: "akamai", signal: `server: ${h["server"]}` };
  if (!body) return null;
  if (/access denied/.test(body) && /reference\s*#\s*[0-9a-f]+\.[0-9a-f.]+/.test(body)) return { vendor: "akamai", signal: "body: Access Denied … Reference #" };
  if (/captcha-delivery\.com/.test(body)) return { vendor: "datadome", signal: "body: captcha-delivery.com" };
  if (/"blockscript"|px-captcha|"appid"\s*:\s*"px/.test(body)) return { vendor: "human", signal: "body: HUMAN block (blockScript / px-captcha)" };
  if (/incapsula incident id|_incapsula_resource/.test(body)) return { vendor: "imperva", signal: "body: Incapsula incident" };
  if (/sorry, you have been blocked/.test(body) && /cloudflare|ray id/.test(body)) return { vendor: "cloudflare", signal: "body: Cloudflare block page" };
  return null;
}

/** Numeric character references decoded: a CDN's block page writes its URL and reference that way ("Reference&#32;&#35;18&#46;…"). */
function entitiesDecoded(s: string): string {
  return s.replace(/&#(x[0-9a-f]+|\d+);/gi, (m, n: string) => {
    const code = n[0] === "x" || n[0] === "X" ? parseInt(n.slice(1), 16) : Number(n);
    return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
  });
}

/**
 * Whether a request's answer is a soft block (see DataRefusal): a first-party fetch/XHR refused with a bot manager's
 * marks on it, or a bare 429 (a rate limit) off the site's account endpoints. Null for anything else: another site's
 * request (an ad, a widget), telemetry, a page load, a 401 or bare 403 from an endpoint (signed out, no permission).
 */
export function classifyRefusal(r: RefusalInput): { vendor?: string; signal: string } | null {
  if (r.type !== "XHR" && r.type !== "Fetch") return null;
  const docHost = r.documentUrl ? hostOf(r.documentUrl) : "";
  if (!hostOf(r.url) || isNoiseRequest(r.url, docHost)) return null;
  const h: Record<string, string> = {};
  for (const [k, v] of Object.entries(r.headers)) h[k.toLowerCase()] = String(v);
  if (!refusedStatus(r.status, h["x-amzn-waf-action"] !== undefined)) return null;
  const marked = refusalVendor(h, entitiesDecoded((r.body ?? "").slice(0, 4_096)).toLowerCase());
  if (marked) return marked;
  let path = "";
  try {
    path = new URL(r.url).pathname;
  } catch {
    return null;
  }
  return r.status === 429 && !AUTH_API.test(path) ? { signal: "429" } : null;
}

/** A refused answer's body is read (to look for a vendor's words) only when it is this short: a block page, not data. */
const REFUSAL_BODY_MAX = 16_384;

/** The statuses `classifyRefusal` can call refused (the tracker looks no further at any other answer). */
const REFUSED = new Set([401, 403, 429, 202, 405]);

/** A refused data answer whose body is still to be read; `rec`, its record already made (a bare 429), to name the vendor in. */
interface UnreadRefusal {
  input: RefusalInput;
  frameId?: string;
  loaderId?: string;
  at: number;
  rec?: DataRefusal;
}

/**
 * What a request is, for an `ignore` predicate that needs more than its URL: its resource type and the frame that made
 * it. A main-frame document request is the page the action loads (a link to another site included), never noise.
 */
export interface RequestInfo {
  type: string;
  frameId?: string;
}

/** A filter on in-flight or recent requests: true leaves the request out. */
export type RequestFilter = (url: string, r: RequestInfo) => boolean;

/** A WebSocket the page opened: when, whether its handshake is done, and its latest frame each way (0: none yet). */
export interface SocketActivity {
  url: string;
  createdAt: number;
  open: boolean;
  lastSent: number;
  lastReceived: number;
}

/**
 * How long a request whose response headers arrived still counts as in flight while its body comes. A page that never
 * reads a fetch's body (an optimistic "Add" that fires a POST and moves on) leaves Chrome holding the body, and no
 * loadingFinished ever comes: counted as pending, it cost every later action on the site 6-9 s (29 Nov realtasks).
 */
export const BODY_GRACE_MS = 1_000;

/** A request in flight: what it is, which document made it, and when its response headers arrived. */
interface InflightRequest {
  url: string;
  type: string;
  frameId?: string;
  loaderId?: string;
  /** The document that made it (requestWillBeSent documentURL): whose site a data request is first-party to. */
  documentUrl?: string;
  startedAt: number;
  respondedAt?: number;
}

export class NetworkTracker {
  private readonly inflight = new Map<string, InflightRequest>();
  /** Open WebSockets (bounded): pages that get their results over one (Wolfram|Alpha's pods) send no request for them. */
  private readonly sockets = new Map<string, SocketActivity>();
  private readonly writes = new Map<string, WriteRequest>();
  /** Start times and URLs of recent requests (bounded), for "did this action cause any network activity?". */
  private readonly recent: Array<{ t: number; url: string; type: string; frameId?: string }> = [];
  private total = 0;
  private failed = 0;
  private lastActivityAt = Date.now();
  private readonly disposers: Array<() => void> = [];
  /** Soft blocks seen on this session (bounded): first-party data requests a bot manager refused (classifyRefusal). */
  private readonly refusals: DataRefusal[] = [];
  /** Refused data answers with no vendor in their headers, waiting for their (short) body to be read: by requestId. */
  private readonly unread = new Map<string, UnreadRefusal>();
  /** Body reads under way (getResponseBody), so a caller can wait for them before reading `refusalsSince`. */
  private readonly reading = new Set<Promise<void>>();
  /** Requests that have been in flight longer than this are ignored for idleness (long-poll, SSE, media). */
  longPollMs = 8_000;

  constructor(private readonly session: CDPSession) {
    this.disposers.push(
      session.on("Network.requestWillBeSent", (e) => {
        const frame = e.frameId ? { frameId: e.frameId } : {};
        this.inflight.set(e.requestId, { url: e.request.url, type: e.type ?? "Other", ...frame, ...(e.loaderId ? { loaderId: e.loaderId } : {}), ...(e.documentURL ? { documentUrl: e.documentURL } : {}), startedAt: Date.now() });
        this.recent.push({ t: Date.now(), url: e.request.url, type: e.type ?? "Other", ...frame });
        if (this.recent.length > 400) this.recent.shift();
        this.total++;
        this.lastActivityAt = Date.now();
        const method = e.request.method.toUpperCase();
        const post = e.request.postData ?? "";
        const mutation = /\bmutation\b/.test(post.slice(0, 2000));
        const isGraphql = /graphql/i.test(e.request.url);
        if (e.type !== "Ping" && !["GET", "HEAD", "OPTIONS"].includes(method) && (!isGraphql || mutation)) {
          this.writes.set(e.requestId, { requestId: e.requestId, method, url: e.request.url, startedAt: Date.now(), mutation });
          if (this.writes.size > 300) this.writes.delete(this.writes.keys().next().value!);
        }
      }),
      session.on("Network.responseReceived", (e) => {
        const w = this.writes.get(e.requestId);
        if (w) w.status = e.response.status;
        const r = this.inflight.get(e.requestId);
        if (r) r.respondedAt = Date.now();
        if (r) this.refused(e.requestId, r, e.type ?? r.type, e.response.status, e.response.headers ?? {});
      }),
      // A frame that committed another document: what its earlier document still had in flight is not this page's to
      // wait for (Chrome does not always end it: a body nobody read stayed "in flight" on every later page).
      session.on("Page.frameNavigated", (e: Protocol.Page.FrameNavigatedEvent) => {
        for (const [id, r] of this.inflight) if (r.frameId === e.frame.id && r.loaderId && r.loaderId !== e.frame.loaderId) this.inflight.delete(id);
      }),
      session.on("Network.loadingFinished", (e) => {
        const u = this.unread.get(e.requestId);
        if (u) {
          this.unread.delete(e.requestId);
          if (e.encodedDataLength <= REFUSAL_BODY_MAX) this.readRefusal(e.requestId, u);
        }
        this.finish(e.requestId);
      }),
      session.on("Network.loadingFailed", (e: Protocol.Network.LoadingFailedEvent) => {
        this.unread.delete(e.requestId);
        if (!e.canceled) this.failed++;
        const w = this.writes.get(e.requestId);
        if (w) w.failed = e.canceled ? "canceled" : e.errorText;
        this.finish(e.requestId);
      }),
      session.on("Network.requestServedFromCache", (e) => this.finish(e.requestId)),
      // WebSockets and EventSources are never "finished"; don't count them as pending.
      session.on("Network.webSocketCreated", (e) => {
        this.inflight.delete(e.requestId);
        this.sockets.set(e.requestId, { url: e.url, createdAt: Date.now(), open: false, lastSent: 0, lastReceived: 0 });
        if (this.sockets.size > 50) this.sockets.delete(this.sockets.keys().next().value!);
      }),
      session.on("Network.webSocketHandshakeResponseReceived", (e) => {
        const s = this.sockets.get(e.requestId);
        if (s) s.open = true;
      }),
      session.on("Network.webSocketFrameSent", (e) => {
        const s = this.sockets.get(e.requestId);
        if (s) s.lastSent = Date.now();
      }),
      session.on("Network.webSocketFrameReceived", (e) => {
        const s = this.sockets.get(e.requestId);
        if (s) s.lastReceived = Date.now();
      }),
      session.on("Network.webSocketClosed", (e) => this.sockets.delete(e.requestId)),
      session.on("Network.eventSourceMessageReceived", (e) => this.inflight.delete(e.requestId)),
    );
  }

  /**
   * WebSockets an action touched: opened at or after `since`, or sent a frame then (a query the page sent over it).
   * `ignore` drops third-party ones (chat widgets, analytics) by URL.
   */
  socketsSince(since: number, ignore?: (url: string) => boolean): SocketActivity[] {
    return [...this.sockets.values()].filter((s) => (s.createdAt >= since || s.lastSent >= since) && !ignore?.(s.url));
  }

  /** A WebSocket still connecting (opened within 10 s), or one with a frame either way in the last `withinMs`. */
  socketBusy(withinMs: number, ignore?: (url: string) => boolean, now = Date.now()): boolean {
    for (const s of this.sockets.values()) {
      if (ignore?.(s.url)) continue;
      if (!s.open && now - s.createdAt < 10_000) return true;
      if (now - Math.max(s.lastSent, s.lastReceived) < withinMs) return true;
    }
    return false;
  }

  /**
   * A data request's answer: recorded when it is a soft block (classifyRefusal). A refused answer whose headers name no
   * vendor waits for its body (read once it has finished, only when short), where a CDN's block page names itself.
   */
  private refused(requestId: string, r: InflightRequest, type: string, status: number, headers: Record<string, string>): void {
    if ((type !== "XHR" && type !== "Fetch") || !REFUSED.has(status)) return;
    const input: RefusalInput = { url: r.url, status, type, headers, ...(r.documentUrl ? { documentUrl: r.documentUrl } : {}) };
    const where = { ...(r.frameId ? { frameId: r.frameId } : {}), ...(r.loaderId ? { loaderId: r.loaderId } : {}) };
    const c = classifyRefusal(input);
    const rec = c ? this.record({ url: r.url, status, ...c, at: Date.now(), ...where }) : undefined;
    // Its headers name no vendor: a CDN's block page names itself in its body (a bare 403 is otherwise nothing, a bare
    // 429 a rate limit). A 401 is not read: that is how every signed-out session check is answered.
    if (rec?.vendor || (status !== 403 && status !== 429) || isNoiseRequest(r.url, r.documentUrl ? hostOf(r.documentUrl) : "")) return;
    if (this.unread.size >= 20) this.unread.delete(this.unread.keys().next().value!);
    this.unread.set(requestId, { input, ...where, at: Date.now(), ...(rec ? { rec } : {}) });
  }

  /** Reads a refused answer's body (it has finished, or a caller is waiting) and records the vendor it names. */
  private readRefusal(requestId: string, u: UnreadRefusal): void {
    const where = { ...(u.frameId ? { frameId: u.frameId } : {}), ...(u.loaderId ? { loaderId: u.loaderId } : {}) };
    const done = this.session
      .send("Network.getResponseBody", { requestId })
      .then((b) => (b.base64Encoded ? Buffer.from(b.body, "base64").toString("utf8") : b.body))
      .catch(() => "")
      .then((body) => {
        const c = body ? classifyRefusal({ ...u.input, body }) : null;
        if (!c?.vendor) return;
        if (u.rec) Object.assign(u.rec, c);
        else this.record({ url: u.input.url, status: u.input.status, ...c, at: u.at, ...where });
      })
      .finally(() => this.reading.delete(done));
    this.reading.add(done);
  }

  private record(r: DataRefusal): DataRefusal {
    this.refusals.push(r);
    if (this.refusals.length > 50) this.refusals.shift();
    return r;
  }

  /** Soft blocks whose answer came at or after `since` (see DataRefusal), oldest first. */
  refusalsSince(since = 0): DataRefusal[] {
    return this.refusals.filter((r) => r.at >= since);
  }

  /**
   * Waits (at most `timeoutMs`) for the refused answers' bodies, so `refusalsSince` has the vendors they name. A body
   * still not finished (a page that never read it) is asked for now: Chrome has a short one by then.
   */
  async refusalsRead(timeoutMs = 1_000, now = Date.now()): Promise<void> {
    for (const [id, u] of this.unread) {
      if (now - u.at < 200) continue;
      this.unread.delete(id);
      this.readRefusal(id, u);
    }
    if (!this.reading.size) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all([...this.reading]), new Promise<void>((r) => (timer = setTimeout(r, timeoutMs)))]);
    clearTimeout(timer);
  }

  private finish(requestId: string): void {
    const w = this.writes.get(requestId);
    if (w && !w.endedAt) w.endedAt = Date.now();
    if (this.inflight.delete(requestId)) this.lastActivityAt = Date.now();
  }

  /** Its response headers came more than BODY_GRACE_MS ago: a body still unread or still streaming, nothing to wait for. */
  private answered(r: InflightRequest, now: number): boolean {
    return r.respondedAt !== undefined && now - r.respondedAt > BODY_GRACE_MS;
  }

  /** Number of requests considered "pending" for idleness purposes. `ignore` drops e.g. telemetry/third-party URLs. */
  pendingCount(now = Date.now(), ignore?: RequestFilter): number {
    let n = 0;
    for (const r of this.inflight.values()) {
      if (r.type === "WebSocket" || r.type === "EventSource" || r.type === "Media") continue;
      if (now - r.startedAt > this.longPollMs || this.answered(r, now)) continue;
      if (ignore?.(r.url, r)) continue;
      n++;
    }
    return n;
  }

  /** In-flight XHR/fetch requests (the data a single-page app renders from), excluding long polls and `ignore`d URLs. */
  pendingData(now = Date.now(), ignore?: RequestFilter, maxAgeMs = this.longPollMs): number {
    let n = 0;
    for (const r of this.inflight.values()) {
      if (r.type !== "XHR" && r.type !== "Fetch") continue;
      if (now - r.startedAt > maxAgeMs || this.answered(r, now)) continue;
      if (ignore?.(r.url, r)) continue;
      n++;
    }
    return n;
  }

  /** All in-flight requests except WebSockets/EventSources, including long-running ones (answered ones aside). */
  inflightTotal(now = Date.now()): number {
    let n = 0;
    for (const r of this.inflight.values()) if (r.type !== "WebSocket" && r.type !== "EventSource" && !this.answered(r, now)) n++;
    return n;
  }

  /** Requests started at or after `since` that are still in flight (long polls and `ignore`d URLs left out). */
  pendingSince(since: number, ignore?: RequestFilter, now = Date.now()): number {
    let n = 0;
    for (const r of this.inflight.values()) {
      if (r.startedAt < since || now - r.startedAt > this.longPollMs || this.answered(r, now)) continue;
      if (r.type === "WebSocket" || r.type === "EventSource" || r.type === "Media" || r.type === "Ping") continue;
      if (ignore?.(r.url, r)) continue;
      n++;
    }
    return n;
  }

  /** Requests started at or after `since`, excluding ones `ignore` rejects (telemetry, third party). */
  requestsSince(since: number, ignore?: RequestFilter): number {
    let n = 0;
    for (let i = this.recent.length - 1; i >= 0; i--) {
      const r = this.recent[i]!;
      if (r.t < since) break;
      if (r.type === "WebSocket" || r.type === "EventSource" || r.type === "Ping") continue;
      if (ignore?.(r.url, r)) continue;
      n++;
    }
    return n;
  }

  /** First-party, non-telemetry write requests started at or after `since`. */
  writesSince(since: number, pageHost: string): WriteRequest[] {
    return [...this.writes.values()].filter((w) => w.startedAt >= since && !isNoiseRequest(w.url, pageHost));
  }

  stats(): NetworkStats {
    return { inflight: this.pendingCount(), totalRequests: this.total, failed: this.failed, lastActivityAt: this.lastActivityAt };
  }

  /** Snapshot counters so an action can report the delta it caused. */
  mark(): { total: number; failed: number } {
    return { total: this.total, failed: this.failed };
  }

  dispose(): void {
    for (const d of this.disposers) d();
    this.disposers.length = 0;
  }
}

/**
 * Wait until all tracked sessions have ≤ `maxPending` pending requests for
 * `quietMs`, bounded by `timeoutMs`. Resolves with whether idleness was reached.
 */
export async function waitForNetworkIdle(
  trackers: Iterable<NetworkTracker>,
  { quietMs = 500, timeoutMs = 3_000, maxPending = 0, ignore }: { quietMs?: number; timeoutMs?: number; maxPending?: number; ignore?: RequestFilter } = {},
): Promise<boolean> {
  const list = [...trackers];
  const deadline = Date.now() + timeoutMs;
  let quietSince: number | null = null;
  while (Date.now() < deadline) {
    const now = Date.now();
    const pending = list.reduce((n, t) => n + t.pendingCount(now, ignore), 0);
    if (pending <= maxPending) {
      quietSince ??= Date.now();
      if (Date.now() - quietSince >= quietMs) return true;
    } else {
      quietSince = null;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

/**
 * The header the hosted proxy forwarder puts on error responses of its own (a gateway it could not reach, traffic held,
 * a target it may not reach), with a short code as its value: a page answered with it is the exit failing, never the
 * site. Chrome never shows a CONNECT tunnel's answer to a page (it reports ERR_TUNNEL_CONNECTION_FAILED), so only a
 * plain-http request's error page carries it to the browser.
 */
export const PROXY_ERROR_HEADER = "x-pilotfish-proxy-error";

/**
 * Whether a request is the main frame's document (a page load: a link, a redirect, a form, a reload), whatever its site.
 * The settle waits for it: a link to another site is still the action's own load, never third-party noise.
 */
export function isMainDocument(r: RequestInfo | undefined, mainFrameId: string): boolean {
  return !!r && r.type === "Document" && r.frameId === mainFrameId;
}

/** Ranges a page must not reach through us (RFC 6890: not globally reachable). */
const NON_PUBLIC = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local: the cloud metadata service
  ["172.16.0.0", 12],
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.168.0.0", 16],
  ["198.18.0.0", 15], // benchmarking
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
] as const) NON_PUBLIC.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b:1::", 48], // local-use NAT64 (RFC 8215)
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (deprecated, still routed by some stacks)
  ["ff00::", 8], // multicast
] as const) NON_PUBLIC.addSubnet(net, bits, "ipv6");

/** The eight 16-bit groups of a valid IPv6 address (a dotted IPv4 tail included). */
function v6Groups(ip: string): number[] {
  const tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  const s = tail ? `${ip.slice(0, tail.index)}${((+tail[1]! << 8) | +tail[2]!).toString(16)}:${((+tail[3]! << 8) | +tail[4]!).toString(16)}` : ip;
  const [head = "", rest] = s.split("::");
  const groups = (part: string) => (part ? part.split(":").map((g) => parseInt(g, 16)) : []);
  const h = groups(head);
  const r = rest === undefined ? [] : groups(rest);
  return [...h, ...new Array<number>(Math.max(0, 8 - h.length - r.length)).fill(0), ...r];
}

/**
 * The IPv4 address an IPv6 one reaches: IPv4-mapped (::ffff:0:0/96, how a URL serialises
 * [::ffff:127.0.0.1] as ::ffff:7f00:1), IPv4-translated (::ffff:0:0:0/96), IPv4-compatible (::/96),
 * NAT64 (64:ff9b::/96) and 6to4 (2002::/16). Null for any other.
 */
function embeddedV4(g: number[]): string | null {
  const zero = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  if ((zero(0, 5) && g[5] === 0xffff) || (zero(0, 4) && g[4] === 0xffff && g[5] === 0) || zero(0, 6)) return v4(g[6]!, g[7]!);
  if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return v4(g[6]!, g[7]!);
  if (g[0] === 0x2002) return v4(g[1]!, g[2]!);
  return null;
}

/**
 * An address a page must not reach through us: loopback, private, link-local (metadata), CGNAT, reserved,
 * multicast or unspecified, also when an IPv6 form carries such an IPv4 address (hex or dotted). Anything
 * that is not an IP address counts as non-public (fail closed). One classifier for every guard.
 */
export function isNonPublicAddress(ip: string): boolean {
  const addr = ip.trim().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const family = isIP(addr);
  if (family === 4) return NON_PUBLIC.check(addr, "ipv4");
  if (family !== 6) return true;
  const v4 = embeddedV4(v6Groups(addr.toLowerCase()));
  return (v4 !== null && NON_PUBLIC.check(v4, "ipv4")) || NON_PUBLIC.check(addr, "ipv6");
}

/**
 * Chrome's own background services (component and extension updates, safe-browsing lists, autofill
 * and optimization hints) go direct, never through a proxy: a proxy may bill by the byte
 * (update.googleapis.com alone made 89 requests in a day) and no site sees them.
 */
export const CHROME_SERVICE_HOSTS = [
  "update.googleapis.com",
  "*.gvt1.com",
  "clients2.google.com",
  "clients2.googleusercontent.com",
  "optimizationguide-pa.googleapis.com",
  "safebrowsing.googleapis.com",
  "safebrowsingohttpgateway.googleapis.com",
  "content-autofill.googleapis.com",
];
