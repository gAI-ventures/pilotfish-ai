import { describe, expect, it } from "vitest";
import type { SnapNode } from "@pilotfish/perception";
import {
  CommitGuard,
  commitKindOf,
  commitOutcome,
  datesIn,
  keepPersonWords,
  mismatchLine,
  namedThrough,
  pageDates,
  personWordsOf,
  placeOf,
  precommitFact,
  quantitiesIn,
  quantityShown,
  quoteOnPage,
  recipientsIn,
  regionText,
  removalCheck,
  removalLine,
  requestOf,
  verifyBeforeCommit,
  wantsOf,
  ymdOf,
  type FieldModel,
  type PageFacts,
  type PersonWords,
} from "./precommit.js";

const TODAY = { y: 2026, m: 11, d: 19 };

/** A page at a final step: the control, the region around it, the page, its amount. */
function facts(near: string, o: Partial<PageFacts> = {}): PageFacts {
  return { control: o.control ?? "Pay & Confirm Booking", near, page: o.page ?? near, amount: o.amount ?? null, today: o.today ?? TODAY, ...(o.host ? { host: o.host } : {}) };
}

/** A session as a host writes it: earlier turns, what the person said and answered, then the newest message. */
const SESSION = [
  "This continues a session with the person. Earlier in it (newest last):",
  "1. Task: login and tell me my last 5 booking dates",
  "   Asked \"Which account?\", the person answered: the work one",
  "   Outcome: done: 5 bookings, all at Northgate Tower.",
  "2. Task: book northgate for me today, at checkout apply the best coupon",
  "   Outcome: done: booked Northgate Tower, Hillside for 16 Nov, 675 credits.",
  "3. Task: book lvp for today and apply coupon",
  "   The person said: use my credits",
  "   Outcome: not finished: paused at sign-in.",
  "The browser is reopened at https://desks.example/checkout.",
  "",
  "Now: Continue the task from where you left off.",
  "",
  "WHERE THE PERSON IS (their own setting, …): Riverside, Bengaluru",
].join("\n");

describe("the person's words for a session", () => {
  it("reads every turn's own message, what they said and answered, and the newest, never an outcome or a host line", () => {
    const w = personWordsOf(SESSION);
    expect(w.earlier).toEqual(["login and tell me my last 5 booking dates", "book northgate for me today, at checkout apply the best coupon", "book lvp for today and apply coupon", "use my credits"]);
    expect(w.answers).toEqual(["the work one"]);
    expect(w.newest).toBe("Continue the task from where you left off.");
    // A plain task is the newest message itself.
    expect(personWordsOf("order 2 l of milk")).toEqual({ newest: "order 2 l of milk" });
  });

  it("the request a final step serves is the latest one asking for a step; a continue or a correction carries it on", () => {
    const w = personWordsOf(SESSION);
    expect(requestOf(w).request).toBe("book lvp for today and apply coupon");
    // "Continue …" names nothing of its own: the request's own name stands (each of its words had become a name, 19 Nov).
    expect(namedThrough("book lvp for today and apply coupon", ["Continue the task from where you left off."])).toEqual(["lvp"]);
    expect(namedThrough("book northgate for me today", ["no, the lvp one"])).toEqual(["lvp"]);
    expect(namedThrough("book northgate for me today", ["no, the lvp one", "try again"])).toEqual(["lvp"]);
    expect(namedThrough("book northgate for me today", ["it's in Bengaluru"])).toEqual(["northgate"]);
    // A request that names nothing at all is for what the latest earlier request named; one naming its own thing is not.
    const item = (p: PersonWords) => wantsOf("pay", p, TODAY).find((x) => x.field === "item")?.want;
    expect(item({ earlier: ["book northgate for me today"], newest: "book the same for tomorrow" })).toBe("northgate");
    expect(item({ newest: "book lvp for today", during: ["yes go ahead and pay"] })).toBe("lvp");
    expect(item({ earlier: ["book lvp for today"], newest: "now pay my electricity bill" })).toBeUndefined();
    expect(item({ earlier: ["login and tell me my last 5 booking dates"], newest: "go ahead and pay" })).toBeUndefined();
    // A name the plan wrote (an earlier turn's place) is never what the step is checked against when the person named one.
    const wants = wantsOf("pay", w, TODAY, { target: "Northgate Tower, Hillside" });
    expect(wants.find((x) => x.field === "item")).toMatchObject({ want: "lvp", words: ["lvp"] });
    expect(wants.find((x) => x.field === "date")).toMatchObject({ want: "today" });
  });
});

