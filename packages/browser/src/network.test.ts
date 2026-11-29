import { describe, expect, it } from "vitest";
import type { CDPSession } from "@pilotfish/cdp";
import { BODY_GRACE_MS, classifyRefusal, isMainDocument, isNoiseRequest, NetworkTracker, publicSiteOf, siteOf } from "./network.js";

describe("a main-frame document is never noise (row 7)", () => {
  /** A tracker on a fake session: `emit` delivers CDP events to it. */
  function tracker() {
    const handlers = new Map<string, (e: unknown) => void>();
    const session = { on: (name: string, fn: (e: unknown) => void) => (handlers.set(name, fn), () => handlers.delete(name)) } as unknown as CDPSession;
    const t = new NetworkTracker(session);
    const emit = (name: string, e: unknown) => handlers.get(name)?.(e);
    return { t, emit };
  }
  const sent = (requestId: string, url: string, type: string, frameId: string) => ({ requestId, type, frameId, request: { url, method: "GET" } });

  it("tells the main frame's document from an iframe's and from other requests", () => {
    expect(isMainDocument({ type: "Document", frameId: "MAIN" }, "MAIN")).toBe(true);
    expect(isMainDocument({ type: "Document", frameId: "AD" }, "MAIN")).toBe(false);
    expect(isMainDocument({ type: "XHR", frameId: "MAIN" }, "MAIN")).toBe(false);
    expect(isMainDocument(undefined, "MAIN")).toBe(false);
  });

  it("a filter that exempts it still counts a link to another site while it is in flight", () => {
    const { t, emit } = tracker();
    const since = Date.now() - 1;
    const page = "shop.test";
    emit("Network.requestWillBeSent", sent("1", "https://other.test/landing", "Document", "MAIN"));
    emit("Network.requestWillBeSent", sent("2", "https://ads.other.test/frame", "Document", "AD"));
    emit("Network.requestWillBeSent", sent("3", "https://cdn.other.test/x.js", "Script", "MAIN"));
    const urlOnly = (u: string) => isNoiseRequest(u, page);
    const withDocs = (u: string, r: { type: string; frameId?: string }) => !isMainDocument(r, "MAIN") && isNoiseRequest(u, page);
    // Before: every request to another site was noise, the page load included.
    expect(t.requestsSince(since, urlOnly)).toBe(0);
    expect(t.pendingSince(since, urlOnly)).toBe(0);
    // Now: the main frame's document counts (only it).
    expect(t.requestsSince(since, withDocs)).toBe(1);
    expect(t.pendingSince(since, withDocs)).toBe(1);
    emit("Network.loadingFinished", { requestId: "1" });
    expect(t.pendingSince(since, withDocs)).toBe(0);
  });
});

describe("requests the page no longer waits for (29 Nov realtasks: an unread POST cost every later action 6-9 s)", () => {
  function tracker() {
    const handlers = new Map<string, (e: unknown) => void>();
    const session = { on: (name: string, fn: (e: unknown) => void) => (handlers.set(name, fn), () => handlers.delete(name)) } as unknown as CDPSession;
    return { t: new NetworkTracker(session), emit: (name: string, e: unknown) => handlers.get(name)?.(e) };
  }
  const sent = (requestId: string, type: string, loaderId: string, method = "GET") => ({ requestId, type, frameId: "F", loaderId, request: { url: `https://shop.test/${requestId}`, method } });

  it("a request answered (headers in) whose body nobody reads stops counting after BODY_GRACE_MS", () => {
    const { t, emit } = tracker();
    const t0 = Date.now();
    emit("Network.requestWillBeSent", sent("add", "Fetch", "L1", "POST"));
    expect(t.pendingData(t0)).toBe(1);
    emit("Network.responseReceived", { requestId: "add", response: { status: 200 } });
    // Its body may still be on its way for a moment: still pending.
    expect(t.pendingData(Date.now())).toBe(1);
    // No loadingFinished ever comes (the page never read it): past the grace, nothing to wait for.
    const later = Date.now() + BODY_GRACE_MS + 1;
    expect(t.pendingData(later)).toBe(0);
    expect(t.pendingCount(later)).toBe(0);
    expect(t.pendingSince(t0, undefined, later)).toBe(0);
    expect(t.inflightTotal(later)).toBe(0);
    // The write has its server answer: its status.
    expect(t.writesSince(t0, "shop.test")[0]?.status).toBe(200);
  });

  it("a frame's new document leaves what the earlier document had in flight behind", () => {
    const { t, emit } = tracker();
    emit("Network.requestWillBeSent", sent("poll", "XHR", "L1"));
    emit("Network.requestWillBeSent", sent("doc2", "Document", "L2"));
    expect(t.pendingData()).toBe(1);
    emit("Page.frameNavigated", { frame: { id: "F", loaderId: "L2", url: "https://shop.test/next" } });
    expect(t.pendingData()).toBe(0);
    // The new document's own request stays until it finishes.
    expect(t.pendingCount()).toBe(1);
  });
});

