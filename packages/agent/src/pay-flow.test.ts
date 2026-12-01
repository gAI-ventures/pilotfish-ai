import { describe, expect, it } from "vitest";
import type { SnapNode } from "@pilotfish/perception";
import { linksAccount, maskVpa, payChoices, payFieldKind, payFieldRefusal, payKindOf, paysHere, payWays, qrNode, readPayStage, sameVpa, savedMarks, shownWay, unofferedNote, upiField, upiLinkOf, vpaHash, type SavedPayMethod } from "./pay-flow.js";
import { maskNumber, SecretBroker } from "./secrets.js";

/** A tiny tree: tag, attributes and state, children (strings are text nodes); `nodes` lists it depth first. */
type Spec = { tag: string; attrs?: Record<string, string>; name?: string; role?: string; checked?: boolean; disabled?: boolean; ref?: string; rect?: { x: number; y: number; width: number; height: number }; kids?: Array<Spec | string> };
function tree(spec: Spec): SnapNode[] {
  const all: SnapNode[] = [];
  const make = (s: Spec | string, parent: SnapNode | null): SnapNode => {
    const n = (typeof s === "string"
      ? { tag: "#text", text: s, attrs: {}, role: "", name: "", children: [], parent, visible: true }
      : { tag: s.tag, attrs: s.attrs ?? {}, role: s.role ?? (s.attrs?.["type"] === "radio" ? "radio" : s.attrs?.["type"] === "checkbox" ? "checkbox" : s.tag === "button" ? "button" : ""), name: s.name ?? "", checked: s.checked, disabled: s.disabled, ref: s.ref, rect: s.rect, children: [], parent, visible: true }) as unknown as SnapNode;
    all.push(n);
    if (typeof s !== "string") for (const k of s.kids ?? []) n.children.push(make(k, n));
    return n;
  };
  make(spec, null);
  return all;
}
const radio = (ref: string, extra: Partial<Spec> = {}): Spec => ({ tag: "input", attrs: { type: "radio", name: "pm" }, name: "pm", ref, ...extra });
const field = (ref: string, attrs: Record<string, string>, name = ""): Spec => ({ tag: "input", attrs: { type: "text", ...attrs }, name, ref, role: "textbox" });

const upi = (id: string, vpa: string, isDefault = true, nickname?: string): SavedPayMethod => ({ id, kind: "upi", label: `UPI ${maskVpa(vpa)}`, isDefault, upi: { handle: vpa.split("@")[1]!, masked: maskVpa(vpa), hash: vpaHash(vpa) }, ...(nickname ? { nickname } : {}) });
const card = (id: string, last4: string, issuer = "HDFC Bank", isDefault = true): SavedPayMethod => ({ id, kind: "card", label: `${issuer} Visa ••${last4}`, isDefault, card: { network: "visa", last4, exp: "08/29", issuer } });
const bank = (id: string, bankName = "HDFC Bank"): SavedPayMethod => ({ id, kind: "bank", label: `${bankName} ••6789`, isDefault: true, bank: { holder: "A Person", last4: "6789", bankName, ifsc: "HDFC0001234" } });