describe("deterministic matching", () => {
  const book = (msg: string): PersonWords => ({ newest: msg });

  it("names: case and punctuation, initials with stops, a plural; shown only elsewhere on the page proves nothing", async () => {
    expect((await verifyBeforeCommit("pay", book("book kpt for today"), facts("K.P.T. Lakeside, Westfield · Day pass · 19 Nov"))).verdict).toBe("match");
    expect((await verifyBeforeCommit("pay", book("Book the LVP desk"), facts("lvp lakeview plaza — desk, 19 Nov"))).verdict).toBe("match");
    expect((await verifyBeforeCommit("pay", book("order wireless headphones"), facts("Sony WH-1000XM5 Wireless Headphone · Qty 1 · $299"))).verdict).toBe("match");
    // The person's name for the place is only in a "nearby" list outside the step's region.
    const r = await verifyBeforeCommit("pay", book("book kpt for today"), facts("Northgate Tower, Hillside · Day pass · 19 Nov · ₹675", { page: "Northgate Tower, Hillside · Day pass · 19 Nov · ₹675\n\nOther spaces near you: KPT Lakeside" }));
    expect(r.verdict).toBe("not_shown");
    expect(r.fields.find((f) => f.field === "item")).toEqual({ field: "item", want: "kpt", verdict: "not_shown", by: "rule" });
    expect(r.fields.find((f) => f.field === "date")).toMatchObject({ want: "today", verdict: "match" });
  });

  it("a plural is shown by its singular, and counts and \"all\" are no names", async () => {
    expect((await verifyBeforeCommit("pay", book("order 2 fizzy colas with cod"), facts("Fizzy Cola 300 ml × 2 · ₹80", { control: "Place order" }))).verdict).toBe("match");
    expect((await verifyBeforeCommit("delete", book("empty the cart: remove all three items"), facts("Cart · 3 items", { control: "Remove all" }))).verdict).toBe("nothing_named");
  });

  it("a name that is the site's own is shown by being on the site", async () => {
    const r = await verifyBeforeCommit("cancel", book("cancel my Streamly subscription"), facts("Cancel membership? You will lose access on Dec 1.", { control: "Finish cancellation", host: "www.streamly.example" }));
    expect(r.verdict).toBe("match");
  });

  it("amounts: currency symbols and separators against a limit the person gave; over it or in another currency is a mismatch", async () => {
    const pay = (amount: PageFacts["amount"]) => verifyBeforeCommit("pay", book("order the blue lamp, pay with my saved card, under ₹2,000"), facts("Blue lamp · Qty 1", { amount, control: "Pay now" }));
    expect((await pay({ value: 1999, currency: "INR", text: "₹1,999.00" })).verdict).toBe("match");
    const over = await pay({ value: 2450, currency: "INR", text: "₹2,450" });
    expect(over).toMatchObject({ verdict: "mismatch", personOnly: true });
    expect(over.line).toBe("It asks ₹2,450; you said up to ₹2,000.");
    expect((await pay({ value: 20, currency: "USD", text: "$20.00" })).verdict).toBe("mismatch");
    expect((await pay(null)).line).toContain("could not be read");
  });

  it("dates in several formats, relative words, and a different date in the step's region", async () => {
    for (const shown of ["2026-11-19", "Nov 19, 2026", "19/11/2026", "Thu, 19 Nov", "19th November", "Today"]) {
      expect((await verifyBeforeCommit("pay", book("book northgate for today"), facts(`Northgate Tower · ${shown} · Day pass`))).verdict, shown).toBe("match");
    }
    expect((await verifyBeforeCommit("pay", book("book northgate tomorrow"), facts("Northgate Tower · 20 Nov · Day pass"))).verdict).toBe("match");
    expect((await verifyBeforeCommit("pay", book("book northgate on 21/11"), facts("Northgate Tower · Sat, 21 Nov 2026"))).verdict).toBe("match");
    const other = await verifyBeforeCommit("pay", book("book northgate tomorrow"), facts("Northgate Tower · 19 Nov (Today) · Day pass"));
    expect(other.verdict).toBe("mismatch");
    expect(other.fields.find((f) => f.field === "date")).toMatchObject({ verdict: "mismatch", quote: expect.stringContaining("19 Nov") });
    // "today" with no date on the page (a grocery order): nothing to compare.
    expect((await verifyBeforeCommit("pay", book("order farmco milk today"), facts("Farmco Fresh Milk 1 L · ₹56"))).verdict).toBe("match");
    expect(datesIn("next friday", TODAY).map((d) => d.dates)).toEqual([[{ y: 2026, m: 11, d: 20 }, { y: 2026, m: 11, d: 27 }]]);
    // A weekday written with its date is that date's (a held-out flight booking made on a Saturday: "Saturday 5
    // December 2026" had read as today too, and the matching payment page as another date).
    const saturday = { y: 2026, m: 11, d: 28 };
    expect(datesIn("fly on Saturday 5 December 2026, departing 10:25", saturday).map((d) => d.said)).toEqual(["5 December 2026"]);
    expect((await verifyBeforeCommit("pay", book("Book flight XY 123 on Saturday 5 December 2026"), facts("Flight XY 123 · Sat, 05 Dec 2026 · 10:25", { today: saturday, control: "Pay now" }))).verdict).toBe("match");
    // A weekday that is today may mean today or a week on.
    expect(datesIn("on saturday", saturday)[0]!.dates).toEqual([saturday, { y: 2026, m: 12, d: 5 }]);
    expect(pageDates("Valid till 3 Jan", TODAY)[0]!.dates[0]).toEqual({ y: 2027, m: 1, d: 3 });
    expect(ymdOf("Thursday, November 19, 2026")).toEqual(TODAY);
  });

  it("quantities: units of one measure, a pack size times a count, a count after its label", async () => {
    expect(quantitiesIn("add 2 l of farmco milk and 500 g paneer, 3 tickets, two adults, x2")).toEqual([
      { said: "2 l", value: 2, unit: "l" },
      { said: "500 g", value: 0.5, unit: "kg" },
      { said: "3 tickets", value: 3, unit: "ticket" },
      { said: "two adults", value: 2, unit: "adult" },
      { said: "x2", value: 2, unit: "unit" },
    ]);
    expect(quantityShown({ value: 2, unit: "l" }, "Farmco Gold 1 L × 2")).toBe(true);
    expect(quantityShown({ value: 2, unit: "l" }, "2 x 1 ltr Farmco Gold")).toBe(true);
    expect(quantityShown({ value: 0.5, unit: "kg" }, "Paneer 0.5 kg")).toBe(true);
    expect(quantityShown({ value: 3, unit: "ticket" }, "Tickets: 3")).toBe(true);
    expect(quantityShown({ value: 2, unit: "l" }, "Farmco Gold 1 L")).toBe(false);
    const r = await verifyBeforeCommit("pay", book("order 2 l of farmco gold milk with cod"), facts("Farmco Gold Full Cream Milk 1 L · Qty 1 · ₹68", { control: "Place order" }));
    expect(r.verdict).toBe("not_shown");
    expect(r.line).toBe("The page does not show the quantity 2 l, which you asked for.");
  });

  it("a recipient: an email exactly, a name after to / message / reply … from", async () => {
    expect(recipientsIn("Send an email to Ada saying the report is late")).toEqual(["ada"]);
    expect(recipientsIn("Reply to the latest email from Ada saying yes, Thursday works")).toEqual(["ada"]);
    expect(recipientsIn("Transfer 500 rupees to Ravi on PayApp, go ahead")).toEqual(["ravi"]);
    expect(recipientsIn("email bob@example.com the invoice")).toEqual(["bob@example.com"]);
    // The sentence's full stop is not part of the address (it was: "ada@example.com." was never on any page).
    expect(recipientsIn("Name: Ada Lovelace. Email: ada@example.com. Submit it.")).toEqual(["ada@example.com"]);
    expect(recipientsIn("write to ops@mail.shop.test.")).toEqual(["ops@mail.shop.test"]);
    expect(recipientsIn("Post 'We are hiring' on my profile")).toEqual([]);
    expect((await verifyBeforeCommit("send", book("Send an email to Ada saying hi"), facts("To: Ada Lovelace <ada@mail.example.com>\nSubject: hi", { control: "Send" }))).verdict).toBe("match");
    const wrong = await verifyBeforeCommit("send", book("Send an email to Ada saying hi"), facts("To: Grace Hopper\nSubject: hi", { control: "Send" }));
    expect(wrong.verdict).toBe("not_shown");
    expect(wrong.note).toBe("The page does not show ada, which the person asked for.");
  });

  it("nothing named: nothing to check, and a read of the whole conversation finds no request", async () => {
    expect((await verifyBeforeCommit("pay", book("just order it for me"), facts("Checkout · ₹158"))).verdict).toBe("nothing_named");
    expect((await verifyBeforeCommit("send", book("Post 'We are hiring' on my profile"), facts("Post"))).verdict).toBe("nothing_named");
  });
});

