/**
 * Page loads that fail, in one place: what kind of failure it is, whether the harness may fix it itself, and what the
 * executor is told when it could not. Injected network errors cut agent success by 70-95% and server errors by 28-58%
 * (WAREX); what helps is a specific error text, one reload with a back-off for a transient failure, another route, and
 * never a third identical try (AgentHeal; Skyvern's transient/permanent split). Production runs (29 Nov review) handed a
 * proxy tunnel's failure to the executor, which retried the same navigate 4 to 6 times.
 *
 * The harness owns the retry: a transient network error, a 5xx or a blank page gets a reload after a short back-off
 * (`RELOAD_BACKOFF_MS`, at most `maxReloads` per address in a run), a dead proxy exit gets another route first
 * (`AgentOptions.recoverRoute`), and only a failure that outlives that reaches the model, with what was done. A page a
 * site's own defences or rules answered (401/403, 429, 451) is left to the interruption handlers (block, sign-in, rate
 * limit waits); a load sent by a form (POST) is never sent again.
 */

/** What kind of failed load (`classifyLoad`). */
export type LoadKind =
  | "ok"
  | "proxy"
  | "held"
  | "dns"
  | "connection"
  | "timeout"
  | "tls"
  | "cert"
  | "http2"
  | "blocked"
  | "redirects"
  | "dead_link"
  | "auth_or_block"
  | "rate_limit"
  | "geo"
  | "client_error"
  | "server_error"
  | "blank"
  | "soft_block";

/** What a load came to, as the browser saw it (Page.documentLoad, the snapshot taken after it). */
export interface LoadFacts {
  /** The address asked for. */
  url: string;
  /** Chrome's error text for a load that failed in the network (net::ERR_...). */
  errorText?: string;
  /** The final response's HTTP status. */
  status?: number;
  /** The proxy forwarder's own error code on the response (PROXY_ERROR_HEADER). */
  proxyError?: string;
  /** The page shows nothing: no text, no control, no image or canvas. */
  blank?: boolean;
  /** A site's own failure message on the page (repeat-failure.ts `failureLines`), when there is one. */
  failure?: string;
  /** The load went out through the paid proxy's exit (`AgentOptions.exitHost`): a certificate it fails is the exit's. */
  viaExit?: boolean;
}

export interface LoadVerdict {
  kind: LoadKind;
  /** A reload after a back-off may fix it. */
  transient: boolean;
  /** Harness reloads it may get, per address in a run. */
  maxReloads: number;
  /** The route (the proxy exit) failed, not the site: change it before loading again. */
  route: boolean;
  /**
   * Who answers it: the harness's reload ladder, the interruption handlers (a block, a sign-in, a rate limit, a geo
   * block: they wait, solve, ask or stop as they do), the repeated-failure count (a site's own failure message on a page
   * it served: repeat-failure.ts), or the model (nothing the harness can do: it is told what failed).
   */
  owner: "none" | "harness" | "interruptions" | "repeats" | "model";
  /** What happened, in a few words: "the server answered 503", "the connection was refused (net::ERR_CONNECTION_REFUSED)". */
  what: string;
  /** What to do instead, for a failure no reload fixes. */
  hint?: string;
}

/** Back-off before each harness reload of one address: the first after 1.5 s, the second after 4 s. */
export const RELOAD_BACKOFF_MS = [1_500, 4_000];

/** How long after the harness gave up on an address a request to load it again unchanged is refused. */
export const GIVE_UP_MS = 120_000;

const OK: LoadVerdict = { kind: "ok", transient: false, maxReloads: 0, route: false, owner: "none", what: "loaded" };

const verdict = (kind: LoadKind, what: string, o: Partial<Omit<LoadVerdict, "kind" | "what">> = {}): LoadVerdict => ({
  kind,
  what,
  transient: o.transient ?? false,
  maxReloads: o.maxReloads ?? (o.transient ? RELOAD_BACKOFF_MS.length : 0),
  route: o.route ?? false,
  owner: o.owner ?? (o.transient ? "harness" : "model"),
  ...(o.hint ? { hint: o.hint } : {}),
});