describe("what a payment option is", () => {
  it("reads each kind from the page's words", () => {
    const cases: Array<[string, string]> = [
      ["Cash on Delivery", "cod"],
      ["Pay on delivery (cash/UPI)", "cod"],
      ["UPI", "upi"],
      ["Pay via UPI ID", "upi"],
      ["Scan QR code to pay", "upi_qr"],
      ["UPI QR", "upi_qr"],
      ["Credit / Debit Card", "card"],
      ["HDFC Bank Credit Card XXXX 1234", "card"],
      ["Netbanking", "netbanking"],
      ["Foodie Money", "balance"],
      ["Amazon Pay Balance", "balance"],
      ["Amazon Pay Later", "paylater"],
      ["LazyPay", "paylater"],
      ["Credit card EMI", "emi"],
      ["Gift card", "giftcard"],
      ["Paytm Wallet", "wallet"],
      ["PayPal", "paypal"],
      ["Apple Pay", "apple_pay"],
      ["Google Pay", "google_pay"],
      ["ravi@okhdfcbank", "upi"],
    ];
    for (const [label, kind] of cases) expect([label, payKindOf(label)]).toEqual([label, kind]);
  });

  it("sees a way the site keeps: a card's last 4 behind a mask, a UPI ID", () => {
    expect(savedMarks("HDFC Bank Credit Card XXXX 1234")).toEqual({ last4: "1234" });
    expect(savedMarks("Visa •••• 4242")).toEqual({ last4: "4242" });
    expect(savedMarks("Card ending in 0005")).toEqual({ last4: "0005" });
    expect(savedMarks("ravi@ybl")).toEqual({ vpa: "ravi@ybl" });
    expect(savedMarks("Write to support@shop.example.com")).toEqual({});
    expect(savedMarks("Credit / Debit Card")).toEqual({});
  });
});

describe("matching UPI IDs without keeping them", () => {
  it("masks as the server does, and matches a page's ID whole or masked", () => {
    expect(maskVpa("ravi@okhdfcbank")).toBe("ra•••@okhdfcbank");
    expect(maskVpa("9876543210@ybl")).toBe("•••10@ybl");
    const saved = { masked: maskVpa("ravi@ybl"), hash: vpaHash("ravi@ybl") };
    expect(sameVpa("ravi@ybl", saved)).toBe(true);
    expect(sameVpa("rahul@ybl", saved)).toBe(false);
    expect(sameVpa("ra****@ybl", saved)).toBe(true);
    expect(sameVpa("ra****@okaxis", saved)).toBe(false);
  });
});