describe("the mismatch in plain words", () => {
  it("names what the page shows against what was asked, to the person and about them", () => {
    const bad = [{ field: "item" as const, want: "workspace a", verdict: "mismatch" as const, quote: "Workspace B, Location 2", by: "model" as const }];
    expect(mismatchLine(bad, { amount: { value: 675, currency: "INR", text: "₹675" } }, "you")).toBe("The page shows “Workspace B, Location 2”, ₹675; you asked for workspace a.");
    expect(mismatchLine(bad, { amount: null }, "the person")).toBe("The page shows “Workspace B, Location 2”; the person asked for workspace a.");
    const two = [
      { field: "date" as const, want: "tomorrow", verdict: "mismatch" as const, quote: "19 Nov (Today)", by: "rule" as const },
      { field: "item" as const, want: "lvp", verdict: "not_shown" as const, by: "rule" as const },
    ];
    expect(mismatchLine(two, { amount: null }, "you")).toBe("The page shows the date “19 Nov (Today)”; you asked for the date tomorrow. The page does not show lvp, which you asked for.");
  });
});

describe("the model settles only what the rules cannot, and only with the page's own words", () => {
  const near = "Cowork Hub · Harbor One · Eastside · Day pass · 19 Nov · 675 credits";
  const ask = (answer: Awaited<ReturnType<FieldModel>>) => {
    const calls: Parameters<FieldModel>[0][] = [];
    const model: FieldModel = async (q) => (calls.push(q), answer);
    return { model, calls };
  };

  it("a match or mismatch counts only with a quote found on the page; the person's words go to it scrubbed", async () => {
    const m = ask([{ field: "item", verdict: "mismatch", page_shows: "Harbor One · Eastside" }]);
    const r = await verifyBeforeCommit("pay", { newest: "book kpt for today, my pin is 4321" }, facts(near), { model: m.model, scrub: (t) => t.replace("4321", "{{pin}}") });
    expect(r).toMatchObject({ verdict: "mismatch", line: "The page shows “Harbor One · Eastside”; you asked for kpt." });
    expect(m.calls).toHaveLength(1);
    expect(m.calls[0]!.fields).toEqual([{ field: "item", want: "kpt" }]);
    expect(m.calls[0]!.request).toContain("{{pin}}");
    expect(m.calls[0]!.request).not.toContain("4321");
    // A made-up quote is not trusted: the rules' reading stands.
    const made = await verifyBeforeCommit("pay", { newest: "book kpt for today" }, facts(near), { model: ask([{ field: "item", verdict: "match", page_shows: "KPT Lakeside" }]).model });
    expect(made.verdict).toBe("not_shown");
    // A match the page backs (another name for it the rules cannot see: the place's name in the site's language) goes ahead.
    const ok = await verifyBeforeCommit("pay", { newest: "book the lighthouse desk" }, facts("Le Phare Tower · Day pass · 19 Nov"), { model: ask([{ field: "item", verdict: "match", page_shows: "Le Phare Tower" }]).model });
    expect(ok.verdict).toBe("match");
    // Decided by the rules: no call at all.
    const none = ask(null);
    expect((await verifyBeforeCommit("pay", { newest: "book harbor one for today" }, facts(near), { model: none.model })).verdict).toBe("match");
    expect(none.calls).toHaveLength(0);
    expect(quoteOnPage("harbor one eastside", near)).toBe(true);
  });
});

