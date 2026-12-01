// The pay step with the person's saved ways to pay (30 Nov 2026). What the payment page offers (its own options, the
// cards and UPI IDs the site keeps for the person), what pilotfish keeps for them (UPI IDs, card labels, bank accounts:
// payments.ts on the server), and what their words name, become one choice for the person at the pay button, with the
// amount and the site; their pick is their yes. After the press, the page's state (a QR to scan, a request in their UPI
// app, an approval in their bank app, a bank's sign-in, failed, done, still processing) is read here, so the person gets
// the right card at once. Rules from the research behind it:
// - UPI on desktop is a QR since merchant collect requests were deprecated (NPCI, 28 Feb 2026); a page that still takes a
//   UPI ID gets the saved one typed, and its request goes to the person's app.
// - Card numbers are never kept (RBI: only issuers and networks may store them) and a CVV never (PCI DSS requirement 3.3.1, the card verification code): a
//   saved card is a label that picks the site's own saved card by its last 4, else the person types the card at the
//   payment, once.
// - A bank's OTP, an app approval and a netbanking sign-in are the person's, never read from their inbox.
import { createHash } from "node:crypto";
import type { SnapNode } from "@pilotfish/perception";
import { payOptions } from "./pay-methods.js";

/** What kind of way to pay a label names. */
export type PayKind = "upi" | "upi_qr" | "card" | "netbanking" | "wallet" | "cod" | "paylater" | "emi" | "balance" | "giftcard" | "paypal" | "apple_pay" | "google_pay" | "other";
/** The payment card a question shows (the server's `JobQuestion.pay.stage`). */
export type PayStage = "method" | "card" | "cvv" | "qr" | "upi_request" | "otp" | "bank_app" | "netbanking" | "redirect";

/** One of the person's saved ways to pay, as a run sees it: masked, never a value. */
export interface SavedPayMethod {
  id: string;
  kind: "upi" | "card" | "bank";
  label: string;
  nickname?: string;
  isDefault: boolean;
  /** `hash`: the UPI ID's hash (`vpaHash`), to match one the page or the person's words give whole. */
  upi?: { handle: string; masked: string; hash?: string };
  card?: { network: string; last4: string; exp: string; issuer?: string; name?: string; type?: "credit" | "debit" };
  bank?: { holder: string; last4: string; ifsc?: string; bankName?: string };
}

/** What a run may type for a saved method once the person picked it. */
export type PayValues = { kind: "upi"; vpa: string } | { kind: "bank"; holder: string; account: string; ifsc?: string; routing?: string; bankName?: string } | { kind: "card" };

/** One choice on the person's payment card. */
export interface PayChoice {
  id: string;
  label: string;
  kind: PayKind;
  /** The site keeps it for the person ("site"), pilotfish does ("saved"), or the page offers it ("page"). */
  source: "site" | "saved" | "page";
  recommended?: boolean;
}

/** A payment question's own fields (the server's `JobQuestion.pay`). */
export interface PayAsk {
  stage: PayStage;
  site: string;
  amount?: string;
  method?: string;
  until?: number;
  qr?: string;
  upiLink?: string;
  bank?: string;
  options?: PayChoice[];
  allowNew?: { upi?: boolean; card?: boolean };
  failed?: string;
  /** A way the person's words name that the page does not offer ("shop.example doesn't offer UPI here"): said on the card. */
  note?: string;
  cardFor?: { last4?: string; network?: string; name?: string; exp?: string };
}

/** The person's answer to a method or card question. `choice`: an option's id, "new_upi", "card", "approve" or "not_now". */
export interface PayAnswer {
  choice: string;
  upi?: string;
  card?: { number: string; expMonth: number; expYear: number; cvv: string; name?: string };
  saveOnSite?: boolean;
}

// ------------------------------------------------------------------ kinds

const KINDS: ReadonlyArray<readonly [PayKind, RegExp]> = [
  ["cod", /\b(?:cash on delivery|pay on delivery|(?:cash|card|upi)\s*\/\s*(?:card|upi|cash) on delivery|cod)\b/i],
  ["paylater", /\b(?:pay ?later|bnpl|lazypay|simpl|klarna|afterpay|affirm|zip ?pay|postpaid)\b/i],
  ["emi", /\bemi\b|\binstal+ments?\b/i],
  ["giftcard", /\b(?:gift ?cards?|e-?gift|vouchers?)\b/i],
  ["upi_qr", /\bupi\b[^\n]{0,30}\b(?:qr|scan)\b|\b(?:qr|scan)\b[^\n]{0,30}\bupi\b|\bscan (?:and|&|to) pay\b|\bqr code\b|\bpay (?:via|by|with) qr\b/i],
  ["netbanking", /\b(?:net ?banking|internet banking|online banking)\b/i],
  ["upi", /\bupi\b|\bbhim\b|\bvpa\b|[a-z0-9][a-z0-9._*•-]{1,}@[a-z][a-z0-9]{1,63}(?![.\w@])/i],
  ["card", /\b(?:credit|debit)\b|\bcards?\b|\b(?:visa|master ?card|rupay|amex|american express|maestro|discover|diners)\b|(?:x{2,}|\*{2,}|•{2,}|·{2,})\s?\d{4}\b|\bending(?: in| with)? \d{4}\b/i],
  ["paypal", /\b(?:paypal|venmo)\b/i],
  ["apple_pay", /\bapple ?pay\b/i],
  ["google_pay", /\b(?:google ?pay|g ?pay)\b/i],
  ["balance", /\b(?:balance|credits?|points|miles|super ?coins?|(?:\w+) (?:money|cash))\b/i],
  ["wallet", /\b(?:wallets?|paytm|mobikwik|freecharge|amazon pay|phonepe|airtel money|jio ?money)\b/i],
];

/** Words of any way to pay a row may name (the kinds above), for the page's radios and checkboxes. */
const ANY_KIND = new RegExp(KINDS.map(([, re]) => `(?:${re.source})`).join("|"), "i");

/** The kind of way to pay `text` names, or "other". */
export function payKindOf(text: string): PayKind {
  for (const [k, re] of KINDS) if (re.test(text)) return k;
  return "other";
}