describe("publicSiteOf", () => {
  it("is the registrable domain under a public suffix, else null", () => {
    expect(publicSiteOf("www.shop.example.co.uk")).toBe("example.co.uk");
    expect(publicSiteOf("node.js")).toBeNull();
    expect(publicSiteOf("localhost")).toBeNull();
    expect(publicSiteOf("127.0.0.1")).toBeNull();
  });
});

describe("siteOf", () => {
  it("keeps the registrable part, including short second-level labels", () => {
    expect(siteOf("www.amazon.in")).toBe("amazon.in");
    expect(siteOf("unagi.amazon.in")).toBe("amazon.in");
    expect(siteOf("www.airbnb.co.in")).toBe("airbnb.co.in");
    expect(siteOf("shop.example.com.au")).toBe("example.com.au");
    expect(siteOf("localhost")).toBe("localhost");
  });
  it("follows the Public Suffix List, private section included, and keeps IP addresses whole", () => {
    expect(siteOf("pay.amazon.co.uk")).toBe("amazon.co.uk");
    expect(siteOf("foo.gov.in")).toBe("foo.gov.in");
    expect(siteOf("ada.github.io")).toBe("ada.github.io");
    expect(siteOf("shop.myshopify.com")).toBe("shop.myshopify.com");
    expect(siteOf("127.0.0.1")).toBe("127.0.0.1");
    expect(siteOf("[::1]")).toBe("::1");
    expect(siteOf("WWW.Example.COM.")).toBe("example.com");
  });
});

describe("isNoiseRequest", () => {
  const page = "www.amazon.in";
  it("treats first-party action requests as signal", () => {
    expect(isNoiseRequest("https://www.amazon.in/cart/add-to-cart/ref=dp_start-bbf_1_glance", page)).toBe(false);
    expect(isNoiseRequest("https://www.amazon.in/gp/cart/view.html", page)).toBe(false);
    expect(isNoiseRequest("https://login.amazon.in/ap/signin", page)).toBe(false);
  });
  it("drops telemetry on first-party subdomains (seen live on Amazon)", () => {
    expect(isNoiseRequest("https://unagi.amazon.in/1/events/com.amazon.csm.csa.prod", page)).toBe(true);
    expect(isNoiseRequest("https://fls-eu.amazon.in/1/batch/1/OE/", page)).toBe(true);
    expect(isNoiseRequest("https://aax-eu-zaz.amazon.in/x/px/abc", page)).toBe(true);
  });
  it("drops third-party traffic", () => {
    expect(isNoiseRequest("https://www.google-analytics.com/g/collect?v=2", page)).toBe(true);
    expect(isNoiseRequest("https://aax-eu.amazon-adsystem.com/e/dtb/bid", page)).toBe(true);
  });
});