describe("a cart removal of what the person wants kept (6 Nov)", () => {
  const words: PersonWords = { earlier: ["also add 2 l of farmco milk to cart and the address is home"], newest: "no, I want the full cream one instead of the toned milk" };

  it("the newest words that name the row's item decide: what they want gone goes, what they want stays", () => {
    expect(removalCheck(words, "Farmco Fresh Toned Milk 1 L ₹56")).toMatchObject({ verdict: "match" });
    const keep = removalCheck(words, "Farmco Gold Homogenised Standardised Full Cream Milk 1 ltr ₹68")!;
    expect(keep).toMatchObject({ field: "keep", verdict: "mismatch", want: "full cream" });
    expect(removalLine(keep, "you")).toBe("This takes “Farmco Gold Homogenised Standardised Full Cream Milk 1 ltr ₹68” out of the cart; you asked to keep full cream.");
    expect(removalCheck(words, "Brown bread 400 g")).toBeNull();
    expect(removalCheck({ newest: "don't remove the bread, take out the eggs" }, "Brown bread 400 g")).toMatchObject({ verdict: "mismatch" });
    expect(removalCheck({ newest: "don't remove the bread, take out the eggs" }, "Farm eggs x6")).toMatchObject({ verdict: "match" });
  });

  it("\"swap X for Y, keep the rest\": X goes; Y and the rest stay; a list of items wanted is read item by item", () => {
    const swap: PersonWords = { earlier: ["add 2 × Basmati Rice 1 kg and 1 × Olive Oil 500 ml to my basket"], newest: "Actually, swap the olive oil for Sunflower Oil 1 L — keep the rest." };
    expect(removalCheck(swap, "Olive Oil 500 ml × 1 · ₹520")).toMatchObject({ verdict: "match" });
    expect(removalCheck(swap, "Basmati Rice 1 kg × 2 · ₹280")).toMatchObject({ verdict: "mismatch", want: "the rest" });
    expect(removalCheck(swap, "Sunflower Oil 1 L × 1 · ₹180")).toMatchObject({ verdict: "mismatch", want: "sunflower oil" });
    // Without "keep the rest", an item no message names is the run's own call; the earlier "add" still protects its items.
    const plain: PersonWords = { earlier: ["add 2 × Basmati Rice 1 kg and 1 × Olive Oil 500 ml to my basket"], newest: "replace the olive oil with sunflower oil" };
    expect(removalCheck(plain, "Olive Oil 500 ml × 1")).toMatchObject({ verdict: "match" });
    expect(removalCheck(plain, "Basmati Rice 1 kg × 2")).toMatchObject({ verdict: "mismatch", want: "basmati rice" });
    expect(removalCheck(plain, "Brown bread 400 g")).toBeNull();
    // Asking for fewer of an item is asking for its minus.
    expect(removalCheck({ earlier: ["add 2 × Basmati Rice 1 kg"], newest: "reduce the rice to one pack" }, "Basmati Rice 1 kg × 2")).toMatchObject({ verdict: "match" });
  });
});