const LAST4 = /(?:x{2,}|\*{2,}|•{2,}|·{2,}|\.{3,}|ending(?: in| with)?|ends (?:in|with))\s*[-\s]?(\d{4})\b/i;
const VPA = /\b([a-z0-9][a-z0-9._*•-]{1,255}@[a-z][a-z0-9]{1,63})(?![.\w@])/i;

/** What marks a way the site keeps for the person: a card's last 4 behind a mask, a UPI ID. */
export function savedMarks(text: string): { last4?: string; vpa?: string } {
  const l = LAST4.exec(text)?.[1];
  const v = VPA.exec(text)?.[1];
  return { ...(l ? { last4: l } : {}), ...(v ? { vpa: v.toLowerCase() } : {}) };
}

/** A UPI ID with most of its name hidden, as the server masks it ("ra•••@okhdfcbank"). */
export function maskVpa(vpa: string): string {
  const [name = "", handle = ""] = vpa.toLowerCase().split("@");
  if (/^\d{6,}$/.test(name)) return `•••${name.slice(-2)}@${handle}`;
  return `${name.slice(0, 2)}•••@${handle}`;
}

/** A UPI ID's hash for matching without the ID itself: the first 16 hex characters of its SHA-256. */
export function vpaHash(vpa: string): string {
  return createHash("sha256").update(vpa.trim().toLowerCase()).digest("hex").slice(0, 16);
}

const MASKED = /[*•]|x{3,}/i;

/**
 * Whether a UPI ID the page shows is the saved one: exactly (by its hash) when the page shows it whole; when the page
 * masks it too ("ni****@ybl"), the same handle and the visible part matching the saved one's.
 */
export function sameVpa(shown: string, saved: { masked: string; hash?: string }): boolean {
  const v = shown.toLowerCase();
  if (!MASKED.test(v.split("@")[0] ?? "")) return saved.hash ? vpaHash(v) === saved.hash : maskVpa(v) === saved.masked;
  const [name = "", handle = ""] = v.split("@");
  const [sname = "", shandle = ""] = saved.masked.toLowerCase().split("@");
  if (!handle || handle !== shandle) return false;
  const clear = name.replace(/[*•]+|x{3,}/gi, "\u0000");
  if (sname.startsWith("•")) return clear.endsWith(sname.replace(/^•+/, ""));
  return clear.startsWith(sname.replace(/•+$/, ""));
}

// ------------------------------------------------------------------ the page's ways

/** One way to pay the payment page offers now. */
export interface PageWay {
  label: string;
  kind: PayKind;
  ref?: string;
  checked: boolean;
  /** Kept by the site for the person (a saved card's last 4, a UPI ID). */
  saved: boolean;
  last4?: string;
  vpa?: string;
}

/** A control's own words that are an action on the page, not a way to pay ("Pay ₹387", "Apply", "Know more"). */
const ACTION = /^(?:pay(?!\s+(?:via|with|by|using|through|on delivery|later)\b)|place|proceed|continue|confirm|apply|remove|change|edit|delete|view|show|hide|know more|learn more|t ?& ?c|terms|cancel|back|close|done|save|verify|submit|offers?)\b|\b(?:offers?|% off|cashback|discount)\b/i;
const CLICKABLE_ROLE = /^(?:button|link|tab|option|menuitem|menuitemradio|radio|listitem|treeitem)$/;

/**
 * The ways to pay the page offers: its radios and checkboxes (`payOptions`), and the buttons, tabs and links a payment
 * page lists its methods as ("UPI", "Cards", "Netbanking", "HDFC Credit Card XX1234"), never an action or an offer.
 * Each with its kind and whether the site keeps it for the person. One per label, in page order.
 */
export function payWays(nodes: readonly SnapNode[]): PageWay[] {
  const out: PageWay[] = [];
  const seen = new Set<string>();
  const add = (label: string, ref: string | undefined, checked: boolean) => {
    const key = label.toLowerCase();
    if (!label || seen.has(key)) return;
    seen.add(key);
    const marks = savedMarks(label);
    out.push({ label, kind: payKindOf(label), checked, saved: !!(marks.last4 || marks.vpa), ...(ref ? { ref } : {}), ...marks });
  };
  const radios = payOptions(nodes, ANY_KIND);
  for (const o of radios) add(o.label, o.ref, o.checked);
  // A link or button inside a listed radio's own row ("Add a new credit or debit card" beside "Credit or debit card") is
  // part of that way, not another: the row is the radio's nearest box that holds no other choice.
  const rows = radios
    .map((o) => nodes.find((n) => n.ref === o.ref)?.parent)
    .filter((p): p is SnapNode => !!p && !p.children.some((c) => c.ref && radios.every((o) => o.ref !== c.ref) && (c.role === "radio" || c.role === "checkbox")));
  const inRow = (n: SnapNode) => {
    for (let a = n.parent, i = 0; a && i < 6; a = a.parent, i++) if (rows.includes(a)) return true;
    return false;
  };
  for (const n of nodes) {
    if (!n.ref || n.visible === false || n.disabled || inRow(n)) continue;
    if (!(CLICKABLE_ROLE.test(n.role) || n.tag === "button" || n.tag === "a")) continue;
    const label = (n.name || "").replace(/\s+/g, " ").trim();
    if (!label || label.length > 70 || ACTION.test(label)) continue;
    if (payKindOf(label) === "other") continue;
    add(label, n.ref, n.checked === true || n.selected === true || n.attrs["aria-selected"] === "true");
  }
  // A card the site keeps, shown as a row of text rather than a choice of its own (30 Nov, live: "ravi •••• 1881"
  // ticked above its CVV box and the Pay button was missing from the person's payment card): the site's saved card.
  for (const n of nodes) {
    if (n.tag !== "#text" || !LAST4.test(n.text ?? "")) continue;
    const last4 = savedMarks(n.text ?? "").last4;
    if (!last4 || out.some((w) => w.last4 === last4)) continue;
    const row = maskedRow(n);
    if (!row || payKindOf(row.label) !== "card") continue;
    const before = out.length;
    add(row.label, row.ref, row.checked);
    // The card the site keeps for the person comes first, as on the page.
    if (out.length > before) out.unshift(out.pop()!);
  }
  // A card the site keeps whose mask is drawn rather than written: its dots are empty boxes the page's style paints,
  // so its text is the owner's name and four digits alone (1 Dec, live: "ravi" in a button, four empty boxes, "1881",
  // a ticked checkbox with no words, the CVV box and "Pay 160", and the person's card listed every way but this one).
  // Four bare digits make a card only in a short row that also holds the card's CVV field or a card network's logo.
  for (const n of nodes) {
    const digits = (n.text ?? "").trim();
    if (n.tag !== "#text" || !/^\d{4}$/.test(digits) || out.some((w) => w.last4 === digits)) continue;
    const row = drawnMaskRow(n, digits);
    if (!row) continue;
    // The row's own tick is this card, not a way of its own: a checkbox with no words took a neighbour's ("Add New Card").
    for (let i = out.length - 1; i >= 0; i--) {
      if (out[i]!.ref && row.choices.includes(out[i]!.ref!)) {
        seen.delete(out[i]!.label.toLowerCase());
        out.splice(i, 1);
      }
    }
    const before = out.length;
    add(row.label, row.ref, row.checked);
    if (out.length > before) out.unshift(out.pop()!);
  }
  return out;
}

