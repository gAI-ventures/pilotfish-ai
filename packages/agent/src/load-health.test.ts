import { describe, expect, it } from "vitest";
import { publicSiteOf, siteOf } from "@pilotfish/browser";
import { canceledLoad, classifyLoad, GIVE_UP_MS, LoadAttempts, loadFailureLine, otherSitesNamed, RELOAD_BACKOFF_MS } from "./load-health.js";

const url = "https://shop.test/item";

describe("classifyLoad: every failed load in one place", () => {
  it.each([
    ["net::ERR_TUNNEL_CONNECTION_FAILED", "proxy", true, true],
    ["net::ERR_PROXY_CONNECTION_FAILED", "proxy", true, true],
    ["net::ERR_SOCKS_CONNECTION_FAILED", "proxy", true, true],
    ["net::ERR_NAME_NOT_RESOLVED", "dns", false, false],
    ["net::ERR_NAME_RESOLUTION_FAILED", "dns", true, false],
    ["net::ERR_CONNECTION_REFUSED", "connection", true, false],
    ["net::ERR_CONNECTION_RESET", "connection", true, false],
    ["net::ERR_EMPTY_RESPONSE", "connection", true, false],
    ["net::ERR_TIMED_OUT", "timeout", true, false],
    ["net::ERR_CONNECTION_TIMED_OUT", "timeout", true, false],
    ["net::ERR_HTTP2_PROTOCOL_ERROR", "http2", true, false],
    ["net::ERR_QUIC_PROTOCOL_ERROR", "http2", true, false],
    ["net::ERR_SSL_PROTOCOL_ERROR", "tls", true, false],
    ["net::ERR_CERT_DATE_INVALID", "cert", false, false],
    ["net::ERR_TOO_MANY_REDIRECTS", "redirects", false, false],
    ["net::ERR_BLOCKED_BY_CLIENT", "blocked", false, false],
    ["net::ERR_SOMETHING_NEW", "connection", true, false],
  ] as const)("%s → %s", (errorText, kind, transient, route) => {
    const v = classifyLoad({ url, errorText });
    expect(v.kind).toBe(kind);
    expect(v.transient).toBe(transient);
    expect(v.route).toBe(route);
    expect(v.what).toContain(errorText);
    expect(v.owner).toBe(transient ? "harness" : "model");
  });

  it("a certificate from no trusted authority through the paid exit is the exit's: another route, reloaded at most twice; direct it stays the site's", () => {
    for (const errorText of ["net::ERR_CERT_AUTHORITY_INVALID", "net::ERR_CERT_COMMON_NAME_INVALID"]) {
      const exit = classifyLoad({ url, errorText, viaExit: true });
      expect([exit.kind, exit.transient, exit.route, exit.maxReloads, exit.owner]).toEqual(["cert", true, true, 2, "harness"]);
      expect(exit.what).toContain("the proxy's exit did not pass the site's certificate through");
      const direct = classifyLoad({ url, errorText });
      expect([direct.kind, direct.transient, direct.route, direct.owner]).toEqual(["cert", false, false, "model"]);
    }
    // An expired or revoked certificate is the site's on either route.
    expect(classifyLoad({ url, errorText: "net::ERR_CERT_DATE_INVALID", viaExit: true }).route).toBe(false);
  });

  it.each([
    [200, "ok", "none"],
    [301, "ok", "none"],
    [404, "dead_link", "model"],
    [410, "dead_link", "model"],
    [401, "auth_or_block", "interruptions"],
    [403, "auth_or_block", "interruptions"],
    [429, "rate_limit", "interruptions"],
    [451, "geo", "interruptions"],
    [400, "client_error", "model"],
    [408, "timeout", "harness"],
    [500, "server_error", "harness"],
    [502, "server_error", "harness"],
    [503, "server_error", "harness"],
    [522, "server_error", "harness"],
    [501, "server_error", "model"],
  ] as const)("HTTP %s → %s (%s)", (status, kind, owner) => {
    const v = classifyLoad({ url, status });
    expect(v.kind).toBe(kind);
    expect(v.owner).toBe(owner);
  });

  it("the server's answer is named as such: 'the server answered 503'", () => {
    expect(classifyLoad({ url, status: 503 }).what).toBe("the server answered 503");
  });

  it("a page the proxy forwarder answered is the exit failing, never the site, whatever its status", () => {
    const v = classifyLoad({ url, status: 502, proxyError: "exit_unreachable" });
    expect(v.kind).toBe("proxy");
    expect(v.route).toBe(true);
    expect(v.transient).toBe(true);
    expect(v.what).toContain("exit");
    expect(classifyLoad({ url, status: 403, proxyError: "traffic_held" }).kind).toBe("held");
    expect(classifyLoad({ url, status: 403, proxyError: "direct_blocked" }).kind).toBe("blocked");
    expect(classifyLoad({ url, status: 502, proxyError: "direct_unreachable" }).kind).toBe("connection");
  });

  it("a blank page is transient; a site's own failure message is left to the repeated-failure count", () => {
    expect(classifyLoad({ url, status: 200, blank: true })).toMatchObject({ kind: "blank", transient: true, owner: "harness" });
    expect(classifyLoad({ url, status: 200, failure: "oops, something went wrong" })).toMatchObject({ kind: "soft_block", transient: false, owner: "repeats" });
  });

  it("a load the browser called off is no failure (a download, a load replaced by the next)", () => {
    expect(canceledLoad("net::ERR_ABORTED")).toBe(true);
    expect(classifyLoad({ url, errorText: "net::ERR_ABORTED", status: 200 }).kind).toBe("ok");
  });
});