describe("after a final step", () => {
  it("an error page, a failed request or a timeout is a failure or unclear; a page that did not change is unclear; a confirmation is ok", () => {
    expect(commitOutcome({ isError: false, changed: true }, "Checkout\nPayment failed. Please try again.", "Checkout")).toMatchObject({ result: "failed" });
    expect(commitOutcome({ isError: false, changed: true }, "Oops, something went wrong", "Checkout")).toMatchObject({ result: "failed" });
    expect(commitOutcome({ isError: true, message: "click failed (timeout): the page did not answer" }, "")).toMatchObject({ result: "unclear" });
    expect(commitOutcome({ isError: true, message: "click failed (stale)" }, "")).toMatchObject({ result: "failed" });
    expect(commitOutcome({ isError: false, changed: false }, "Checkout\nPay ₹675", "Checkout\nPay ₹675")).toMatchObject({ result: "unclear", why: "nothing on the page changed" });
    expect(commitOutcome({ isError: false, changed: true, writesFailed: true }, "Checkout", "Checkout")).toMatchObject({ result: "failed" });
    expect(commitOutcome({ isError: false, changed: true }, "Thank you for your order! Order number 1234", "Checkout")).toMatchObject({ result: "ok" });
    // A failure line already on the page before the press is not this step's.
    expect(commitOutcome({ isError: false, changed: true }, "Something went wrong loading offers\nBooking confirmed", "Something went wrong loading offers")).toMatchObject({ result: "ok" });
  });

  it("a run's guard sends back a mismatch once, and remembers a failed step until a press of it goes through", () => {
    const g = new CommitGuard();
    expect(g.firstSendBack("desks.example", "pay", "x")).toBe(true);
    expect(g.firstSendBack("desks.example", "pay", "x")).toBe(false);
    expect(g.firstSendBack("desks.example", "pay", "y")).toBe(true);
    g.recordFailed("desks.example", "pay", "Pay ₹675", "the page said “Payment failed”");
    expect(g.failedAt("desks.example", "pay")).toMatchObject({ label: "Pay ₹675" });
    expect(g.failedAt("desks.example", "send")).toBeUndefined();
    g.clearFailed("desks.example", "pay");
    expect(g.failedAt("desks.example", "pay")).toBeUndefined();
  });

  it("decisions name their final step; facts for the end check say what was found and done", () => {
    expect(commitKindOf({ kind: "confirm", write: "pay" })).toBe("pay");
    expect(commitKindOf({ kind: "allow", write: "send" })).toBe("send");
    expect(commitKindOf({ kind: "allow", cartEdit: true })).toBe("cart_remove");
    expect(commitKindOf({ kind: "allow" })).toBeNull();
    expect(
      precommitFact({ type: "precommit", kind: "pay", phase: "before", verdict: "mismatch", action: "sent_back", control: "Pay ₹675", host: "desks.example", fields: [{ field: "item", want: "lvp", verdict: "mismatch", quote: "Northgate Tower", by: "model" }] }),
    ).toBe("Before “Pay ₹675” on desks.example the page did not match the person's words (item “lvp”: mismatch (the page shows “Northgate Tower”)): not pressed; the executor was sent back to fix it.");
    expect(precommitFact({ type: "precommit", kind: "pay", phase: "after", verdict: "unclear", action: "recorded", control: "Place order", host: "shop.example", fields: [], why: "nothing on the page changed" })).toBe(
      "“Place order” on shop.example was pressed and its result was unclear (nothing on the page changed): it was not pressed again without the person.",
    );
  });
});