/**
 * The page pays now: a control whose own words say pay or place the order with an amount on it ("Pay ₹160", "Pay 160"
 * with its ₹ an icon, "Place order ₹387"), as a payment page's are; a cart's "Proceed to Pay" names no amount.
 */
export function paysHere(nodes: readonly SnapNode[]): boolean {
  return nodes.some((n) => {
    if (n.visible === false || !(n.tag === "button" || n.role === "button" || n.tag === "a" || n.role === "link")) return false;
    const words = `${n.name || textUnderAll(n)}`.replace(/\s+/g, " ").trim();
    // Its spans' words run together in its name when the page sets them apart by style alone ("Pay160").
    return words.length <= 40 && /^(?:pay(?: now)?|place (?:the |your )?order|complete (?:the )?payment|make (?:the )?payment)(?:\b|(?=[\d₹$€£]))/i.test(words) && /\d/.test(words);
  });
}

/** "Link Walletly Account", "link your wallet", "Connect your PayPal account": a service's account or wallet linked to pay with. */
const LINKS = /\b(?:link|connect)\s+(?:your\s+|a\s+|an\s+)?(?:([\p{L}][\p{L}\p{N}&.'-]*(?:\s+[\p{L}][\p{L}\p{N}&.'-]*)?)\s+)?(account|wallet)\b/iu;
/** Words that name no other service: the site's own account, any account. */
const NOT_A_SERVICE = /^(?:existing|this|that|same|other|another|new|old|my|the|social|user|customer|bank)$/i;

/**
 * The page asks to link another service's account or wallet to pay with ("Link Walletly Account", "Enter mobile number to
 * link your wallet"), not to sign in to `site` itself: a wallet, or an account named by a service other than the site.
 */
export function linksAccount(text: string, site: string): boolean {
  const m = LINKS.exec(text);
  if (!m) return false;
  if (m[2]!.toLowerCase() === "wallet") return true;
  const name = (m[1] ?? "").trim();
  if (!name || NOT_A_SERVICE.test(name)) return false;
  const own = site.split(".")[0]!.toLowerCase();
  return !name.toLowerCase().split(/\s+/).some((w) => w === own);
}

/** A card network named by a logo's address or alt text, or a control's words. */
const NETWORK = /\b(?:visa|master ?card|rupay|amex|american ?express|maestro|diners|discover|jcb)\b/i;
/** Four digits alone among a row's words. */
const BARE_LAST4 = /^\d{4}$/;

/**
 * The row a card's last four digits sit in when its mask is drawn (`payWays`): the nearest box, within eight levels, that
 * also holds the card's CVV field or a network's logo, with at most 60 characters of words, no heading and no other
 * four digits in it (two would be two cards). Its label is its words with the digits shown masked ("ravi •••• 1881"),
 * its ref the nearest control on the way up (the row's own button), else its checkbox or radio; ticked when either is.
 */
function drawnMaskRow(n: SnapNode, last4: string): { label: string; ref?: string; checked: boolean; choices: string[] } | null {
  let ref: string | undefined;
  for (let a = n.parent, i = 0; a && i < 8; a = a.parent, i++) {
    if (hasHeading(a)) return null;
    if (!ref && a.ref && a.tag !== "#text") ref = a.ref;
    const words = cardRowWords(a);
    if (words.join(" ").length > 60 || words.filter((w) => BARE_LAST4.test(w)).length > 1) return null;
    const inside = descendants(a);
    const cvv = inside.some((c) => isField(c) && payFieldKind(c) === "card_cvv");
    const logo = inside.some((c) => (c.tag === "img" && NETWORK.test(`${c.attrs["alt"] ?? ""} ${c.attrs["src"] ?? ""}`)) || (!!c.name && NETWORK.test(c.name) && c.name.length <= 30));
    if (!cvv && !logo) continue;
    const tick = inside.find((c) => (c.role === "checkbox" || c.role === "radio") && c.ref);
    const checked = inside.some((c) => (c.role === "checkbox" || c.role === "radio") && (c.checked === true || c.attrs["aria-checked"] === "true"));
    const label = words.map((w) => (w === last4 ? `•••• ${last4}` : w)).join(" ");
    const r = ref ?? tick?.ref;
    const choices = inside.filter((c) => (c.role === "checkbox" || c.role === "radio") && c.ref).map((c) => c.ref!);
    return { label, ...(r ? { ref: r } : {}), checked, choices };
  }
  return null;
}

/** Every node under a box, in page order. */
function descendants(a: SnapNode): SnapNode[] {
  const out: SnapNode[] = [];
  const stack = [...a.children].reverse();
  while (stack.length) {
    const c = stack.pop()!;
    out.push(c);
    for (let i = c.children.length - 1; i >= 0; i--) stack.push(c.children[i]!);
  }
  return out;
}

/** A card row's words: its text in order, never a field's, a separator's or an action control's ("Pay 160", "Remove"). */
function cardRowWords(a: SnapNode): string[] {
  const out: string[] = [];
  const stack = [...a.children].reverse();
  while (stack.length) {
    const c = stack.pop()!;
    if (isField(c)) continue;
    if ((c.tag === "button" || c.role === "button") && ACTION.test(`${c.name || textUnderAll(c)}`.replace(/\s+/g, " ").trim())) continue;
    if (c.tag === "#text") {
      const t = (c.text ?? "").replace(/\s+/g, " ").trim();
      if (t && !/^[|•·*\-–—/]+$/.test(t)) out.push(t);
    }
    for (let i = c.children.length - 1; i >= 0; i--) stack.push(c.children[i]!);
  }
  return out;
}