/** Chrome's net::ERR_ text, by family. */
const NET = {
  proxy: /ERR_(TUNNEL_CONNECTION_FAILED|PROXY_[A-Z_]+|SOCKS_[A-Z_]+|MANDATORY_PROXY_CONFIGURATION_FAILED|PAC_[A-Z_]+)\b/,
  dnsGone: /ERR_NAME_NOT_RESOLVED\b/,
  dnsFlaky: /ERR_(NAME_RESOLUTION_FAILED|DNS_[A-Z_]+)\b/,
  timeout: /ERR_(TIMED_OUT|CONNECTION_TIMED_OUT)\b/,
  refused: /ERR_CONNECTION_REFUSED\b/,
  connection: /ERR_(CONNECTION_(RESET|CLOSED|ABORTED|FAILED)|EMPTY_RESPONSE|NETWORK_(CHANGED|IO_SUSPENDED)|INTERNET_DISCONNECTED|ADDRESS_UNREACHABLE|SOCKET_NOT_CONNECTED|INCOMPLETE_CHUNKED_ENCODING|CONTENT_LENGTH_MISMATCH|CONNECTION_REFUSED)\b/,
  tlsFlaky: /ERR_SSL_PROTOCOL_ERROR\b/,
  cert: /ERR_(CERT_[A-Z_]+|SSL_[A-Z_]+|BAD_SSL_CLIENT_AUTH_CERT)\b/,
  // A certificate from no trusted authority, or for another name: what a network that intercepts TLS (a proxy
  // exit's own network, a captive portal) shows for a site whose real certificate is fine.
  intercepted: /ERR_CERT_(AUTHORITY_INVALID|COMMON_NAME_INVALID)\b/,
  http2: /ERR_(HTTP2_[A-Z_]+|QUIC_[A-Z_]+|SPDY_[A-Z_]+)\b/,
  redirects: /ERR_TOO_MANY_REDIRECTS\b/,
  blocked: /ERR_(BLOCKED_BY_[A-Z_]+|UNSAFE_PORT|UNSAFE_REDIRECT|DISALLOWED_URL_SCHEME|INVALID_URL|FILE_NOT_FOUND|ACCESS_DENIED|INVALID_RESPONSE)\b/,
};

/** A load the browser itself called off (replaced by another load, turned into a download, stopped): no failure. */
export function canceledLoad(errorText: string | undefined): boolean {
  return !!errorText && /ERR_ABORTED\b/.test(errorText);
}

/** 5xx answers a later try usually gets past (overload, a gateway, an origin timeout); 501 and 505 say the same every time. */
const TRANSIENT_5XX = (s: number) => s >= 500 && s <= 599 && s !== 501 && s !== 505;