describe("the plan keeps the person's words across turns", () => {
  it("where the plan says otherwise: its target for another place gives way to their name, another date or quantity to theirs, as they wrote it", () => {
    const w: PersonWords = { earlier: ["book northgate for me today"], newest: "book lvp for tomorrow" };
    const kept = keepPersonWords({ constraints: ["Northgate Tower, Hillside", "19 Nov 2026"], target: "Northgate Tower, Hillside" }, w, TODAY);
    expect(kept.constraints).toEqual(["Northgate Tower, Hillside", "19 Nov 2026", "lvp", "tomorrow"]);
    expect(kept).toMatchObject({ target: "", planSaid: "Northgate Tower, Hillside", kept: ["lvp", "tomorrow"] });
    // A plan that keeps them is left as it is.
    expect(keepPersonWords({ constraints: ["LVP Lakeview Plaza", "20 Nov 2026"], target: "LVP Lakeview Plaza, Riverside" }, w, TODAY)).toEqual({ constraints: ["LVP Lakeview Plaza", "20 Nov 2026"], target: "LVP Lakeview Plaza, Riverside", kept: [] });
    // One that only leaves a value out keeps its own wording (the planner's measured defaults stay).
    expect(keepPersonWords({ constraints: [] }, { newest: "order 2 l of farmco gold milk with cod" }, TODAY).kept).toEqual([]);
    expect(keepPersonWords({ constraints: ["Farmco Gold milk", "1 l"] }, { newest: "order 2 l of farmco gold milk with cod" }, TODAY).kept).toEqual(["2 l"]);
    // A correction swaps the item and keeps the quantity of the request it corrects (6 Nov: "add one unit").
    const swap = keepPersonWords({ constraints: ["full cream milk"] }, { earlier: ["add 2 l of farmco milk to the cart"], newest: "no add full cream one pls" }, TODAY);
    expect(swap.kept).toEqual(["2 l"]);
    // A read task's plan is its own business.
    expect(keepPersonWords({ constraints: [] }, { newest: "what does lvp charge for a day pass?" }, TODAY).kept).toEqual([]);
  });

  it("holds any task's plan to a quantity or date it contradicts, a read's or a cart held back from paying (29 Nov, rebuild row 11)", () => {
    expect(keepPersonWords({ constraints: ["1 kg"] }, { newest: "what is the price of 2 kg of basmati rice?" }, TODAY).kept).toEqual(["2 kg"]);
    expect(keepPersonWords({ constraints: ["flights on 4 Dec 2026"] }, { newest: "cheapest flight to Porto on 3 December 2026?" }, TODAY).kept).toEqual(["3 December 2026"]);
    expect(keepPersonWords({ constraints: ["1 l"] }, { newest: "add 2 l of milk to the cart but don't check out" }, TODAY).kept).toEqual(["2 l"]);
    // A value it leaves out, or states as the person did, is left alone.
    expect(keepPersonWords({ constraints: [] }, { newest: "what is the price of 2 kg of basmati rice?" }, TODAY).kept).toEqual([]);
    expect(keepPersonWords({ constraints: ["2 kg"] }, { newest: "what is the price of 2 kg of basmati rice?" }, TODAY).kept).toEqual([]);
  });
});