describe("the ways a payment page offers", () => {
  const page = tree({
    tag: "main",
    kids: [
      { tag: "h2", kids: ["Payment options"] },
      { tag: "div", kids: [radio("e1"), "HDFC Bank Credit Card XXXX 1234"] },
      { tag: "div", kids: [radio("e2"), "ravi@ybl"] },
      { tag: "button", name: "Pay via UPI ID", ref: "e3" },
      { tag: "button", name: "Netbanking", ref: "e4" },
      { tag: "button", name: "Cash on Delivery", ref: "e5" },
      { tag: "button", name: "Pay ₹387", ref: "e6" },
      { tag: "button", name: "Apply coupon", ref: "e7" },
      { tag: "a", name: "10% off with HDFC cards", ref: "e8" },
      { tag: "div", kids: [radio("e9"), "Credit / Debit Card"] },
    ],
  });

  it("lists radios and method buttons, never the pay button, an action or an offer", () => {
    const ways = payWays(page);
    expect(ways.map((w) => [w.label, w.kind, w.saved])).toEqual([
      ["HDFC Bank Credit Card XXXX 1234", "card", true],
      ["ravi@ybl", "upi", true],
      ["Credit / Debit Card", "card", false],
      ["Pay via UPI ID", "upi", false],
      ["Netbanking", "netbanking", false],
      ["Cash on Delivery", "cod", false],
    ]);
  });

  it("a link inside a way's own row is part of that way, not another one", () => {
    const rowed = tree({
      tag: "form",
      kids: [
        { tag: "div", kids: [radio("e1"), { tag: "span", kids: ["Credit or debit card"] }, { tag: "a", name: "Add a new credit or debit card", ref: "e2" }] },
        { tag: "div", kids: [radio("e3"), "Net Banking"] },
        { tag: "button", name: "Add new UPI ID", ref: "e4" },
      ],
    });
    expect(payWays(rowed).map((w) => w.label)).toEqual(["Credit or debit card", "Net Banking", "Add new UPI ID"]);
  });

  it("puts the site's saved card in place of the person's saved label, and offers their UPI ID where the page takes one", () => {
    const ways = payWays(page);
    const ch = payChoices(ways, [card("pm_c", "1234"), upi("pm_u", "ravi@okhdfcbank"), bank("pm_b")], "", { upiEntry: false, cardEntry: false });
    const labels = ch.options.map((o) => `${o.label} [${o.source}]`);
    // The saved card label 1234 is the site's own card: no second entry for it.
    expect(labels).not.toContain("HDFC Bank Visa ••1234 [saved]");
    expect(labels).toContain("UPI ra•••@okhdfcbank [saved]");
    expect(labels).toContain("Net banking · HDFC Bank [saved]");
    expect(ch.of.get(ch.options.find((o) => o.label.startsWith("HDFC Bank Credit"))!.id)!.saved?.id).toBe("pm_c");
    // The suggestion: the site's card that is the person's default card.
    expect(ch.options.find((o) => o.recommended)?.label).toBe("HDFC Bank Credit Card XXXX 1234");
    expect(ch.named).toBeUndefined();
    expect(ch.allowNew.upi).toBe(true);
  });

  it("knows the person's UPI ID among the site's saved ones by its hash", () => {
    const ch = payChoices(payWays(page), [upi("pm_u", "ravi@ybl")], "", { upiEntry: false, cardEntry: false });
    expect(ch.options.filter((o) => o.source === "saved")).toEqual([]);
    expect(ch.of.get(ch.options.find((o) => o.label === "ravi@ybl")!.id)!.saved?.id).toBe("pm_u");
  });

  it("takes the way the person's words name", () => {
    const ways = payWays(page);
    const caps = { upiEntry: false, cardEntry: false };
    expect(payChoices(ways, [], "order it, cash on delivery", caps).named?.label).toBe("Cash on Delivery");
    expect(payChoices(ways, [], "pay with my card ending 1234", caps).named?.label).toBe("HDFC Bank Credit Card XXXX 1234");
    expect(payChoices(ways, [card("pm_c", "1234")], "use my HDFC card", caps).named?.label).toBe("HDFC Bank Credit Card XXXX 1234");
    expect(payChoices(ways, [], "pay by net banking", caps).named?.label).toBe("Netbanking");
    expect(payChoices(ways, [], "any payment method is fine", caps).named).toBeDefined();
    // A UPI ID given whole that is not saved: typed as a new one.
    expect(payChoices(ways, [], "pay with rahul@okaxis", caps).namedUpi).toBe("rahul@okaxis");
    // "UPI" and three UPI ways on the page: the person picks among them, those first.
    const ch = payChoices(ways, [upi("pm_u", "ravi@okhdfcbank")], "pay with UPI", caps);
    expect(ch.named).toBeUndefined();
    expect(ch.narrowed).toBe(true);
    expect(ch.options.slice(0, 3).every((o) => o.kind === "upi")).toBe(true);
    // Nothing named: no pick of the run's own.
    expect(payChoices(ways, [], "order 2 milk", caps).named).toBeUndefined();
  });

  it("a saved card label stands for a new card only where the page takes one", () => {
    const onlyCod = tree({ tag: "main", kids: [{ tag: "div", kids: [radio("e1"), "Cash on Delivery"] }, { tag: "div", kids: [radio("e2"), "Foodie Money"] }] });
    expect(payChoices(payWays(onlyCod), [card("pm_c", "4242"), upi("pm_u", "a1@ybl")], "", { upiEntry: false, cardEntry: false }).options.map((o) => o.source)).toEqual(["page", "page"]);
    const withCard = tree({ tag: "main", kids: [{ tag: "div", kids: [radio("e1"), "Credit / Debit Card"] }] });
    expect(payChoices(payWays(withCard), [card("pm_c", "4242")], "", { upiEntry: false, cardEntry: false }).options.map((o) => `${o.label} [${o.source}]`)).toEqual(["Credit / Debit Card [page]", "HDFC Bank Visa ••4242 [saved]"]);
  });
});