describe("NetworkTracker: WebSockets (9 Nov, Wolfram|Alpha's results come as frames)", async () => {
  const { NetworkTracker } = await import("./network.js");
  const fake = () => {
    const handlers = new Map<string, (e: unknown) => void>();
    const session = { on: (event: string, fn: (e: unknown) => void) => (handlers.set(event, fn), () => handlers.delete(event)) };
    return { tracker: new NetworkTracker(session as never), emit: (event: string, e: unknown) => handlers.get(event)?.(e) };
  };

  it("tracks a socket an action opened or sent on, and leaves out third parties", () => {
    const { tracker, emit } = fake();
    const since = Date.now();
    emit("Network.webSocketCreated", { requestId: "1", url: "wss://gateway.wolframalpha.com/gateway" });
    emit("Network.webSocketCreated", { requestId: "2", url: "wss://nexus-websocket-a.intercom.io/pubsub" });
    const third = (url: string) => isNoiseRequest(url, "www.wolframalpha.com");
    expect(tracker.socketsSince(since, third).map((s) => s.url)).toEqual(["wss://gateway.wolframalpha.com/gateway"]);
    // Still connecting: busy.
    expect(tracker.socketBusy(1_000, third)).toBe(true);
    emit("Network.webSocketHandshakeResponseReceived", { requestId: "1" });
    emit("Network.webSocketFrameSent", { requestId: "1" });
    emit("Network.webSocketFrameReceived", { requestId: "1" });
    const s = tracker.socketsSince(since, third)[0]!;
    expect(s.open).toBe(true);
    expect(s.lastSent).toBeGreaterThan(0);
    expect(s.lastReceived).toBeGreaterThan(0);
    expect(tracker.socketBusy(1_000, third)).toBe(true);
    expect(tracker.socketBusy(1_000, third, Date.now() + 5_000)).toBe(false);
    // Closed: gone. An old socket that sends nothing during an action is not counted for it.
    emit("Network.webSocketClosed", { requestId: "1" });
    expect(tracker.socketsSince(since, third)).toEqual([]);
    expect(tracker.socketsSince(Date.now() + 1, third)).toEqual([]);
  });

  it("does not count sockets as pending requests", () => {
    const { tracker, emit } = fake();
    emit("Network.requestWillBeSent", { requestId: "1", type: "WebSocket", request: { url: "wss://x.example/ws", method: "GET" } });
    emit("Network.webSocketCreated", { requestId: "1", url: "wss://x.example/ws" });
    expect(tracker.pendingCount()).toBe(0);
  });
});