describe("where a control sits, for the policy", () => {
  /** A bare node: a tag, a role and name, text, children (parents linked). */
  const el = (tag: string, o: { role?: string; name?: string; text?: string } = {}, children: SnapNode[] = []): SnapNode => {
    const n = { tag, nodeType: tag === "#text" ? 3 : 1, role: o.role ?? "", name: o.name ?? "", attrs: {}, children, parent: null, visible: true, ...(o.text ? { text: o.text } : {}) } as unknown as SnapNode;
    for (const c of children) (c as { parent: SnapNode | null }).parent = n;
    return n;
  };

  it("keeps the groups around the control apart from the page's own title and heading", () => {
    const chip = el("button", { role: "button", name: "Remove Acme" });
    const del = el("button", { role: "button", name: "Delete draft" });
    const h1 = el("h1", { role: "heading" }, [el("#text", { text: "Filters" })]);
    const body = el("body", {}, [h1, el("div", { role: "region", name: "Applied filters" }, [chip]), del]);
    const nodes = [body, h1, ...h1.children, ...body.children, chip, del];
    // A chip's × sits in a filter group; a "Delete draft" on a page called "Filters" sits in none (before, both read
    // "Filters" as where they were, and the policy let the delete through as a filter taken off).
    expect(placeOf({ title: "Filters", nodes }, chip)).toEqual({ within: "Applied filters", page: "Filters; Filters" });
    expect(placeOf({ title: "Filters", nodes }, del)).toEqual({ within: "", page: "Filters; Filters" });
  });

  it("the step's region holds what its text fields show: a form's typed address is on the page", () => {
    const field = (type: string, value: string) => Object.assign(el("input", { role: "textbox" }), { attrs: { type }, value });
    const send = el("button", { role: "button", name: "Send message" }, [el("#text", { text: "Send message" })]);
    const form = el("form", { role: "form" }, [el("#text", { text: "Email" }), field("email", "ada@example.com"), field("checkbox", "on"), field("hidden", "tok-1"), el("textarea", {}), send]);
    Object.assign(form.children[4]!, { value: "The lamp arrived with a cracked shade." });
    const region = regionText(send);
    // Before: "Email Send message" (a field's value is no text node), and the person's address read as not shown.
    expect(region).toContain("ada@example.com");
    expect(region).toContain("cracked shade");
    expect(region).not.toMatch(/\bon\b|tok-1/);
  });
});