/** A node's text, its text nodes joined. */
function textUnderAll(a: SnapNode): string {
  return descendants(a)
    .filter((c) => c.tag === "#text")
    .map((c) => c.text ?? "")
    .join(" ");
}

/** The words of a row a masked card number sits in (its owner's name, the network), up to 60 characters; its ref and state. */
function maskedRow(n: SnapNode): { label: string; ref?: string; checked: boolean } | null {
  let label = (n.text ?? "").replace(/\s+/g, " ").trim();
  let ref: string | undefined;
  let checked = false;
  for (let a = n.parent, i = 0; a && i < 4; a = a.parent, i++) {
    // A box with a heading in it is a section ("Preferred Payment"), not the card's row.
    if (hasHeading(a)) break;
    const words = textUnder(a);
    if (words.length > 60) break;
    if (words.length >= label.length) label = words;
    if (!ref && a.ref) ref = a.ref;
    if (a.checked === true || a.selected === true || a.attrs["aria-checked"] === "true" || a.attrs["aria-selected"] === "true") checked = true;
  }
  return label ? { label, ...(ref ? { ref } : {}), checked } : null;
}

/** A heading (h1-h6, role heading) among a box's descendants. */
function hasHeading(a: SnapNode): boolean {
  const stack = [...a.children];
  while (stack.length) {
    const c = stack.pop()!;
    if (/^h[1-6]$/.test(c.tag) || c.role === "heading") return true;
    stack.push(...c.children);
  }
  return false;
}

