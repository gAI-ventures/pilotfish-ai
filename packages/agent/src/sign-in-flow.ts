// A sign-in owned by the harness, as a small explicit state machine (29 Nov), not prompt rules. Real users' runs
// failed at sign-in more than anywhere else (the main cause in 26 of 121 failed runs, a cause in 38): an answer
// "code login" that was never acted on, the same sign-in question asked three times, a phone number typed into an
// email-only field, an unresolved `{{...}}` placeholder typed as text, a code sent again while the first was still on
// its way (the site cancels the first), a page tool that failed on every call. This module holds the decisions, with
// no page and no model in it; agent.ts acts on them.
//
// For one site the flow goes: choose the way (the task's words, a saved login, an answer the person already gave, the
// one way the page offers, else one choice question) → type the identifier into a field that takes it → send the code
// once → wait for it (a saved authenticator key, the inbox, then the person, asked once) → type it → signed in.

import { looksLikePhone, signInPreference, type SignInWay } from "./sign-in.js";

/** What a text input takes, read from its type, inputmode, autocomplete, pattern and words. */
export type FieldTakes = "phone" | "email" | "either" | "user" | "code" | "password" | "other";

/** The parts of a snapshot node read here (a `SnapNode` is one). */
export interface FieldShape {
  tag: string;
  attrs: Record<string, string>;
  name?: string;
}

const PHONE_WORDS = /\b(phone|mobile|cell(phone)?|msisdn|tel(ephone)?)\b|\bmob(ile)?[\s_-]?(no|num(ber)?)\b/i;
const EMAIL_WORDS = /\be-?mail\b/i;
const USER_WORDS = /\b(user ?name|user ?id|log ?in( id| name)?|account (number|name|id)|member (id|number)|customer (id|number))\b/i;
const CODE_WORDS = /\b(otp|one[- ]time|verification|passcode|security code|code)\b/i;
const NOT_TEXT = new Set(["hidden", "checkbox", "radio", "submit", "button", "image", "file", "reset", "range", "color", "date", "datetime-local", "month", "week", "time"]);

/**
 * What a field takes. A field a phone number may go in: type tel, inputmode tel, autocomplete tel*, a pattern of digits
 * only, or its words name a phone; an email: type email, inputmode email, autocomplete email, a pattern with "@", or its
 * words name an email; both named ("Email or mobile number"): either; a username or login id: user (an email, a phone or
 * a name all go there). A code box or a password field is neither.
 */
export function fieldTakes(n: FieldShape): FieldTakes {
  const tag = n.tag.toLowerCase();
  if (tag !== "input") return "other";
  const type = (n.attrs["type"] ?? "text").toLowerCase();
  if (NOT_TEXT.has(type)) return "other";
  if (type === "password") return "password";
  const ac = (n.attrs["autocomplete"] ?? "").toLowerCase();
  if (ac.includes("one-time-code")) return "code";
  const mode = (n.attrs["inputmode"] ?? "").toLowerCase();
  const pattern = n.attrs["pattern"] ?? "";
  const words = [n.name, n.attrs["name"], n.attrs["id"], n.attrs["placeholder"], n.attrs["aria-label"], n.attrs["title"]].filter(Boolean).join(" ");
  const phoneWords = PHONE_WORDS.test(words);
  const emailWords = EMAIL_WORDS.test(words);
  // The browser's own reading of the field first: its type, keyboard and autofill say what it takes.
  const typedPhone = type === "tel" || mode === "tel" || /\btel\b|\btel-/.test(ac);
  const typedEmail = type === "email" || mode === "email" || /\bemail\b/.test(ac);
  if (typedEmail && !phoneWords) return "email";
  if (typedPhone && !emailWords) return "phone";
  if ((phoneWords && emailWords) || (typedPhone && emailWords) || (typedEmail && phoneWords)) return "either";
  if (phoneWords) return "phone";
  if (emailWords) return "email";
  if (/\busername\b/.test(ac) || USER_WORDS.test(words)) return "user";
  // A pattern of digits only, seven or more of them (a code box's pattern is one digit, or six): a phone number.
  const digits = /^\^?(?:\\d|\[0-9\])(?:\{(\d+)(?:,(\d*))?\}|([+*]))?\$?$/.exec(pattern.trim());
  if (digits && !CODE_WORDS.test(words)) {
    const most = digits[2] !== undefined ? (digits[2] === "" ? Infinity : Number(digits[2])) : digits[1] ? Number(digits[1]) : digits[3] ? Infinity : 1;
    if (most >= 7) return "phone";
  }
  if (pattern.includes("@")) return "email";
  if (CODE_WORDS.test(words) || n.attrs["maxlength"] === "1") return "code";
  return "other";
}