describe("a cart's quantity against a count of things (30 Nov, live)", () => {
  const words = (msg: string): PersonWords => ({ newest: msg });
  const ROW = "Classic Salted Crunchy Potato Chips, 51 g, quantity 3, price 60 rupees";
  it("a row's quantity shows a count of packs, bottles or boxes, by rule, whatever a model would say", async () => {
    let asked = 0;
    const flipping: FieldModel = async (q) => (asked++, q.fields.map((f) => ({ field: f.field, verdict: "mismatch" as const, page_shows: ROW })));
    const r = await verifyBeforeCommit("pay", words("Add 3 packs of chips to the cart, go to checkout and make the payment."), facts(`${ROW}\nLemon Fizz 250 ml, quantity 1`, { control: "Proceed to Pay" }), { model: flipping });
    expect(r.verdict).toBe("match");
    expect(r.fields.filter((f) => f.field === "quantity")).toEqual([expect.objectContaining({ want: "3 packs", verdict: "match", by: "rule" })]);
    expect(asked).toBe(0);
    expect(quantityShown({ value: 2, unit: "bottle" }, "Fizzy Cola, Qty: 2")).toBe(true);
    expect(quantityShown({ value: 2, unit: "pack" }, ROW)).toBe(false);
  });
  it("a requirement the words repeat is checked and shown once", () => {
    const qty = wantsOf("pay", words("Add 3 packs of chips to the cart, make it 3 packs of the salted ones, and pay."), TODAY).filter((x) => x.field === "quantity");
    expect(qty.map((x) => x.want)).toEqual(["3 packs"]);
  });
});

describe("a long number on the page", () => {
  it("is read at once for a quantity, and one after it is still found", () => {
    const page = `${"1".repeat(30_000)}_ order no.\nGreen tea 2 x 250 g`;
    const t = performance.now();
    expect(quantityShown({ value: 0.5, unit: "kg" }, page)).toBe(true);
    expect(quantityShown({ value: 3, unit: "pack" }, page)).toBe(false);
    expect(performance.now() - t).toBeLessThan(1_000);
  });
  it("a pack size after other digits is read as before", () => {
    expect(quantityShown({ value: 3, unit: "kg" }, "Rice 12.1.5 kg x 2")).toBe(true);
    expect(quantityShown({ value: 1, unit: "l" }, "10 2 x 500 ml")).toBe(true);
  });
});