describe("soft blocks: a page's own data request a bot manager refused (classifyRefusal)", () => {
  const doc = "https://www.shop.example/search?q=dal";
  const api = "https://api.shop.example/listing-svc/v1/products?q=dal";
  const fetchOf = (url: string, status: number, headers: Record<string, string> = {}, body?: string) => ({ url, status, type: "Fetch", documentUrl: doc, headers, ...(body !== undefined ? { body } : {}) });
  // A CDN's own "Access Denied" (its reference entity-encoded, as such pages write it).
  const DENIED = `<HTML><HEAD><TITLE>Access Denied</TITLE></HEAD><BODY><H1>Access Denied</H1>You don't have permission to access "http&#58;&#47;&#47;api&#46;shop&#46;example&#47;" on this server.<P>Reference&#32;&#35;18&#46;2d351ab8&#46;1764400000&#46;5f3c2a1</BODY></HTML>`;

  it("first party against third party: the page's own API refused at the CDN's edge is one, an ad network's is not", () => {
    expect(classifyRefusal(fetchOf(api, 403, { Server: "AkamaiGHost" }))).toEqual({ vendor: "akamai", signal: "server: AkamaiGHost" });
    expect(classifyRefusal({ ...fetchOf(api, 403, { server: "AkamaiGHost" }), type: "XHR" })?.vendor).toBe("akamai");
    expect(classifyRefusal(fetchOf("https://cdn.adnet.example/v1/slot", 403, { server: "AkamaiGHost" }))).toBeNull();
    expect(classifyRefusal(fetchOf("https://cdn.adnet.example/v1/slot", 403, {}, DENIED))).toBeNull();
  });

  it("a signed-out 401 or a bare 403 is not one; a bot manager's 403 is, on any endpoint, and so is a marked 401", () => {
    expect(classifyRefusal(fetchOf("https://www.shop.example/api/session", 401, { "www-authenticate": "Bearer" }))).toBeNull();
    expect(classifyRefusal(fetchOf("https://www.shop.example/api/v1/account/orders", 401))).toBeNull();
    expect(classifyRefusal(fetchOf(api, 401))).toBeNull();
    expect(classifyRefusal(fetchOf(api, 403, {}, "Forbidden"))).toBeNull();
    expect(classifyRefusal(fetchOf(api, 403, { "content-type": "application/json" }, '{"error":"csrf token missing"}'))).toBeNull();
    expect(classifyRefusal(fetchOf("https://www.shop.example/api/session", 403, { "cf-mitigated": "challenge" }))).toEqual({ vendor: "cloudflare", signal: "cf-mitigated: challenge" });
    expect(classifyRefusal(fetchOf("https://www.shop.example/api/session", 401, { "x-datadome": "protected" }))?.vendor).toBe("datadome");
  });

  it("a vendor its body alone names: the CDN's Access Denied with its reference (entity-encoded), and the others' block answers", () => {
    expect(classifyRefusal(fetchOf(api, 403))).toBeNull();
    expect(classifyRefusal(fetchOf(api, 403, {}, DENIED))).toEqual({ vendor: "akamai", signal: "body: Access Denied … Reference #" });
    expect(classifyRefusal(fetchOf(api, 403, {}, '{"url":"https://geo.captcha-delivery.com/captcha/?initialCid=abc&cid=def"}'))?.vendor).toBe("datadome");
    expect(classifyRefusal(fetchOf(api, 403, {}, '{"appId":"PXabc123","jsClientSrc":"/abc123/init.js","blockScript":"/abc123/captcha/captcha.js"}'))?.vendor).toBe("human");
    expect(classifyRefusal(fetchOf(api, 403, {}, "<html><body>Request unsuccessful. Incapsula incident ID: 123-456</body></html>"))?.vendor).toBe("imperva");
    expect(classifyRefusal(fetchOf(api, 403, {}, "<title>Attention Required!</title><h1>Sorry, you have been blocked</h1><p>Cloudflare Ray ID: 8d3f1a2b3c4d5e6f</p>"))?.vendor).toBe("cloudflare");
  });

  it("each vendor's headers, and AWS WAF's own statuses", () => {
    expect(classifyRefusal(fetchOf(api, 405, { "x-amzn-waf-action": "captcha" }))).toEqual({ vendor: "aws-waf", signal: "x-amzn-waf-action: captcha" });
    expect(classifyRefusal(fetchOf(api, 202, { "x-amzn-waf-action": "challenge" }))?.vendor).toBe("aws-waf");
    expect(classifyRefusal(fetchOf(api, 202))).toBeNull();
    expect(classifyRefusal(fetchOf(api, 405))).toBeNull();
    expect(classifyRefusal(fetchOf(api, 403, { "x-dd-b": "1" }))?.vendor).toBe("datadome");
    expect(classifyRefusal(fetchOf(api, 403, { "x-px-block": "1" }))?.vendor).toBe("human");
    expect(classifyRefusal(fetchOf(api, 429, { "x-kpsdk-ct": "abc" }))?.vendor).toBe("kasada");
    expect(classifyRefusal(fetchOf(api, 403, { "X-Iinfo": "8-123-0 0NNN" }))?.vendor).toBe("imperva");
    // An origin's own 403 through a CDN names no vendor of its own: none.
    expect(classifyRefusal(fetchOf(api, 403, { server: "cloudflare", "cf-ray": "8d3f1a2b3c4d5e6f-AMS" }, "Forbidden"))).toBeNull();
    // A 200 is never one, whatever it carries.
    expect(classifyRefusal(fetchOf(api, 200, { server: "AkamaiGHost" }))).toBeNull();
  });

  it("a bare 429 is a rate limit off account endpoints; a page load, a script and telemetry are never one", () => {
    expect(classifyRefusal(fetchOf(api, 429))).toEqual({ signal: "429" });
    expect(classifyRefusal(fetchOf("https://www.shop.example/api/session", 429))).toBeNull();
    expect(classifyRefusal({ ...fetchOf("https://www.shop.example/search", 403, { server: "AkamaiGHost" }), type: "Document" })).toBeNull();
    expect(classifyRefusal({ ...fetchOf("https://www.shop.example/app.js", 403, { server: "AkamaiGHost" }), type: "Script" })).toBeNull();
    expect(classifyRefusal(fetchOf("https://www.shop.example/analytics/collect", 403, { server: "AkamaiGHost" }))).toBeNull();
  });
});