/** A box's text, its text nodes in order, spaces collapsed, cut past 80 characters; a button's or field's own words left out. */
function textUnder(a: SnapNode): string {
  const parts: string[] = [];
  const stack = [...a.children];
  while (stack.length && parts.join(" ").length <= 80) {
    const c = stack.shift()!;
    if (c.tag === "button" || c.role === "button" || isField(c)) continue;
    if (c.tag === "#text" && c.text?.trim() && c.text.trim() !== "|") parts.push(c.text.trim());
    stack.unshift(...c.children);
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * A way's name as the person's card shows it: a page's "Title. Subtitle" joined into one name becomes "Title (names)"
 * when the subtitle lists names ("Wallets. Walletly, Quick Pay & more" → "Wallets (Walletly, Quick Pay & more)"), else
 * the title alone ("Netbanking. Select from a list of banks" → "Netbanking").
 */
export function shownWay(label: string): string {
  const m = /^([^.]{2,32})\.\s+(.+)$/.exec(label.trim());
  if (!m) return label.trim();
  const [, title, rest] = m;
  // A list of names has a comma, "&" or "and more"; "Save and Pay via Cards." is an instruction.
  return /,|&|\band more\b/.test(rest!) && rest!.length <= 48 ? `${title} (${rest!.replace(/\.$/, "")})` : title!;
}

const FIELD_TAGS = new Set(["input", "textarea", "select"]);
const isField = (n: SnapNode): boolean => (FIELD_TAGS.has(n.tag) && !/^(?:radio|checkbox|button|submit|hidden|image|reset)$/i.test(n.attrs["type"] ?? "")) || /^(?:textbox|combobox|spinbutton|searchbox)$/.test(n.role) || n.attrs["contenteditable"] === "true";

/** The words a field is known by: its name, placeholder, label, id, name and autocomplete attributes. */
export function fieldWords(n: SnapNode): string {
  return [n.name, n.attrs["placeholder"], n.attrs["aria-label"], n.attrs["id"], n.attrs["name"], n.attrs["autocomplete"], n.attrs["data-testid"], n.attrs["title"]].filter(Boolean).join(" ");
}

/** The text of the field's row: its nearest boxes' words, up to 200 characters (a label beside an unnamed field). */
function rowWords(n: SnapNode): string {
  let a = n.parent;
  let text = "";
  for (let i = 0; a && i < 3 && text.length < 200; i++, a = a.parent) {
    const parts: string[] = [];
    const stack = [...a.children];
    while (stack.length && parts.join(" ").length < 200) {
      const c = stack.shift()!;
      if (c.text) parts.push(c.text);
      stack.unshift(...c.children);
    }
    text = parts.join(" ").replace(/\s+/g, " ").trim();
  }
  return text.slice(0, 200);
}

/** A field that takes a UPI ID, or null. */
export function upiField(nodes: readonly SnapNode[]): SnapNode | null {
  for (const n of nodes) if (n.visible !== false && !n.disabled && isField(n) && payFieldKind(n) === "upi_id") return n;
  return null;
}

/** A field that takes a card number, or null. */
export function cardField(nodes: readonly SnapNode[]): SnapNode | null {
  for (const n of nodes) if (n.visible !== false && !n.disabled && isField(n) && payFieldKind(n) === "card_number") return n;
  return null;
}

// ------------------------------------------------------------------ fields

/** What a payment field takes. */
export type PayField = "card_number" | "card_expiry" | "card_exp_month" | "card_exp_year" | "card_cvv" | "card_name" | "upi_id" | "bank_account" | "bank_ifsc" | "bank_routing" | "bank_holder" | "bank_name";

const DIGIT_GROUPS = /^\s*(?:\d{4}|x{4}|•{4}|\*{4}|0{4})(?:[\s-]+(?:\d{4}|x{4}|•{4}|\*{4}|0{4})){2,}/i;

/** Which payment value a field takes, from its own words (autocomplete first), else its row's; null when none. */
export function payFieldKind(n: SnapNode): PayField | null {
  const auto = (n.attrs["autocomplete"] ?? "").toLowerCase();
  if (/\bcc-number\b/.test(auto)) return "card_number";
  if (/\bcc-csc\b/.test(auto)) return "card_cvv";
  if (/\bcc-exp-month\b/.test(auto)) return "card_exp_month";
  if (/\bcc-exp-year\b/.test(auto)) return "card_exp_year";
  if (/\bcc-exp\b/.test(auto)) return "card_expiry";
  if (/\bcc-name\b/.test(auto)) return "card_name";
  const own = fieldWords(n);
  return fieldKindOf(own, n.attrs["placeholder"] ?? "") ?? fieldKindOf(rowWords(n), "");
}

function fieldKindOf(words: string, placeholder: string): PayField | null {
  const w = words.replace(/[_-]+/g, " ");
  if (/\b(?:cvv2?|cvc2?|cid|csc|security code|card code|card verification)\b/i.test(w)) return "card_cvv";
  if (/\bifsc\b/i.test(w)) return "bank_ifsc";
  if (/\b(?:routing|aba)\b/i.test(w)) return "bank_routing";
  if (/\b(?:upi|vpa)\b|virtual payment address|(?:username|yourname|name|example|mobile ?number)@/i.test(w)) return "upi_id";
  if (/\b(?:name on (?:the )?card|card ?holder|cardholder|card owner)\b/i.test(w)) return "card_name";
  if (/\b(?:exp(?:iry|iration)?|valid (?:thru|till|until|through))\b/i.test(w) || /\bmm ?\/ ?yy(?:yy)?\b/i.test(w)) {
    if (/\b(?:month|mm)\b/i.test(w) && !/\b(?:year|yy|yyyy)\b/i.test(w)) return "card_exp_month";
    if (/\b(?:year|yy|yyyy)\b/i.test(w) && !/\b(?:month|mm)\b/i.test(w)) return "card_exp_year";
    return "card_expiry";
  }
  if (/\b(?:card ?(?:no|number|num)|cardnumber|ccnum|cc ?num(?:ber)?|credit card|debit card)\b/i.test(w) || DIGIT_GROUPS.test(placeholder)) return "card_number";
  if (/\b(?:account ?holder|beneficiary(?: name)?|holder'?s? name|name (?:as )?(?:in|on|per) (?:the )?(?:bank|account))\b/i.test(w)) return "bank_holder";
  if (/\b(?:account ?(?:no|number|num)|a\/c ?(?:no|number)?|acc(?:ount)? ?(?:no|num))\b/i.test(w)) return "bank_account";
  if (/\bbank ?name\b/i.test(w)) return "bank_name";
  return null;
}

/** The placeholders of a pay step, and the fields each may go into. */
export const PAY_PLACEHOLDERS: Readonly<Record<string, readonly PayField[]>> = {
  "pay.upi_id": ["upi_id"],
  "pay.card_number": ["card_number"],
  "pay.card_expiry": ["card_expiry"],
  "pay.card_exp_month": ["card_exp_month", "card_expiry"],
  "pay.card_exp_year": ["card_exp_year", "card_expiry"],
  "pay.card_exp_yy": ["card_exp_year", "card_expiry"],
  "pay.card_cvv": ["card_cvv"],
  "pay.card_name": ["card_name", "bank_holder"],
  "pay.bank_account": ["bank_account"],
  "pay.bank_ifsc": ["bank_ifsc"],
  "pay.bank_routing": ["bank_routing"],
  "pay.bank_holder": ["bank_holder", "card_name"],
  "pay.bank_name": ["bank_name"],
};

/** Whether a secret's name is a pay step's. */
export const isPayPlaceholder = (name: string): boolean => name.startsWith("pay.");

/**
 * Why `names` (placeholders about to be typed) may not go into field `n`, or null: each pay value goes only into a field
 * that says it takes that value (a card number into a card number field, a UPI ID into a UPI ID field). A field that says
 * nothing of itself, in a row that says nothing either, takes none.
 */
export function payFieldRefusal(names: readonly string[], n: SnapNode | undefined): string | null {
  const pay = names.filter(isPayPlaceholder);
  if (!pay.length) return null;
  const kind = n ? payFieldKind(n) : null;
  const wrong = pay.filter((p) => !kind || !(PAY_PLACEHOLDERS[p] ?? []).includes(kind));
  if (!wrong.length) return null;
  return `Refused: ${wrong.map((p) => `{{${p}}}`).join(", ")} ${wrong.length > 1 ? "go" : "goes"} only into ${wrong.length > 1 ? "their own fields" : "its own field"} (${wrong.map((p) => (PAY_PLACEHOLDERS[p] ?? []).join(" or ").replace(/_/g, " ")).join("; ")}), and this field ${kind ? `takes a ${kind.replace(/_/g, " ")}` : "does not say it takes one"}. Type each into the field the page labels for it; if the page shows none, call ask_user with kind "pay".`;
}

// ------------------------------------------------------------------ the person's choice

/** What the page lets a saved method be used for. */
export interface PayPageCaps {
  /** A field for a UPI ID is on the page now. */
  upiEntry: boolean;
  /** A field for a card number is on the page now. */
  cardEntry: boolean;
}

/** The choices for the person, which one their words name (if any), and what each choice is. */
export interface PayChoices {
  options: PayChoice[];
  /** The way the person's words name, alone among the choices. */
  named?: PayChoice;
  /** The person's words give a UPI ID that is not saved (typed as a new one). */
  namedUpi?: string;
  /** The words name a kind the page offers several of: those, the person picks. */
  narrowed: boolean;
  allowNew: { upi?: boolean; card?: boolean };
  of: Map<string, { way?: PageWay; saved?: SavedPayMethod }>;
}

/** The person leaves the way to pay to the run. */
const ANY_WAY = /\b(?:any|whichever|whatever) (?:payment )?(?:way|method|option|mode)\b|\b(?:any|whichever) (?:works|is fine)\b|\b(?:your|you) (?:choice|call|decide|choose|pick)\b|\bup to you\b/i;
/** Words for each kind in the person's message ("with UPI", "by card", "cash on delivery"). */
const KIND_WORDS: ReadonlyArray<readonly [PayKind[], RegExp]> = [
  [["cod"], /\b(?:cash on delivery|pay on delivery|cod|pay (?:in )?cash)\b/i],
  [["upi_qr"], /\b(?:qr|scan(?:ning)?)\b/i],
  [["upi", "upi_qr"], /\b(?:upi|bhim|gpay upi|phonepe upi)\b/i],
  [["netbanking"], /\b(?:net ?banking|internet banking)\b/i],
  [["paylater"], /\bpay ?later\b|\blazypay\b|\bsimpl\b/i],
  [["emi"], /\bemi\b/i],
  [["giftcard"], /\b(?:gift ?card|voucher)\b/i],
  [["balance"], /\b(?:balance|credits|points|\w+ (?:money|cash))\b/i],
  [["wallet"], /\b(?:wallet|paytm|mobikwik|amazon pay|phonepe)\b/i],
  [["paypal"], /\b(?:paypal|venmo)\b/i],
  [["apple_pay"], /\bapple ?pay\b/i],
  [["google_pay"], /\bgoogle ?pay\b/i],
  [["card"], /\b(?:credit|debit) ?cards?\b|\b(?:by|with|using|my|the|saved) (?:\w+ )?cards?\b|\bcard\b/i],
];

/** Each kind as the person's card names it. */
const KIND_NAME: Partial<Record<PayKind, string>> = { cod: "cash on delivery", upi_qr: "a UPI QR", upi: "UPI", netbanking: "net banking", paylater: "pay later", emi: "EMI", giftcard: "gift cards", balance: "a balance or credits", wallet: "that wallet", paypal: "PayPal", apple_pay: "Apple Pay", google_pay: "Google Pay", card: "cards" };

/**
 * What the person's words ask to pay with that none of the choices is, as their card says it: "shop.example doesn't offer
 * UPI here." (30 Nov: a desktop checkout lists no UPI; asked to pay by UPI, the card showed the other ways with no word
 * of it). "" when every way the words name is offered, or they name none.
 */
export function unofferedNote(words: string, options: readonly PayChoice[], site: string): string {
  const missing: string[] = [];
  for (const [kinds, re] of KIND_WORDS) {
    if (!re.test(words) || options.some((o) => kinds.includes(o.kind))) continue;
    // "Pay by UPI QR" names QR and UPI: one line for both.
    const name = KIND_NAME[kinds[0]!] ?? kinds[0]!;
    if (!missing.includes(name) && !(kinds[0] === "upi" && missing.includes(KIND_NAME.upi_qr!))) missing.push(name);
  }
  return missing.length ? `${site} doesn't offer ${missing.join(" or ")} here.` : "";
}

const words4 = (s: string) => s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
const GENERIC = new Set(["card", "cards", "credit", "debit", "bank", "pay", "with", "upi", "saved", "the", "and", "visa", "mastercard", "rupay", "amex", "account", "net", "banking", "default", "main"]);

/**
 * The person's choice at the pay step: the page's own ways (the site's saved ones marked), pilotfish's saved ways the
 * page can take (a UPI ID where the page takes one or lists UPI; a card label where the page takes a new card and the
 * site keeps no card with its last 4, else that site card stands for it; a bank for net banking), the way their words
 * name, and the one to suggest (their words, else a saved default the page has, else the page's own pick).
 */
export function payChoices(ways: readonly PageWay[], saved: readonly SavedPayMethod[], words: string, caps: PayPageCaps): PayChoices {
  const options: PayChoice[] = [];
  const of = new Map<string, { way?: PageWay; saved?: SavedPayMethod }>();
  ways.forEach((w, i) => {
    const id = `w${i}`;
    options.push({ id, label: shownWay(w.label), kind: w.kind, source: w.saved ? "site" : "page" });
    of.set(id, { way: w });
  });
  const wayId = (w: PageWay) => `w${ways.indexOf(w)}`;
  const upiWay = ways.some((w) => (w.kind === "upi" || w.kind === "upi_qr") && !w.saved);
  const newCardWay = ways.some((w) => w.kind === "card" && !w.saved);
  for (const m of saved) {
    if (m.kind === "upi" && m.upi) {
      const site = ways.find((w) => w.vpa && sameVpa(w.vpa, m.upi!));
      if (site) {
        of.get(wayId(site))!.saved = m;
        continue;
      }
      if (!caps.upiEntry && !upiWay) continue;
      options.push({ id: `s:${m.id}`, label: m.nickname ? `${m.label} · ${m.nickname}` : m.label, kind: "upi", source: "saved" });
      of.set(`s:${m.id}`, { saved: m });
    } else if (m.kind === "card" && m.card) {
      const site = ways.find((w) => w.kind !== "other" && w.last4 === m.card!.last4);
      if (site) {
        of.get(wayId(site))!.saved = m;
        continue;
      }
      if (!caps.cardEntry && !newCardWay) continue;
      options.push({ id: `s:${m.id}`, label: m.nickname ? `${m.label} · ${m.nickname}` : m.label, kind: "card", source: "saved" });
      of.set(`s:${m.id}`, { saved: m });
    } else if (m.kind === "bank" && m.bank && ways.some((w) => w.kind === "netbanking")) {
      options.push({ id: `s:${m.id}`, label: `Net banking · ${m.bank.bankName ?? m.label}`, kind: "netbanking", source: "saved" });
      of.set(`s:${m.id}`, { saved: m });
    }
  }
  const allowNew = { ...(caps.upiEntry || upiWay ? { upi: true } : {}) };
  const out: PayChoices = { options, narrowed: false, allowNew, of };

  // What the words name: a UPI ID, a card's last 4, a nickname or bank, a kind; or the run's pick.
  const w = words.toLowerCase();
  const vpa = VPA.exec(words)?.[1]?.toLowerCase();
  const pick = (c: PayChoice | undefined) => (c ? (out.named = c) : undefined);
  if (vpa && !/[*•]/.test(vpa)) {
    const hit = options.find((c) => {
      const e = of.get(c.id)!;
      return (e.saved?.upi && (e.saved.upi.hash ? e.saved.upi.hash === vpaHash(vpa) : false)) || e.way?.vpa === vpa;
    });
    if (hit) pick(hit);
    else if (allowNew.upi) out.namedUpi = vpa;
  }
  const last4 = /\b(?:ending(?: in| with)?|ends (?:in|with)|last (?:4|four)(?: digits)?|x{2,}|\*{2,})\s*(\d{4})\b|\b(\d{4})\b(?=\s*(?:card|visa|master ?card|rupay|amex))/i.exec(words);
  if (!out.named && !out.namedUpi && last4) {
    const l4 = last4[1] ?? last4[2];
    const hits = options.filter((c) => {
      const e = of.get(c.id)!;
      return e.way?.last4 === l4 || e.saved?.card?.last4 === l4;
    });
    if (hits.length === 1) pick(hits[0]);
  }
  if (!out.named && !out.namedUpi) {
    // A nickname, or a bank or brand word the person used for one of them ("my HDFC card", "the work UPI").
    const said = new Set(words4(w).filter((x) => !GENERIC.has(x)));
    const hits = options.filter((c) => {
      const e = of.get(c.id)!;
      const names = [e.saved?.nickname ?? "", e.saved?.card?.issuer ?? "", e.saved?.bank?.bankName ?? "", e.way?.label ?? c.label].join(" ");
      return words4(names).some((x) => !GENERIC.has(x) && said.has(x));
    });
    if (hits.length === 1 && KIND_WORDS.some(([, re]) => re.test(w))) pick(hits[0]);
  }
  if (!out.named && !out.namedUpi) {
    for (const [kinds, re] of KIND_WORDS) {
      if (!re.test(w)) continue;
      const hits = options.filter((c) => kinds.includes(c.kind));
      if (!hits.length) continue;
      if (hits.length === 1) pick(hits[0]);
      else {
        // "with my saved card" / "my card": the site's or pilotfish's saved ones of that kind, when one only.
        const savedHits = /\b(?:saved|my)\b/.test(w) ? hits.filter((c) => c.source !== "page") : [];
        if (savedHits.length === 1) pick(savedHits[0]);
        else out.narrowed = true;
        if (!out.named) {
          // The kind's ways first: the person picks among them (the rest stay below).
          const rank = (c: PayChoice) => (kinds.includes(c.kind) ? 0 : 1);
          options.sort((a, b) => rank(a) - rank(b));
        }
      }
      break;
    }
  }
  if (!out.named && !out.namedUpi && ANY_WAY.test(w)) pick(suggestion(options, of));
  const rec = out.named ?? suggestion(options, of);
  if (rec) rec.recommended = true;
  return out;
}

/** The way to suggest: a site's saved way that is a saved default here, a saved default, the site's own pick, a site-saved way. */
function suggestion(options: readonly PayChoice[], of: PayChoices["of"]): PayChoice | undefined {
  const e = (c: PayChoice) => of.get(c.id)!;
  return (
    options.find((c) => c.source === "site" && e(c).saved?.isDefault) ??
    options.find((c) => c.source === "saved" && e(c).saved?.isDefault) ??
    options.find((c) => e(c).way?.checked) ??
    options.find((c) => c.source === "site") ??
    options.find((c) => c.source === "saved")
  );
}

// ------------------------------------------------------------------ the page after the press

/** What a payment page shows after the pay button. */
export interface PayStageRead {
  state: "failed" | "done" | "qr" | "upi_request" | "bank_app" | "netbanking" | "pending";
  /** The page's own words for it (failed: why). */
  words?: string;
  /** Seconds left on the page's timer, when it shows one. */
  secondsLeft?: number;
  /** A UPI ID the page shows the request went to. */
  vpa?: string;
  /** A bank the page names. */
  bank?: string;
}

const FAILED = /\b(?:payment|transaction)\s+(?:has\s+|was\s+)?(?:failed|declined|unsuccessful|cancell?ed|timed out|expired)\b|\b(?:payment|transaction) (?:was )?not (?:successful|completed|processed)\b|\bincorrect otp\b|\binvalid otp\b|\binsufficient (?:funds|balance)\b|\bcard (?:was |has been )?declined\b|\bcould not (?:complete|process) (?:the |your )?payment\b|\bpayment request (?:has )?expired\b/i;
const DONE = /\b(?:order (?:has been )?(?:placed|confirmed|successful)|payment (?:was )?(?:successful|received|complete(?:d)?|done)|thank you for (?:your )?(?:order|payment|purchase)|booking (?:is )?confirmed|your order is confirmed|order id\s*[:#]?\s*\w{4,})\b/i;
const PENDING = /\b(?:processing (?:your )?payment|payment (?:is )?(?:processing|pending|in progress|under process)|do not (?:refresh|close|press back|go back|reload)|don'?t (?:refresh|close|press back|go back)|verifying (?:your )?payment|awaiting (?:payment )?confirmation|waiting for (?:the )?(?:payment|confirmation|bank))\b/i;
const UPI_REQUEST = /\b(?:approve|accept|complete|authori[sz]e) (?:the |this )?(?:payment |collect )?request\b|\brequest (?:has been |was )?sent to\b|\bpayment request (?:has been )?(?:sent|raised)\b|\b(?:open|check|go to) (?:your |the )?(?:upi|bhim|gpay|phonepe|paytm) app\b|\bcollect request\b/i;
const BANK_APP = /\b(?:approve|authori[sz]e|confirm|authenticate)\b[^.\n]{0,40}\b(?:in|on|using|via|through) (?:your |the )?(?:bank(?:ing)?|mobile|card issuer'?s?) app\b|\bcheck your (?:bank(?:ing)?|mobile) app\b/i;
const NETBANK = /\b(?:net ?banking|internet banking|customer id|user ?id|login id|corporate id)\b/i;
const QR_WORDS = /\b(?:scan|qr)\b/i;
const TIMER = /\b([0-5]?\d):([0-5]\d)\b/;

/**
 * The payment state a page shows after the pay button, or null when it shows none of these: failed, done (order placed,
 * payment successful), a QR to scan, a request in the person's UPI app, an approval in their bank app, a bank's sign-in,
 * still processing. Failed and done come first: a page that says either has moved on from the rest.
 */
export function readPayStage(nodes: readonly SnapNode[], text: string): PayStageRead | null {
  const t = text.slice(0, 8_000);
  const line = (re: RegExp) => {
    const m = re.exec(t);
    if (!m) return undefined;
    const start = t.lastIndexOf("\n", m.index) + 1;
    const end = t.indexOf("\n", m.index + m[0].length);
    return t.slice(start, end < 0 ? undefined : end).trim().slice(0, 160);
  };
  const timer = TIMER.exec(t);
  const secondsLeft = timer && Number(timer[1]) <= 30 ? Number(timer[1]) * 60 + Number(timer[2]) : undefined;
  const vpa = VPA.exec(t)?.[1]?.toLowerCase();
  const extra = { ...(secondsLeft !== undefined ? { secondsLeft } : {}), ...(vpa ? { vpa } : {}) };
  if (FAILED.test(t)) return { state: "failed", words: line(FAILED) ?? "payment failed" };
  if (DONE.test(t) && !PENDING.test(t)) return { state: "done", words: line(DONE) ?? "" };
  if (qrNode(nodes) && QR_WORDS.test(t)) return { state: "qr", ...extra };
  if (UPI_REQUEST.test(t)) return { state: "upi_request", ...extra };
  if (BANK_APP.test(t)) return { state: "bank_app", ...extra };
  if (NETBANK.test(t) && nodes.some((n) => n.visible !== false && n.tag === "input" && (n.attrs["type"] ?? "").toLowerCase() === "password")) return { state: "netbanking" };
  if (PENDING.test(t)) return { state: "pending", ...extra };
  return null;
}

/**
 * The QR code on the page: a square picture (img, canvas, svg, or a role img) at least 96 px a side, whose own words or
 * its row's say QR, scan or UPI, or whose image address says qr; the largest such.
 */
export function qrNode(nodes: readonly SnapNode[]): SnapNode | null {
  let best: SnapNode | null = null;
  let area = 0;
  for (const n of nodes) {
    if (n.visible === false || !n.rect) continue;
    if (!(n.tag === "img" || n.tag === "canvas" || n.tag === "svg" || n.role === "img")) continue;
    const { width, height } = n.rect;
    if (width < 96 || height < 96 || width / height < 0.8 || width / height > 1.25) continue;
    const own = `${n.name} ${n.attrs["alt"] ?? ""} ${n.attrs["src"]?.slice(0, 200) ?? ""} ${n.attrs["class"] ?? ""} ${n.attrs["id"] ?? ""}`;
    if (!/\b(?:qr|scan|upi)\b|qr[-_]?code|qrcode/i.test(own) && !/\b(?:qr|scan|upi)\b/i.test(rowWords(n))) continue;
    if (width * height > area) {
      best = n;
      area = width * height;
    }
  }
  return best;
}

/** A upi://pay link the page offers (an anchor's address, or one written out), or undefined. */
export function upiLinkOf(nodes: readonly SnapNode[], text: string): string | undefined {
  for (const n of nodes) {
    const href = n.attrs["href"];
    if (href && /^upi:\/\/pay\?/i.test(href)) return href.slice(0, 1_000);
  }
  return /\bupi:\/\/pay\?[^\s"'<>]{8,1000}/i.exec(text)?.[0];
}

/** The note for the model after the person's pick, for each kind of pick (what to select and type, then press again). */
export function pickNote(p: { label: string; ref?: string; kind: PayKind; source: PayChoice["source"]; upi?: boolean; card?: boolean; saveOnSite?: boolean; bank?: string }): string {
  const at = p.ref ? ` (${p.ref})` : "";
  if (p.upi)
    return `The person chose to pay by UPI ID ("${p.label}"). Pick the page's UPI ID option${at} ("Pay via UPI ID", "Enter UPI ID", "Add new UPI ID"), type {{pay.upi_id}} into its UPI ID field (never the ID itself), press its Verify when it has one, check the total, then press the pay button again: it goes through without asking. A request then goes to the person's UPI app: the system tells them. If the page takes no UPI ID and shows a QR code instead, leave it on screen: the system shows it to the person.`;
  if (p.card)
    return `The person gave the card to pay with for this payment ("${p.label}"). Pick the page's option for a new card${at} ("Credit / Debit card", "Add new card"), then type {{pay.card_number}} into the card number field, the expiry as {{pay.card_expiry}} (MM/YY; where month and year are apart: {{pay.card_exp_month}} and {{pay.card_exp_year}}, or {{pay.card_exp_yy}} for a two-digit year), {{pay.card_cvv}} into the CVV field and {{pay.card_name}} where it asks the name on the card. ${p.saveOnSite ? "Tick the page's box to save the card on the site." : "Leave the page's box to save the card on the site unticked."} Check the total, then press the pay button again: it goes through without asking. Never type card details any other way. The bank's OTP or app approval that follows goes to the person.`;
  if (p.kind === "card" && p.source === "site")
    return `The person chose to pay with their card saved on the site, "${p.label}". Select it${at}; if the page asks for its CVV, type {{pay.card_cvv}} (the person is asked for it then). Check the total, then press the pay button again: it goes through without asking. The bank's OTP or app approval that follows goes to the person.`;
  if (p.kind === "netbanking" && p.bank)
    return `The person chose net banking with ${p.bank}. Select net banking${at}, then ${p.bank} in its list of banks, check the total, then press the pay button again: it goes through without asking. The bank's own sign-in that follows is the person's: never type anything there.`;
  if (p.kind === "upi_qr" || p.kind === "upi")
    return `The person chose to pay with "${p.label}". Select it${at}, check the total, then press the pay button again: it goes through without asking. A QR code the page then shows is shown to the person by the system: leave it on screen and wait.`;
  return `The person chose to pay with "${p.label}". Select that on this page${at}, check the total, then press the pay button again: it goes through without asking. Do not ask about the way to pay again.`;
}

/** A task about the person's own bank details (a refund or payout to their bank, a beneficiary's details). */
export const BANK_WORDS = /\b(?:bank (?:account|details)|account (?:number|details)|ifsc|routing number|refund (?:it |the money )?(?:to|into) (?:my )?(?:bank|account)|payout|beneficiary|neft|imps|rtgs)\b/i;

/** The executor's line for a saved bank account the task's forms may ask for, with its placeholders (never the values). */
export function bankNoteFor(m: SavedPayMethod, sites: readonly string[]): string {
  const on = sites.length ? ` on ${sites.join(", ")}` : "";
  const code = m.bank?.ifsc ? "{{pay.bank_ifsc}} (IFSC)" : "{{pay.bank_routing}} (routing number)";
  return `SAVED BANK ACCOUNT (the person's own, for a form${on} that asks for their bank details, such as a refund or payout to their bank): ${m.label}. Type the holder's name as {{pay.bank_holder}}, the account number as {{pay.bank_account}} (again where the form asks to confirm it), ${code} and the bank's name as {{pay.bank_name}}, each only into the field labelled for it. Never use it to send money, add a payee for a transfer, or anything else the task does not ask.`;
}