/** Classify a page load: the proxy's own answer first, then a network failure, then the status, then what the page shows. */
export function classifyLoad(f: LoadFacts): LoadVerdict {
  const err = f.errorText && !canceledLoad(f.errorText) ? f.errorText : "";
  const code = err ? ` (${err})` : "";
  // The forwarder's own answer: the exit (or this machine's direct route) failed, never the site.
  if (f.proxyError) {
    if (f.proxyError === "traffic_held") return verdict("held", "the paid proxy's traffic is paused (the traffic limit)", { owner: "model", hint: "Wait: the person is asked whether to go on." });
    if (f.proxyError === "direct_blocked") return verdict("blocked", "the address is not a public one and may not be reached", { hint: "Use a public address." });
    if (f.proxyError === "direct_unreachable") return verdict("connection", "the site could not be reached from the server", { transient: true });
    return verdict("proxy", `the proxy's exit failed to reach the site (${f.proxyError})`, { transient: true, route: true });
  }
  if (err) {
    if (NET.proxy.test(err)) return verdict("proxy", `the proxy's exit failed to reach the site${code}`, { transient: true, route: true });
    if (NET.dnsGone.test(err)) return verdict("dns", `the address does not resolve${code}`, { hint: "Check the address: reach the page through the site's own links or search, not a typed URL." });
    if (NET.dnsFlaky.test(err)) return verdict("dns", `the address could not be looked up${code}`, { transient: true, maxReloads: 1 });
    if (NET.timeout.test(err)) return verdict("timeout", `the server did not answer in time${code}`, { transient: true });
    if (NET.refused.test(err)) return verdict("connection", `the server refused the connection${code}`, { transient: true });
    if (NET.connection.test(err)) return verdict("connection", `the connection failed${code}`, { transient: true });
    if (NET.http2.test(err)) return verdict("http2", `the server broke off the page${code}`, { transient: true, maxReloads: 1 });
    if (NET.tlsFlaky.test(err)) return verdict("tls", `the secure connection failed${code}`, { transient: true, maxReloads: 1 });
    // Through the paid exit, a site's certificate from no trusted authority (or for another name) is the exit's network
    // intercepting TLS, never the site (9 Dec, live: every load of a signed-in site failed so on one profile's sticky exit
    // while the same site loaded on another exit a minute later). Another exit is the fix, as for a dead one; reloaded
    // twice at most, so a held (signed-in) exit gets its one new IP on the second failure (recoverRoute).
    if (f.viaExit && NET.intercepted.test(err)) return verdict("cert", `the proxy's exit did not pass the site's certificate through${code}`, { transient: true, maxReloads: 2, route: true });
    if (NET.cert.test(err)) return verdict("cert", `the site's certificate or secure connection is not valid${code}`, { hint: "Do not try to get around it; use another source or report it." });
    if (NET.redirects.test(err)) return verdict("redirects", `the site sends the page round in a redirect loop${code}`, { hint: "Open the site's home page and reach the page through its links." });
    if (NET.blocked.test(err)) return verdict("blocked", `the browser refused the page${code}`, { hint: "Use another address or source." });
    // Another network failure: one reload, then the model is told.
    return verdict("connection", `the page failed to load${code}`, { transient: true, maxReloads: 1 });
  }
  const s = f.status;
  if (s !== undefined) {
    if (s === 404 || s === 410) return verdict("dead_link", `the page does not exist (HTTP ${s})`, { hint: "Use the site's own links, menus or search to reach the page." });
    if (s === 401 || s === 403 || s === 407) return verdict("auth_or_block", `the server refused the page (HTTP ${s})`, { owner: "interruptions" });
    if (s === 429) return verdict("rate_limit", "the server says too many requests (HTTP 429)", { owner: "interruptions" });
    if (s === 451) return verdict("geo", "the page is not available here (HTTP 451)", { owner: "interruptions" });
    if (s === 408 || s === 425) return verdict("timeout", `the server timed out (HTTP ${s})`, { transient: true });
    if (TRANSIENT_5XX(s)) return verdict("server_error", `the server answered ${s}`, { transient: true });
    if (s >= 500) return verdict("server_error", `the server answered ${s}`, { hint: "The site cannot serve this page; get it another way or report it." });
    if (s >= 400) return verdict("client_error", `the server refused the request (HTTP ${s})`, { hint: "Reach the page through the site's own links or search." });
  }
  if (f.blank) return verdict("blank", `the page came back blank${s !== undefined ? ` (HTTP ${s}, nothing on it)` : ""}`, { transient: true });
  // A site's own failure message on a page it served fine: no reload here (an error line at the top of a form is a page
  // that works); the repeated-failure count tells a site that keeps failing apart.
  if (f.failure) return verdict("soft_block", `the site says "${f.failure.slice(0, 100)}"`, { owner: "repeats" });
  return OK;
}

/** An address as the attempts count it: the fragment is not part of the load. */
const keyOf = (url: string) => url.split("#")[0]!;

/**
 * Harness reloads per address in a run, and the addresses it gave up on: a load that failed after its reloads is not
 * tried a third time unchanged (`givenUp`), and an address that loads fine is forgotten (`clear`).
 */