describe("NetworkTracker: soft blocks recorded from the page's own requests", () => {
  const fake = (bodies: Record<string, string> = {}) => {
    const handlers = new Map<string, (e: unknown) => void>();
    const reads: string[] = [];
    const session = {
      on: (event: string, fn: (e: unknown) => void) => (handlers.set(event, fn), () => handlers.delete(event)),
      send: async (method: string, p: { requestId: string }) => {
        if (method !== "Network.getResponseBody") throw new Error(method);
        reads.push(p.requestId);
        if (!(p.requestId in bodies)) throw new Error("No resource with given identifier found");
        return { body: bodies[p.requestId]!, base64Encoded: false };
      },
    };
    const tracker = new NetworkTracker(session as never);
    const emit = (event: string, e: unknown) => handlers.get(event)?.(e);
    const doc = "https://www.shop.example/search";
    const request = (id: string, url: string, status: number, headers: Record<string, string> = {}, type = "Fetch") => {
      emit("Network.requestWillBeSent", { requestId: id, type, frameId: "MAIN", loaderId: "DOC1", documentURL: doc, request: { url, method: "GET" } });
      emit("Network.responseReceived", { requestId: id, type, response: { url, status, headers } });
    };
    return { tracker, emit, request, reads };
  };
  const DENIED = "<H1>Access Denied</H1>You don't have permission to access this.<P>Reference #18.2d351ab8.1764400000.5f3c2a1";

  it("a refusal its headers name is recorded at once, with the document that made it", () => {
    const { tracker, request, reads } = fake();
    request("1", "https://www.shop.example/listing-svc/v1/products", 403, { server: "AkamaiGHost" });
    expect(tracker.refusalsSince()).toMatchObject([{ url: "https://www.shop.example/listing-svc/v1/products", status: 403, vendor: "akamai", frameId: "MAIN", loaderId: "DOC1" }]);
    expect(reads).toEqual([]);
  });

  it("a bare 403 is read once it has finished, and recorded only when its body names a bot manager", async () => {
    const { tracker, emit, request, reads } = fake({ "1": DENIED, "2": '{"error":"forbidden"}' });
    request("1", "https://www.shop.example/listing-svc/v1/products", 403);
    request("2", "https://www.shop.example/api/v1/flags", 403);
    expect(tracker.refusalsSince()).toEqual([]);
    emit("Network.loadingFinished", { requestId: "1", encodedDataLength: 711 });
    emit("Network.loadingFinished", { requestId: "2", encodedDataLength: 21 });
    await tracker.refusalsRead();
    expect(reads.sort()).toEqual(["1", "2"]);
    expect(tracker.refusalsSince()).toMatchObject([{ status: 403, vendor: "akamai", signal: "body: Access Denied … Reference #" }]);
  });

  it("a body the page never read (no loadingFinished) is asked for when a caller waits; a long body is never read", async () => {
    const { tracker, emit, request, reads } = fake({ "1": DENIED, "2": DENIED });
    request("1", "https://www.shop.example/listing-svc/v1/products", 403);
    request("2", "https://www.shop.example/listing-svc/v1/facets", 403);
    emit("Network.loadingFinished", { requestId: "2", encodedDataLength: 200_000 });
    // Answered just now: left for its loadingFinished.
    await tracker.refusalsRead(1_000);
    expect(reads).toEqual([]);
    await tracker.refusalsRead(1_000, Date.now() + 500);
    expect(reads).toEqual(["1"]);
    expect(tracker.refusalsSince().map((r) => r.url)).toEqual(["https://www.shop.example/listing-svc/v1/products"]);
  });

  it("a signed-out 401 and another site's refusal are neither recorded nor read; a bare 429 is recorded and named by its body", async () => {
    const { tracker, emit, request, reads } = fake({ "3": '{"url":"https://geo.captcha-delivery.com/captcha/?cid=x"}' });
    request("1", "https://www.shop.example/api/session", 401);
    request("2", "https://cdn.adnet.example/slot", 403, { server: "AkamaiGHost" });
    emit("Network.loadingFinished", { requestId: "1", encodedDataLength: 30 });
    emit("Network.loadingFinished", { requestId: "2", encodedDataLength: 300 });
    request("3", "https://www.shop.example/api/v1/list", 429);
    expect(tracker.refusalsSince()).toMatchObject([{ status: 429, signal: "429" }]);
    expect(tracker.refusalsSince()[0]!.vendor).toBeUndefined();
    emit("Network.loadingFinished", { requestId: "3", encodedDataLength: 60 });
    await tracker.refusalsRead();
    expect(reads).toEqual(["3"]);
    expect(tracker.refusalsSince()).toMatchObject([{ status: 429, vendor: "datadome" }]);
  });
});
