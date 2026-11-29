import { describe, expect, it } from "vitest";
import { failureLines, isRetryLabel, RepeatFailures, repeatFailureNudge, statusLine } from "./repeat-failure.js";

describe("a document's own answer counts as the site failing (row 8)", () => {
  it("a 5xx or a failed load is a failure line; other answers are not", () => {
    expect(statusLine(503)).toBe("the server answered 503");
    expect(statusLine(undefined, "net::ERR_CONNECTION_RESET")).toBe("the page failed to load (net::err_connection_reset)");
    expect(statusLine(200)).toBeNull();
    expect(statusLine(404)).toBeNull();
    expect(statusLine(undefined, "net::ERR_ABORTED")).toBeNull();
  });

  it("a server error page with no known words counts on every turn that loaded it, and nudges at the third", () => {
    const r = new RepeatFailures();
    const turn = { site: "shop.test", before: [], after: [], loaded: true, retried: false, status: 502 };
    expect(r.turn(turn)).toEqual([]);
    expect(r.turn(turn)).toEqual([]);
    expect(r.turn(turn)).toEqual([{ site: "shop.test", text: "the server answered 502", times: 3 }]);
    expect(r.failing()).toEqual([{ site: "shop.test", text: "the server answered 502", times: 3 }]);
  });

  it("only a turn that loaded the document counts its status (a page left as it was counts once)", () => {
    const r = new RepeatFailures();
    r.turn({ site: "shop.test", before: [], after: [], loaded: true, retried: false, status: 503 });
    for (let i = 0; i < 4; i++) r.turn({ site: "shop.test", before: [], after: [], loaded: false, retried: false, status: 503 });
    expect(r.failing(1)).toEqual([{ site: "shop.test", text: "the server answered 503", times: 1 }]);
  });
});

describe("failureLines", () => {
  it("reads a site's own failure messages, in English and other languages", () => {
    const page = [
      "Bengaluru", "New Delhi", "Oops, something went wrong.", "No results returned.", "We couldn’t load the prices. Please try again later.",
      "Une erreur s'est produite", "Se ha producido un error", "Ein Fehler ist aufgetreten", "エラーが発生しました", "Service temporarily unavailable",
    ].join("\n");
    expect(failureLines(page)).toEqual(["oops, something went wrong.", "no results returned.", "we couldn’t load the prices. please try again later.", "une erreur s'est produite", "se ha producido un error", "ein fehler ist aufgetreten"]);
  });
  it("leaves pages that only talk about errors, and ordinary results", () => {
    const page = [
      "Error handling in Java: what to do when something went wrong in a thread pool and how the executor reports it to callers, with examples of retry policies and back-off strategies.",
      "No results for “blue lamp”. Try another search.",
      "Errors and omissions excepted",
      "3 results",
      "Retry policies",
      "Try again",
    ].join("\n");
    expect(failureLines(page)).toEqual([]);
  });
  it("reads \"something's not right\" as the site's message, never a shop's footer offering help (28 Nov)", () => {
    expect(failureLines(["Oops, something's not right", "Something isn’t working", "Sorry, something is not right. Please refresh."].join("\n"))).toEqual(["oops, something's not right", "something isn’t working", "sorry, something is not right. please refresh."]);
    expect(failureLines(["If something isn't right with your order, contact us", "Tell us if something's not right", "Is something not right? Chat with support"].join("\n"))).toEqual([]);
  });
});

describe("isRetryLabel", () => {
  it("knows retry controls", () => {
    for (const l of ["Try again", "Retry", "Reload", "Refresh results", "Réessayer", "Erneut versuchen", "再試行"]) expect(isRetryLabel(l)).toBe(true);
    for (const l of ["Search", "Done", "Sort by price", "Retrieve booking"]) expect(isRetryLabel(l)).toBe(false);
  });
});

describe("RepeatFailures", () => {
  const OOPS = "oops, something went wrong.";
  const t = (o: Partial<Parameters<RepeatFailures["turn"]>[0]> = {}) => ({ site: "google.com", before: [], after: [OOPS], loaded: false, retried: false, ...o });

  it("reports a site's message once it has come back three times, and every time after", () => {
    const r = new RepeatFailures();
    expect(r.turn(t())).toEqual([]); // a search: the message appears
    expect(r.turn(t({ before: [OOPS], retried: true }))).toEqual([]); // "Try again": it is back
    expect(r.turn(t())).toEqual([{ site: "google.com", text: OOPS, times: 3 }]); // redone and searched again
    expect(r.turn(t({ loaded: true, before: [OOPS] }))).toEqual([{ site: "google.com", text: OOPS, times: 4 }]);
    // Another site is counted on its own.
    expect(r.turn(t({ site: "kayak.com" }))).toEqual([]);
  });

  it("does not count a message that stays on the page while the agent works", () => {
    const r = new RepeatFailures();
    const FORM = "an error occurred";
    expect(r.turn(t({ after: [FORM] }))).toEqual([]);
    for (let i = 0; i < 10; i++) expect(r.turn(t({ before: [FORM], after: [FORM] }))).toEqual([]);
    // Gone, then back: that counts.
    expect(r.turn(t({ before: [FORM], after: [] }))).toEqual([]);
    expect(r.turn(t({ after: [FORM] }))).toEqual([]);
    expect(r.turn(t({ before: [FORM], after: [FORM], loaded: true }))).toMatchObject([{ times: 3 }]);
  });

  it("lists each site that kept failing with its most repeated message", () => {
    const r = new RepeatFailures();
    for (let i = 0; i < 4; i++) r.turn(t({ after: [OOPS] }));
    for (let i = 0; i < 3; i++) r.turn(t({ after: ["no results returned."] }));
    r.turn(t({ site: "kayak.com" }));
    // Shown to the check from the second time (FAILURE_SHOWN); the executor's nudge waits for the third.
    expect(r.failing()).toEqual([{ site: "google.com", text: OOPS, times: 4 }]);
    r.turn(t({ site: "kayak.com" }));
    expect(r.failing()).toEqual([{ site: "google.com", text: OOPS, times: 4 }, { site: "kayak.com", text: OOPS, times: 2 }]);
    expect(r.failing(3)).toEqual([{ site: "google.com", text: OOPS, times: 4 }]);
  });

  it("counts each message on its own", () => {
    const r = new RepeatFailures();
    expect(r.turn(t({ after: ["a"] }))).toEqual([]);
    expect(r.turn(t({ after: ["b"] }))).toEqual([]);
    expect(r.turn(t({ after: ["c"] }))).toEqual([]);
    expect(r.turn(t({ after: ["a"] }))).toEqual([]);
    expect(r.turn(t({ after: ["a", "b"] }))).toEqual([{ site: "google.com", text: "a", times: 3 }]);
  });

  it("tells the model to stop retrying and to switch sites or report", () => {
    const n = repeatFailureNudge({ site: "google.com", text: OOPS, times: 3 });
    expect(n).toContain('google.com has answered "oops, something went wrong." 3 times');
    expect(n).toContain("Do not repeat those steps on google.com");
    expect(n).toContain("another site");
    expect(n).toContain("done(success=false)");
  });
});