describe("payment fields", () => {
  it("names each field by its autocomplete, its words, its placeholder or its row", () => {
    const f = (attrs: Record<string, string>, name = "") => payFieldKind(tree(field("e1", attrs, name))[0]!);
    expect(f({ autocomplete: "cc-number" })).toBe("card_number");
    expect(f({ autocomplete: "cc-exp" })).toBe("card_expiry");
    expect(f({ autocomplete: "cc-csc" })).toBe("card_cvv");
    expect(f({ placeholder: "1234 1234 1234 1234" })).toBe("card_number");
    expect(f({ placeholder: "MM / YY" })).toBe("card_expiry");
    expect(f({ name: "expiryMonth", placeholder: "Expiry month" })).toBe("card_exp_month");
    expect(f({ name: "expiryYear", placeholder: "Expiry year" })).toBe("card_exp_year");
    expect(f({}, "CVV")).toBe("card_cvv");
    expect(f({ placeholder: "Name on card" })).toBe("card_name");
    expect(f({ placeholder: "username@bankname" })).toBe("upi_id");
    expect(f({}, "Enter UPI ID")).toBe("upi_id");
    expect(f({}, "Account number")).toBe("bank_account");
    expect(f({}, "IFSC code")).toBe("bank_ifsc");
    expect(f({}, "Account holder name")).toBe("bank_holder");
    expect(f({ type: "email" }, "Email")).toBeNull();
    expect(f({}, "Search for restaurants")).toBeNull();
    // An unnamed field in a labelled row.
    const row = tree({ tag: "label", kids: ["Card number", field("e2", {})] });
    expect(payFieldKind(row.find((n) => n.ref === "e2")!)).toBe("card_number");
  });

  it("refuses a pay value in a field that does not take it", () => {
    const cvv = tree(field("e1", {}, "CVV"))[0]!;
    const email = tree(field("e1", { type: "email" }, "Email"))[0]!;
    expect(payFieldRefusal(["pay.card_cvv"], cvv)).toBeNull();
    expect(payFieldRefusal(["pay.card_number"], cvv)).toMatch(/goes only into its own field/);
    expect(payFieldRefusal(["pay.upi_id"], email)).toMatch(/does not say it takes one/);
    expect(payFieldRefusal(["site.password"], email)).toBeNull();
    expect(upiField(tree({ tag: "form", kids: [field("e1", { placeholder: "Enter UPI ID" })] }))?.ref).toBe("e1");
  });
});

describe("the page after the pay button", () => {
  const qrPage = tree({ tag: "div", kids: ["Scan the QR using any UPI app", { tag: "img", attrs: { alt: "UPI QR code" }, rect: { x: 10, y: 10, width: 220, height: 220 } }, "Expires in 04:32"] });

  it("reads each state, done and failed first", () => {
    expect(readPayStage(qrPage, "Scan the QR using any UPI app\nExpires in 04:32")).toMatchObject({ state: "qr", secondsLeft: 272 });
    expect(readPayStage([], "Payment request sent to ni****@ybl\nApprove the request in your UPI app\n4:59")).toMatchObject({ state: "upi_request", secondsLeft: 299, vpa: "ni****@ybl" });
    expect(readPayStage([], "Approve the payment in your banking app to continue")).toMatchObject({ state: "bank_app" });
    expect(readPayStage(tree({ tag: "form", kids: ["Net Banking login", { tag: "input", attrs: { type: "password" } }] }), "HDFC Bank NetBanking\nCustomer ID\nPassword")).toMatchObject({ state: "netbanking" });
    expect(readPayStage([], "Processing your payment. Do not refresh this page.")).toMatchObject({ state: "pending" });
    expect(readPayStage([], "Payment failed. Your card was declined.\nTry again")).toMatchObject({ state: "failed" });
    expect(readPayStage([], "Incorrect OTP. 2 attempts left")).toMatchObject({ state: "failed" });
    expect(readPayStage(qrPage, "Order placed! Thank you for your order\nOrder ID: 128734")).toMatchObject({ state: "done" });
    expect(readPayStage([], "Choose a payment method")).toBeNull();
  });

  it("finds the QR to show the person, and a upi:// link when the page has one", () => {
    expect(qrNode(qrPage)?.tag).toBe("img");
    // A logo of the same size with no QR words near it is no QR.
    expect(qrNode(tree({ tag: "div", kids: [{ tag: "img", attrs: { alt: "Foodie" }, rect: { x: 0, y: 0, width: 120, height: 120 } }] }))).toBeNull();
    expect(upiLinkOf(tree({ tag: "a", attrs: { href: "upi://pay?pa=merchant@ybl&am=387.00" } }), "")).toBe("upi://pay?pa=merchant@ybl&am=387.00");
  });
});