export class LoadAttempts {
  private readonly byUrl = new Map<string, { reloads: number; gaveUp?: { at: number; what: string } }>();

  reloads(url: string): number {
    return this.byUrl.get(keyOf(url))?.reloads ?? 0;
  }

  /** Count one harness reload of `url`; returns how many it has had. */
  reloaded(url: string): number {
    const k = keyOf(url);
    const e = this.byUrl.get(k) ?? { reloads: 0 };
    e.reloads++;
    this.byUrl.delete(k);
    this.byUrl.set(k, e);
    if (this.byUrl.size > 200) this.byUrl.delete(this.byUrl.keys().next().value!);
    return e.reloads;
  }

  /** The harness stopped on `url` (`what` failed): an unchanged load of it is refused for `GIVE_UP_MS`. */
  gaveUp(url: string, what: string, now = Date.now()): void {
    const k = keyOf(url);
    const e = this.byUrl.get(k) ?? { reloads: 0 };
    e.gaveUp = { at: now, what };
    this.byUrl.set(k, e);
  }

  /** What failed when the harness gave up on `url` within `withinMs`, else null. */
  givenUp(url: string, now = Date.now(), withinMs = GIVE_UP_MS): string | null {
    const g = this.byUrl.get(keyOf(url))?.gaveUp;
    return g && now - g.at < withinMs ? g.what : null;
  }

  /** `url` loaded fine: its count starts again. */
  clear(url: string): void {
    this.byUrl.delete(keyOf(url));
  }
}

/** "after 1.5 s, then 4 s", from the back-offs used. */
function backoffs(waits: number[]): string {
  return waits.map((ms, i) => `${i ? "then " : "after "}${ms >= 1_000 ? `${+(ms / 1000).toFixed(1)} s` : `${ms} ms`}`).join(", ");
}

/**
 * What the executor is told about a load that failed: what happened, what the harness already did (`reloads`, the
 * back-offs it waited; `route`, the other route it switched to), and what to do instead (another page or site the task
 * names, `alternatives`, else to report it). One line, specific, never "navigation_failed".
 */
export function loadFailureLine(v: LoadVerdict, url: string, { waits = [], route = "", alternatives = [], form = false }: { waits?: number[]; route?: string; alternatives?: string[]; form?: boolean } = {}): string {
  const did: string[] = [];
  if (route) did.push(`switched to ${route}`);
  if (waits.length) did.push(`reloaded it ${waits.length === 1 ? "once" : `${waits.length} times`} (${backoffs(waits)})`);
  const head = `This page did not load: ${v.what} (${url}).`;
  if (form) return `${head} It was a form sent to the site, so the harness did not send it again (that could repeat an order or a message): look at the page, then decide.`;
  const tried = did.length ? ` The harness ${did.join(" and ")}, and it still fails.` : "";
  const elsewhere = alternatives.length
    ? `get the same information from another site the task names (${alternatives.slice(0, 3).join(", ")}) or another page of this one`
    : "get the same information another way (another page of this site, or another site that has it)";
  if (v.transient) return `${head}${tried} Do not load it again unchanged: ${elsewhere}, or report it with done(success=false).`;
  return `${head}${v.hint ? ` ${v.hint}` : ""}`;
}

const DOMAIN_IN_TEXT = /\b(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})\b/gi;

/**
 * Other sites a task's text names (its plan included), for the hint to use one when a site keeps failing: registrable
 * domains other than `site`, in order of appearance. `siteOf` gives a host's registrable domain, `real` says whether it
 * has a public suffix (so "e.g." or "node.js" are not sites).
 */
export function otherSitesNamed(text: string, site: string, siteOf: (host: string) => string, real: (host: string) => boolean): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(DOMAIN_IN_TEXT)) {
    const host = m[1]!.toLowerCase();
    if (!real(host)) continue;
    const s = siteOf(host);
    if (!s || s === site || out.includes(s)) continue;
    out.push(s);
    if (out.length >= 5) break;
  }
  return out;
}