export type IdentifierKind = "phone" | "email";

/** A value's kind as an identifier: a phone number, an email address, or neither (a username). */
export function identifierKindOf(value: string): IdentifierKind | null {
  const v = value.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return "email";
  if (looksLikePhone(v)) return "phone";
  return null;
}

/** Whether an identifier of `kind` may be typed into a field that takes `takes`. */
export function identifierFits(kind: IdentifierKind, takes: FieldTakes): boolean {
  if (takes === "either" || takes === "user") return true;
  return kind === takes;
}

const TAKES_WORDS: Record<FieldTakes, string> = {
  phone: "a phone number",
  email: "an email address",
  either: "an email address or a phone number",
  user: "a username",
  code: "a code",
  password: "a password",
  other: "something else",
};

/**
 * Why `value` (the identifier a placeholder stands for) may not go into a field that takes `takes`, or null. A phone
 * number is never typed into an email-only field, nor an email into a phone field (real runs: a
 * phone typed where the form wanted an email, the site refused it, and the same question came back three times).
 */
export function identifierMismatch(value: string, takes: FieldTakes): { kind: IdentifierKind; takes: FieldTakes; words: string } | null {
  const kind = identifierKindOf(value);
  if (!kind || (takes !== "phone" && takes !== "email") || identifierFits(kind, takes)) return null;
  return { kind, takes, words: TAKES_WORDS[takes] };
}

export const takesWords = (t: FieldTakes): string => TAKES_WORDS[t];

/** `{{name}}` placeholders in a text. */
const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

/**
 * The placeholders still in a text after substitution: names no secret here stands for. Typing them would put the
 * literal "{{…}}" into the field (a real run: a phone field held "{{<another site>.username}}"), so the run
 * refuses and says which ones it has.
 */
export function unresolvedPlaceholders(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]!))];
}

/** A placeholder of an identifier the person gave for a code (`SecretBroker.addIdentifier`): `{{<site>.entered_phone}}`. */
export const IDENTIFIER_PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_.-]+\.entered_(?:phone|email))\s*\}\}/;

/** Placeholder names that stand for a secret (a site's login, a code), as opposed to a page's own template text. */
export const SECRET_NAME = /\.|user|pass|code|phone|mobile|e-?mail|login|otp|pin|secret|token|key/i;

const PHONE_WAY = /\b(?:use|with|via|continue with|sign ?in with|log ?in with|login with|enter) (?:your |a |my )?(?:phone|mobile)(?: number| no\.?)?\b|\b(?:log ?in|sign ?in|login|continue) (?:with|via|using) (?:an? )?otp\b/i;
const EMAIL_WAY = /\b(?:use|with|via|continue with|sign ?in with|log ?in with|login with|enter) (?:your |an? |my )?e-?mail(?: address)?(?: instead)?\b|\be-?mail me an? (?:code|link)\b/i;

/** Whether a button, link or tab switches the page's sign-in to a phone number (or an email) for a code. */
export function wayControl(name: string, kind: IdentifierKind): boolean {
  return (kind === "phone" ? PHONE_WAY : EMAIL_WAY).test(name);
}

/** A button that moves a sign-in form on once its identifier is typed. */
export const NEXT_CONTROL = /^(?:continue|next|proceed|submit|log ?in|sign ?in|login|verify|get started|go|ok|done)\b/i;
/** Buttons that are never a sign-in form's next step. */
export const NOT_NEXT = /\b(?:cancel|back|close|google|apple|facebook|microsoft|github|twitter|linkedin|sso|forgot|reset|password|sign ?up|register|create)\b/i;

/**
 * A phone number or an email the person wrote in their own words to sign in with ("log in with 98765 43210 and the
 * OTP"): the run types it itself and asks only for the code, never a sign-in question. Only when the words name signing
 * in or a code; null otherwise (a phone number in a delivery note is no login).
 */