describe("masking a short number (a CVV) only as a number of its own", () => {
  it("leaves prices that contain it", () => {
    expect(maskNumber("CVV 387 · Pay ₹1,387 · ₹387.00 · 3870 · 387", "387", "{{cvv}}")).toBe("CVV {{cvv}} · Pay ₹1,387 · ₹387.00 · 3870 · {{cvv}}");
    const b = new SecretBroker();
    b.addEphemeral("pay.card_cvv", "387", ["shop.test"], 60_000, { bounded: true });
    expect(b.scrub("Total ₹1,387 then 387")).toBe("Total ₹1,387 then {{pay.card_cvv}}");
    b.expireNow("pay.card_cvv");
    expect(b.names()).not.toContain("pay.card_cvv");
    expect(b.scrub("Total ₹1,387 then 387")).toBe("Total ₹1,387 then {{pay.card_cvv}}");
  });

  it("lets a pay value be typed on a page the checkout led to (allowHost)", () => {
    const b = new SecretBroker();
    b.addEphemeral("pay.card_number", "4111111111111111", ["shop.test", "*.shop.test"], 60_000);
    expect(b.allowedOn("pay.card_number", "pay.gateway.test")).toBe(false);
    b.allowHost("pay.card_number", "pay.gateway.test");
    expect(b.allowedOn("pay.card_number", "pay.gateway.test")).toBe(true);
    expect(b.allowedOn("pay.card_number", "evil.test")).toBe(false);
  });
});