describe("LoadAttempts: never a third identical try", () => {
  it("counts reloads per address (the fragment is not part of it) and forgets one that loads", () => {
    const a = new LoadAttempts();
    expect(a.reloads(url)).toBe(0);
    expect(a.reloaded(url)).toBe(1);
    expect(a.reloaded(`${url}#top`)).toBe(2);
    expect(a.reloads(`${url}#x`)).toBe(2);
    expect(a.reloads("https://shop.test/other")).toBe(0);
    a.clear(url);
    expect(a.reloads(url)).toBe(0);
  });

  it("an address given up on is refused for a while, then allowed again", () => {
    const a = new LoadAttempts();
    a.gaveUp(url, "the server answered 503", 1_000);
    expect(a.givenUp(url, 1_000 + 5_000)).toBe("the server answered 503");
    expect(a.givenUp(url, 1_000 + GIVE_UP_MS + 1)).toBeNull();
    a.clear(url);
    expect(a.givenUp(url, 1_001)).toBeNull();
  });

  it("the back-offs are 1.5 s then 4 s, at most two reloads for a transient failure", () => {
    expect(RELOAD_BACKOFF_MS).toEqual([1_500, 4_000]);
    expect(classifyLoad({ url, status: 503 }).maxReloads).toBe(2);
    expect(classifyLoad({ url, errorText: "net::ERR_HTTP2_PROTOCOL_ERROR" }).maxReloads).toBe(1);
  });
});

describe("loadFailureLine: what failed, what the harness did, what to do instead", () => {
  it("a transient failure after two reloads names both waits and another route", () => {
    const line = loadFailureLine(classifyLoad({ url, status: 503 }), url, { waits: [1_500, 4_000], alternatives: ["other.test", "third.test"] });
    expect(line).toBe(
      "This page did not load: the server answered 503 (https://shop.test/item). The harness reloaded it 2 times (after 1.5 s, then 4 s), and it still fails. Do not load it again unchanged: get the same information from another site the task names (other.test, third.test) or another page of this one, or report it with done(success=false).",
    );
  });

  it("a dead exit says the route was switched", () => {
    const line = loadFailureLine(classifyLoad({ url, errorText: "net::ERR_TUNNEL_CONNECTION_FAILED" }), url, { waits: [300, 4_000], route: "a new exit IP" });
    expect(line).toContain("switched to a new exit IP and reloaded it 2 times (after 300 ms, then 4 s)");
    expect(line).toContain("another way");
  });

  it("a permanent failure gets its own hint and no reload talk", () => {
    const line = loadFailureLine(classifyLoad({ url, errorText: "net::ERR_NAME_NOT_RESOLVED" }), url);
    expect(line).toContain("the address does not resolve");
    expect(line).toContain("Check the address");
    expect(line).not.toContain("reloaded");
  });

  it("a form's answer is never sent again", () => {
    expect(loadFailureLine(classifyLoad({ url, status: 502 }), url, { form: true })).toContain("did not send it again");
  });
});

describe("otherSitesNamed: the sites a task's text names besides the failing one", () => {
  const real = (h: string) => publicSiteOf(h) !== null;
  it("takes registrable domains in order, without the failing site or words that only look like one", () => {
    const text = "Find the cheapest fare on flights.example.com, else try www.fares.example.org or https://deals.example.net/x; e.g. node.js is no site.";
    expect(otherSitesNamed(text, "example.com", siteOf, real)).toEqual(["example.org", "example.net"]);
    expect(otherSitesNamed("Nothing named here.", "example.com", siteOf, real)).toEqual([]);
  });
});