export function wordsIdentifier(words: string): { value: string; kind: IdentifierKind } | null {
  if (!/\b(?:sign|log) ?in|\blogin\b|\botp\b|\bone[- ]time\b|\bverification code\b|\bcode\b/i.test(words)) return null;
  const email = /[^\s@<>()"',;]+@[^\s@<>()"',;]+\.[a-z]{2,}/i.exec(words)?.[0];
  if (email && /\b(?:sign|log) ?in|\blogin\b|\be-?mail\b/i.test(words)) return { value: email, kind: "email" };
  // A date or an amount is no phone number: ten digits or more, a leading "+", or the words naming a phone.
  const phoneSaid = /\b(?:phone|mobile|cell|number)\b/i.test(words);
  for (const m of words.matchAll(/\+?\d[\d\s().-]{5,18}\d/g)) {
    const v = m[0].trim();
    const digits = v.replace(/\D/g, "").length;
    if (looksLikePhone(v) && (digits >= 10 || v.startsWith("+") || phoneSaid) && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return { value: v, kind: "phone" };
  }
  return null;
}

/** A control that sends or sends again a sign-in code or link ("Send OTP", "Get code", "Resend", "Text me a code"). */
export const SEND_CODE_CONTROL =
  /\b(?:re-?send|send (?:it |the code |a new code |code |otp )?again|(?:send|get|request|text|email) (?:me )?(?:an? |the |another |new |a new )?(?:one[- ]time |verification |login |sign[- ]?in |security )?(?:otp|code|passcode|password|sms|link|pin)\b|didn.?t (?:get|receive))/i;

/** Whether a control's name says it sends or resends a sign-in code. */
export const sendsCode = (name: string): boolean => SEND_CODE_CONTROL.test(name);

/** The site's own words that its code or link is no longer good: then, and only then, a new one may be asked for. */
export const CODE_EXPIRED = /\b(?:code|otp|one[- ]time password|passcode|link)\b[^.!?\n]{0,40}\b(?:has |have |is )?(?:expired|timed out|no longer valid)\b|\bexpired (?:code|otp|link)\b|\b(?:request|get) a new (?:code|otp|link)\b/i;

/**
 * A control that takes a passkey or security-key page to the site's other ways ("Other ways to sign in", "Sign in
 * another way", "Use your password instead", "Can't use your passkey?"): an org sign-in that always lands on the passkey
 * page (seven runs, about 23 minutes of a person's time, no form field reached) is passed by this route, never by a
 * live-view wait.
 */
export const OTHER_WAYS =
  /\b(?:other ways? to (?:sign|log) ?in|(?:sign|log) ?in (?:another|a different) way|(?:use|try) (?:another|a different|other) (?:way|method|option)|try another way|more (?:sign[- ]?in |login )?options|other (?:sign[- ]?in |login )?options|use (?:your |a |my )?password(?: instead)?|(?:sign|log) ?in with (?:a |your |my )?password|use (?:a |an )?(?:verification )?code(?: instead)?|(?:can['’]?t|cannot|unable to) use (?:your |my |a )?(?:passkey|security key)|(?:i )?don['’]?t have (?:my |a )?(?:passkey|security key|device))\b/i;

/** How a run signs in to a site. */
export type SignInMethod = "password" | "phone_code" | "email_code" | "passkey" | "provider";

/** A saved login's shape, as the run may know it (never its values). */
export interface SavedLoginShape {
  password: boolean;
  /** Its OTP tag: where the site sends its codes. */
  otp?: "sms" | "email";
}

/** The way chosen, and where it came from; or the ways to ask the person to choose between; or nothing to go on. */
export type MethodChoice = { method: SignInMethod; from: "task" | "saved" | "answered" | "page" } | { ask: SignInWay[] } | null;

const FORM_METHOD: Partial<Record<SignInWay, SignInMethod>> = { password: "password", phone_code: "phone_code", email_code: "email_code", passkey: "passkey" };

/**
 * The way to sign in, in order: the way the person already answered in this conversation (never asked twice), the
 * task's and their messages' own words ("with my phone number", "the code to my email"), a saved login for the site (a
 * password, else its OTP tag), the one way the page offers; else, the page offering two or more, one choice question
 * listing them (`ask`); else nothing to go on (null). A way the words or the saved login name is taken whether or not
 * the page shows it yet (a page that takes the identifier first shows the rest after it).
 */
export function chooseSignInMethod(o: { words: readonly string[]; saved?: SavedLoginShape; answered?: SignInMethod; offered: readonly SignInWay[] }): MethodChoice {
  if (o.answered) return { method: o.answered, from: "answered" };
  const said = signInPreference(o.words);
  if (said) return { method: said === "phone" ? "phone_code" : said === "email_code" ? "email_code" : "password", from: "task" };
  if (o.saved) {
    if (o.saved.password) return { method: "password", from: "saved" };
    if (o.saved.otp) return { method: o.saved.otp === "sms" ? "phone_code" : "email_code", from: "saved" };
  }
  const ways = o.offered.filter((w) => w !== "identifier_first");
  if (ways.length === 1 && FORM_METHOD[ways[0]!]) return { method: FORM_METHOD[ways[0]!]!, from: "page" };
  if (o.offered.length >= 2) return { ask: [...o.offered] };
  return null;
}

/** Whether the task's own words ask to sign in before anything else ("sign in first", "log in, then …"). */
export function signInFirstAsked(task: string): boolean {
  return /\b(?:first|before (?:anything|you|searching|browsing|starting))\b[^.!?\n]{0,30}\b(?:sign|log) ?in\b|\b(?:sign|log) ?in\b[^.!?\n]{0,30}\b(?:first|before (?:anything|you|searching|browsing|starting))\b|^\s*(?:please\s+)?(?:sign|log) ?in(?:to)?\b[^.!?\n]{0,60}\b(?:then|and then|after that)\b/i.test(task);
}

/**
 * The person's words use something their account on the site keeps: their saved address, card, location or details ("use
 * my saved address if one is set", "use one of my saved cards", "my saved delivery address Home"). Only a signed-in page
 * lists those, so signing in comes first (1 Dec, a real session: answered "use my saved address", the run set a typed
 * location signed out, asked for the address again, and found the saved list only after a later sign-in).
 */
export function usesAccountKept(text: string): boolean {
  return /\b(?:my|our|the)\s+(?:saved|stored|default)\s+(?:[a-z]+\s+){0,2}?(?:address(?:es)?|cards?|payment(?:\s+methods?)?|details|location|upi(?:\s+ids?)?)\b|\bsaved\s+(?:address(?:es)?|cards?|locations?)\b|\b(?:one of )?my saved\b/i.test(text);
}

/**
 * The executor's line for a task that needs the person's account (29 Nov): sign-in is a soft prerequisite. What works
 * signed out (setting the location, opening a menu or a product, searching) comes first; the sign-in happens at the
 * step that needs it (the cart, checkout, the account's own pages), unless the task asks to sign in first. Five real
 * runs never reached the location or the menu because they stopped at a sign-in loop first.
 */
export const SIGN_IN_WHEN_NEEDED =
  "ACCOUNT: this task needs the person's own account on the site. Do what works signed out first (set the location, open the menu or the product, search), and sign in at the step that needs it (the cart, checkout, the account's own pages), or at once when the site will not go on without it. Look whether the site shows you signed in (an account menu, their name or initials); if not, open its sign-in and call ask_user with kind \"login\" saying what the account is needed for (a saved login is typed by the harness by itself). If the person skips it, do all you can without an account and say what needed one.";

/** How long a code sent is taken to be on its way: past it, a new one may be asked for (codes last 5-10 minutes). */
export const CODE_PENDING_MS = 10 * 60_000;

/**
 * A question about what signing in asks (a one-time code, a password, credentials): never asked up front. A code does
 * not exist until the site sends it, and secrets go through the sign-in hand-off (a sealed form), never a plain question
 * whose answer reaches the model. A postal "PIN code", a promo or coupon code and a zip code are not sign-in values.
 */
export const SIGN_IN_ASK =
  /\b(?:otp|one[- ]time|passcodes?|passwords?|passphrase|two[- ]factor|2fa|mfa|verification code|security code|auth(?:entication)? code|(?:log ?in|sign[- ]?in) (?:code|details|credentials)|credentials|username)\b|\bcode\b[^?]{0,40}\b(?:sent|texted|emailed|text(?:s|ed)? (?:to )?(?:you|me)|receive[ds]?)\b/i;
/** The account to sign in with (an email, phone or account named beside logging in): the sign-in card asks it. */
const SIGN_IN_WORD = /\b(?:sign|log)[- ]?(?:in|on|into)\b|\blogin\b/i;
const IDENTIFIER_WORD = /\b(?:e-?mail|phone|mobile|number|account|user ?id)\b/i;
export const asksSignIn = (question: string): boolean => SIGN_IN_ASK.test(question) || (SIGN_IN_WORD.test(question) && IDENTIFIER_WORD.test(question));

/** Where a site's sign-in stands in a run. */
export type SignInStage = "start" | "identifier" | "code_sent" | "code_given" | "accepted" | "signed_in" | "refused";

interface SiteFlow {
  stage: SignInStage;
  /** When the code was last sent (ms), and how often in the run. */
  sentAt: number;
  sends: number;
  /** A new code may be asked for once: the site said the code expired, or the person asked for another. */
  resendOk: boolean;
  /** The identifier placeholder typed for it. */
  identifier?: string;
  /** What the person answered for this site in this conversation (a way, an identifier, a login): never asked again. */
  answered: Set<string>;
}

/**
 * The sign-in state of every site in a run, shared by its executors (a retry leg, a stronger model, the next part).
 * Keyed by site; a code sent from any page of a site cancels one sent from another page of it.
 */
export class SignInFlows {
  private readonly sites = new Map<string, SiteFlow>();

  private of(site: string): SiteFlow {
    let f = this.sites.get(site);
    if (!f) this.sites.set(site, (f = { stage: "start", sentAt: 0, sends: 0, resendOk: false, answered: new Set() }));
    return f;
  }

  stage(site: string): SignInStage {
    return this.sites.get(site)?.stage ?? "start";
  }

  /** The identifier was typed (its placeholder's name). */
  identifierTyped(site: string, name: string): void {
    const f = this.of(site);
    f.identifier = name;
    if (f.stage === "start" || f.stage === "refused") f.stage = "identifier";
  }

  identifier(site: string): string | undefined {
    return this.sites.get(site)?.identifier;
  }

  /** The site sent a code (its code step shows after a send, or the person was asked for it). */
  codeSent(site: string, at = Date.now()): void {
    const f = this.of(site);
    if (f.stage === "code_sent" && at - f.sentAt < CODE_PENDING_MS && !f.resendOk) return;
    f.stage = "code_sent";
    f.sentAt = at;
    f.sends++;
    f.resendOk = false;
  }

  /** A code was given for the site (the person's, the inbox's, the authenticator's). */
  codeGiven(site: string): void {
    const f = this.of(site);
    if (f.stage === "code_sent" || f.stage === "identifier" || f.stage === "start") f.stage = "code_given";
  }

  /** The site took the code (its code step went): nothing is on its way any more. */
  accepted(site: string): void {
    const f = this.sites.get(site);
    if (f && (f.stage === "code_sent" || f.stage === "code_given")) f.stage = "accepted";
  }

  /** The site said its code expired: one new code may be asked for. */
  expired(site: string): void {
    const f = this.sites.get(site);
    if (f && (f.stage === "code_sent" || f.stage === "code_given")) f.resendOk = true;
  }

  /** The person asked for a new code: one may be sent. */
  resendAsked(site: string): void {
    this.of(site).resendOk = true;
  }

  signedIn(site: string): void {
    const f = this.of(site);
    f.stage = "signed_in";
    f.resendOk = false;
  }

  refused(site: string): void {
    this.of(site).stage = "refused";
  }

  /** A code is on its way for the site: sent within CODE_PENDING_MS, not expired, not asked again, not signed in. */
  pending(site: string, now = Date.now()): boolean {
    const f = this.sites.get(site);
    return !!f && (f.stage === "code_sent" || f.stage === "code_given") && now - f.sentAt < CODE_PENDING_MS && !f.resendOk;
  }

  /** How many codes the site was sent in this run. */
  sends(site: string): number {
    return this.sites.get(site)?.sends ?? 0;
  }

  /** Why pressing a send or resend control must wait, or null. */
  sendGuard(site: string, now = Date.now()): string | null {
    if (!this.pending(site, now)) return null;
    const f = this.sites.get(site)!;
    const ago = Math.max(1, Math.round((now - f.sentAt) / 1000));
    return `Not pressed: ${site} sent a sign-in code ${ago} s ago, and it is still on its way. Sending again makes the site send a new code and cancel the first, so the code the person reads would be refused. Ask for this one with ask_user kind "code" (its field may still be drawing: look at the page again). A new code is sent only when the site says the code expired, or when the person asks for one (the code question offers that).`;
  }

  /** Why typing the identifier again (which sends a new code) must wait, or null. */
  identifierGuard(site: string, now = Date.now()): string | null {
    if (!this.pending(site, now)) return null;
    const f = this.sites.get(site)!;
    const ago = Math.max(1, Math.round((now - f.sentAt) / 1000));
    return `Not typed: the phone number or email for ${site} was already sent ${ago} s ago, and its code is on its way. Submitting it again sends a new code and cancels the first. Ask for the code with ask_user kind "code"; do not go back to the number.`;
  }

  /** The person answered `what` for the site in this conversation ("method", "identifier", "login"). */
  answered(site: string, what: string): void {
    this.of(site).answered.add(what);
  }

  wasAnswered(site: string, what: string): boolean {
    return !!this.sites.get(site)?.answered.has(what);
  }
}