describe("a saved card whose mask is drawn, not written (1 Dec, live)", () => {
  // As the app builds it: a network logo, the owner's name in a button, four empty boxes painted as dots, the last 4, a
  // ticked checkbox with no words, then the CVV box and "Pay 160" (its aria-label empty); other ways as rows below.
  const cardRow = (name: string, last4: string, refs: [string, string, string, string]): Spec => ({
    tag: "div",
    kids: [
      {
        tag: "div",
        kids: [
          { tag: "div", attrs: { "aria-hidden": "true" }, kids: [{ tag: "img", attrs: { src: "https://media.example/logos/cards/mastercard", width: "36" } }] },
          { tag: "div", kids: [{ tag: "div", kids: [{ tag: "div", role: "button", name: name, ref: refs[0], kids: [{ tag: "div", kids: [{ tag: "div", kids: [name] }] }, { tag: "div", kids: [{ tag: "div" }, { tag: "div" }, { tag: "div" }, { tag: "div" }, { tag: "div", kids: [last4] }] }] }] }] },
          { tag: "div", kids: [{ tag: "div", kids: [{ tag: "div", role: "checkbox", attrs: { "aria-checked": "true" }, ref: refs[1] }] }] },
        ],
      },
      { tag: "div", kids: [{ tag: "div", kids: [{ tag: "div", kids: [field(refs[2], { type: "tel", placeholder: "CVV", maxlength: "3" })] }, { tag: "div", kids: [{ tag: "button", name: "Pay 160", ref: refs[3], kids: [{ tag: "span", kids: ["Pay"] }, { tag: "span", kids: ["160"] }] }] }] }] },
    ],
  });
  const ways = (rows: Spec[]) =>
    tree({
      tag: "main",
      kids: [
        { tag: "div", kids: ["Payment Options"] },
        { tag: "div", kids: ["3 items, Total: ₹160"] },
        { tag: "div", kids: ["Preferred Payment"] },
        ...rows,
        { tag: "div", role: "button", name: "Add New Card. Save and Pay via Cards.", ref: "e20", kids: ["Add New Card"] },
        { tag: "div", role: "button", name: "Wallets. Walletly, PayCo & more", ref: "e21", kids: ["Wallets"] },
        { tag: "div", role: "button", name: "Netbanking. Select from a list of banks", ref: "e22", kids: ["Netbanking"] },
      ],
    });

  it("lists it first, as the site's card, ticked, with its own button as its ref", () => {
    const w = payWays(ways([cardRow("ravi", "1881", ["e10", "e11", "e12", "e13"])]));
    expect(w[0]).toMatchObject({ label: "ravi •••• 1881", kind: "card", saved: true, last4: "1881", checked: true, ref: "e10" });
    expect(w.map((x) => x.label)).toEqual(["ravi •••• 1881", "Add New Card. Save and Pay via Cards.", "Wallets. Walletly, PayCo & more", "Netbanking. Select from a list of banks"]);
    const ch = payChoices(w, [], "pay by UPI", { upiEntry: false, cardEntry: false });
    expect(ch.options[0]).toMatchObject({ source: "site", kind: "card", label: "ravi •••• 1881" });
  });

  it("two such cards are two ways; four digits with no CVV box or network logo beside them are no card", () => {
    const two = payWays(ways([cardRow("ravi", "1881", ["e10", "e11", "e12", "e13"]), cardRow("asha", "4242", ["e14", "e15", "e16", "e17"])]));
    expect(two.filter((x) => x.saved).map((x) => x.label)).toEqual(expect.arrayContaining(["ravi •••• 1881", "asha •••• 4242"]));
    // An order number, a year, a flat number: no card.
    const plain = tree({
      tag: "main",
      kids: [
        { tag: "div", kids: [{ tag: "div", kids: ["Order"] }, { tag: "div", kids: ["1881"] }] },
        { tag: "div", kids: [{ tag: "div", kids: ["Since"] }, { tag: "div", kids: ["2019"] }, { tag: "button", name: "Pay 160", ref: "e1", kids: ["Pay 160"] }] },
        { tag: "div", role: "button", name: "Netbanking", ref: "e2", kids: ["Netbanking"] },
      ],
    });
    expect(payWays(plain).filter((x) => x.saved)).toEqual([]);
  });

  it("knows a page that pays now from one that only leads there", () => {
    expect(paysHere(ways([cardRow("ravi", "1881", ["e10", "e11", "e12", "e13"])]))).toBe(true);
    const cart = tree({ tag: "main", kids: [{ tag: "div", kids: ["To pay ₹166"] }, { tag: "div", role: "button", name: "Make payment, tap to go to payment", ref: "e1", kids: ["Proceed to Pay"] }, { tag: "div", role: "button", name: "Pay on Delivery", ref: "e2", kids: ["Pay on Delivery"] }] });
    expect(paysHere(cart)).toBe(false);
  });
});

describe("a page that links another service's wallet or account to pay with (1 Dec, live)", () => {
  it("is told from a sign-in to the site itself", () => {
    expect(linksAccount("Link Walletly Account\n3 items, Total: ₹160\nEnter mobile number to link Walletly account", "quickcart.example")).toBe(true);
    expect(linksAccount("Link your wallet to pay faster", "shop.example")).toBe(true);
    expect(linksAccount("Connect your PayPal account", "shop.example")).toBe(true);
    expect(linksAccount("Sign in to link your Quickcart account", "quickcart.example")).toBe(false);
    expect(linksAccount("Link your existing account", "shop.example")).toBe(false);
    expect(linksAccount("Log in with your phone number", "shop.example")).toBe(false);
    expect(linksAccount("Enter mobile number to link account", "shop.example")).toBe(false);
  });
});

describe("a payment page whose saved card is a row of text (30 Nov, live)", () => {
  // "Preferred payment": the person's card ticked above its CVV box and Pay button, then the other ways as rows.
  const page = () =>
    tree({
      tag: "main",
      kids: [
        { tag: "h2", kids: ["Preferred Payment"] },
        { tag: "div", kids: [{ tag: "div", kids: ["ravi", " | ", "•••• 1881"] }, { tag: "input", attrs: { type: "password", placeholder: "CVV" }, ref: "e1", role: "textbox" }, { tag: "button", name: "Pay 187", ref: "e2", kids: ["Pay 187"] }] },
        { tag: "div", role: "button", name: "Add New Card. Save and Pay via Cards.", ref: "e3", kids: ["Add New Card"] },
        { tag: "div", role: "button", name: "Wallets. Walletly, Quick Pay & more", ref: "e4", kids: ["Wallets"] },
        { tag: "div", role: "button", name: "Netbanking. Select from a list of banks", ref: "e5", kids: ["Netbanking"] },
        { tag: "div", role: "button", name: "Pay on Delivery. Pay in cash or pay online.", ref: "e6", kids: ["Pay on Delivery"] },
      ],
    });

  it("lists the site's saved card first-class, as the site's, beside the page's other ways", () => {
    const ways = payWays(page());
    const saved = ways.find((w) => w.last4 === "1881");
    expect(saved).toMatchObject({ kind: "card", saved: true });
    expect(saved!.label).toContain("1881");
    expect(ways.filter((w) => w.last4 === "1881")).toHaveLength(1);
    const ch = payChoices(ways, [], "go to checkout and make the payment", { upiEntry: false, cardEntry: false });
    expect(ch.options[0]).toMatchObject({ source: "site", kind: "card", label: "ravi •••• 1881" });
    expect(ch.options.map((o) => o.label)).toEqual(expect.arrayContaining(["Wallets (Walletly, Quick Pay & more)", "Netbanking", "Pay on Delivery"]));
  });

  it("says on the card a way the words name that the page does not offer", () => {
    const ch = payChoices(payWays(page()), [], "pay by UPI", { upiEntry: false, cardEntry: false });
    expect(unofferedNote("pay by UPI", ch.options, "shop.example")).toBe("shop.example doesn't offer UPI here.");
    expect(unofferedNote("pay with a UPI QR", ch.options, "shop.example")).toBe("shop.example doesn't offer a UPI QR here.");
    expect(unofferedNote("go to checkout and make the payment", ch.options, "shop.example")).toBe("");
    expect(unofferedNote("pay on delivery", ch.options, "shop.example")).toBe("");
    expect(unofferedNote("pay with my card", ch.options, "shop.example")).toBe("");
  });

  it("shows a way's name, with the names a subtitle lists and without instructions", () => {
    expect(shownWay("Wallets. Walletly, Quick Pay & more")).toBe("Wallets (Walletly, Quick Pay & more)");
    expect(shownWay("Netbanking. Select from a list of banks")).toBe("Netbanking");
    expect(shownWay("Add New Card. Save and Pay via Cards.")).toBe("Add New Card");
    expect(shownWay("Pay on Delivery. Pay in cash or pay online.")).toBe("Pay on Delivery");
    expect(shownWay("UPI QR")).toBe("UPI QR");
    expect(shownWay("HDFC Bank Credit Card XXXX 1111")).toBe("HDFC Bank Credit Card XXXX 1111");
  });
});
