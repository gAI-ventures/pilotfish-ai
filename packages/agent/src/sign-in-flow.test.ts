import { describe, expect, it } from "vitest";
import {
  chooseSignInMethod,
  CODE_EXPIRED,
  CODE_PENDING_MS,
  fieldTakes,
  identifierFits,
  identifierKindOf,
  identifierMismatch,
  OTHER_WAYS,
  sendsCode,
  signInFirstAsked,
  SignInFlows,
  unresolvedPlaceholders,
  wayControl,
  wordsIdentifier,
} from "./sign-in-flow.js";

const input = (attrs: Record<string, string>, name = "") => ({ tag: "input", attrs, name });

describe("what a sign-in field takes", () => {
  it("reads the browser's own type, keyboard and autofill first, then the field's words and pattern", () => {
    expect(fieldTakes(input({ type: "tel" }))).toBe("phone");
    expect(fieldTakes(input({ type: "text", inputmode: "tel" }))).toBe("phone");
    expect(fieldTakes(input({ type: "text", autocomplete: "tel-national" }))).toBe("phone");
    expect(fieldTakes(input({ type: "email" }))).toBe("email");
    expect(fieldTakes(input({ type: "text", inputmode: "email" }))).toBe("email");
    expect(fieldTakes(input({ type: "text", autocomplete: "email" }))).toBe("email");
    expect(fieldTakes(input({ type: "text" }, "Mobile number"))).toBe("phone");
    expect(fieldTakes(input({ type: "text", placeholder: "Work email" }))).toBe("email");
    expect(fieldTakes(input({ type: "text", placeholder: "Email or mobile number" }))).toBe("either");
    expect(fieldTakes(input({ type: "email" }, "Email or phone"))).toBe("either");
    expect(fieldTakes(input({ type: "text", autocomplete: "username" }))).toBe("user");
    expect(fieldTakes(input({ type: "text" }, "Username"))).toBe("user");
    expect(fieldTakes(input({ type: "password" }))).toBe("password");
    expect(fieldTakes(input({ type: "text", autocomplete: "one-time-code" }))).toBe("code");
    expect(fieldTakes(input({ type: "text", maxlength: "1" }))).toBe("code");
    expect(fieldTakes({ tag: "button", attrs: {} })).toBe("other");
    expect(fieldTakes(input({ type: "checkbox" }))).toBe("other");
  });

  it("a pattern of seven or more digits is a phone field; a one-digit code box's pattern is not", () => {
    expect(fieldTakes(input({ type: "text", pattern: "[0-9]{10}" }))).toBe("phone");
    expect(fieldTakes(input({ type: "text", pattern: "\\d{7,15}" }))).toBe("phone");
    expect(fieldTakes(input({ type: "text", pattern: "[0-9]{1}" }))).not.toBe("phone");
    expect(fieldTakes(input({ type: "text", pattern: "[0-9]{6}" }, "Verification code"))).toBe("code");
    expect(fieldTakes(input({ type: "text", pattern: ".+@.+" }))).toBe("email");
  });
});

describe("an identifier goes only into a field of its kind", () => {
  it("knows a phone number from an email from a username", () => {
    expect(identifierKindOf("+91 98765 43210")).toBe("phone");
    expect(identifierKindOf("(415) 555-0134")).toBe("phone");
    expect(identifierKindOf("ada@example.com")).toBe("email");
    expect(identifierKindOf("ada_l")).toBeNull();
  });

  it("never a phone into an email-only field, nor an email into a phone field; a field for both or a username takes either", () => {
    expect(identifierFits("phone", "phone")).toBe(true);
    expect(identifierFits("phone", "email")).toBe(false);
    expect(identifierFits("email", "phone")).toBe(false);
    expect(identifierFits("phone", "either")).toBe(true);
    expect(identifierFits("email", "user")).toBe(true);
    expect(identifierMismatch("+91 98765 43210", "email")).toMatchObject({ kind: "phone", takes: "email", words: "an email address" });
    expect(identifierMismatch("ada@example.com", "phone")).toMatchObject({ kind: "email", takes: "phone" });
    expect(identifierMismatch("+91 98765 43210", "either")).toBeNull();
    expect(identifierMismatch("+91 98765 43210", "phone")).toBeNull();
    // A username is no identifier of a kind: nothing to refuse.
    expect(identifierMismatch("ada_l", "email")).toBeNull();
  });
});

describe("placeholders that stand for nothing", () => {
  it("lists the {{…}} names left after substitution, each once", () => {
    expect(unresolvedPlaceholders("{{shop.test.username}}")).toEqual(["shop.test.username"]);
    expect(unresolvedPlaceholders("hi {{ a.b }} and {{a.b}} and {{c}}")).toEqual(["a.b", "c"]);
    expect(unresolvedPlaceholders("+91 98765 43210")).toEqual([]);
  });
});

describe("controls that send a code", () => {
  it("are told from the form's other buttons", () => {
    for (const name of ["Send OTP", "Get OTP", "Resend code", "Resend OTP", "Send One Time Password", "Send code", "Send me a code", "Email me a link", "Text me a code", "Didn't get it?", "Send it again", "Request a new code"]) expect(sendsCode(name), name).toBe(true);
    for (const name of ["Continue", "Send", "Sign in", "Verify", "Send reset link", "Login with OTP", "Forgot password?"]) expect(sendsCode(name), name).toBe(false);
  });

  it("the page's own switch to a phone or an email way", () => {
    expect(wayControl("Use phone number", "phone")).toBe(true);
    expect(wayControl("Login with OTP", "phone")).toBe(true);
    expect(wayControl("Continue with email", "email")).toBe(true);
    expect(wayControl("Continue with Google", "email")).toBe(false);
    expect(wayControl("Continue with email", "phone")).toBe(false);
  });

  it("the site's own word that its code expired, and a passkey page's other ways", () => {
    expect(CODE_EXPIRED.test("This code has expired. Request a new one.")).toBe(true);
    expect(CODE_EXPIRED.test("OTP expired")).toBe(true);
    expect(CODE_EXPIRED.test("Enter the code we sent")).toBe(false);
    for (const name of ["Other ways to sign in", "Sign in another way", "Use your password instead", "Can't use your passkey?", "Try another way", "More sign-in options"]) expect(OTHER_WAYS.test(name), name).toBe(true);
    expect(OTHER_WAYS.test("Sign in with a passkey")).toBe(false);
  });
});

describe("the way to sign in", () => {
  it("an answer the person already gave wins, then their words, then a saved login, then the one way the page offers", () => {
    expect(chooseSignInMethod({ words: ["use my password"], answered: "phone_code", offered: ["password", "phone_code"] })).toEqual({ method: "phone_code", from: "answered" });
    expect(chooseSignInMethod({ words: ["order lunch, log in with my phone number and OTP"], offered: ["password", "phone_code"] })).toEqual({ method: "phone_code", from: "task" });
    expect(chooseSignInMethod({ words: ["order lunch"], saved: { password: true }, offered: ["password", "phone_code"] })).toEqual({ method: "password", from: "saved" });
    expect(chooseSignInMethod({ words: ["order lunch"], saved: { password: false, otp: "sms" }, offered: ["identifier_first"] })).toEqual({ method: "phone_code", from: "saved" });
    expect(chooseSignInMethod({ words: ["order lunch"], offered: ["phone_code"] })).toEqual({ method: "phone_code", from: "page" });
  });

  it("two or more ways and nothing to go on: one choice question listing them; nothing readable: none", () => {
    expect(chooseSignInMethod({ words: ["order lunch"], offered: ["password", "phone_code", "passkey"] })).toEqual({ ask: ["password", "phone_code", "passkey"] });
    expect(chooseSignInMethod({ words: ["order lunch"], offered: [] })).toBeNull();
  });

  it("a phone number or email the person wrote to sign in with is theirs to use; a date or a delivery number is not", () => {
    expect(wordsIdentifier("log in with 98765 43210 and the OTP, then add milk")).toEqual({ value: "98765 43210", kind: "phone" });
    expect(wordsIdentifier("sign in as ada@example.com and check my orders")).toEqual({ value: "ada@example.com", kind: "email" });
    expect(wordsIdentifier("book a table for 2026-11-29 at 8")).toBeNull();
    expect(wordsIdentifier("deliver to the door, call 98765 43210")).toBeNull();
    expect(wordsIdentifier("log in and book for 2026-11-29")).toBeNull();
  });

  it("signs in first only when the task says so", () => {
    expect(signInFirstAsked("Sign in first, then book my desk for tomorrow")).toBe(true);
    expect(signInFirstAsked("log in before searching, and find my last order")).toBe(true);
    expect(signInFirstAsked("Log in to the shop and then add bread to the cart")).toBe(true);
    expect(signInFirstAsked("Add bread to my cart on shop.test")).toBe(false);
    expect(signInFirstAsked("Book my desk every weekday morning")).toBe(false);
  });
});

describe("a site's sign-in state (SignInFlows)", () => {
  it("start → identifier → code sent: while it is on its way, no send or resend press and no second submit of the identifier", () => {
    const f = new SignInFlows();
    const t0 = 1_000_000;
    expect(f.stage("shop.test")).toBe("start");
    expect(f.pending("shop.test", t0)).toBe(false);
    expect(f.sendGuard("shop.test", t0)).toBeNull();
    f.identifierTyped("shop.test", "shop.test.entered_phone");
    expect(f.stage("shop.test")).toBe("identifier");
    expect(f.identifier("shop.test")).toBe("shop.test.entered_phone");
    f.codeSent("shop.test", t0);
    expect(f.stage("shop.test")).toBe("code_sent");
    expect(f.pending("shop.test", t0 + 5_000)).toBe(true);
    expect(f.sendGuard("shop.test", t0 + 5_000)).toMatch(/^Not pressed: shop\.test sent a sign-in code 5 s ago/);
    expect(f.identifierGuard("shop.test", t0 + 5_000)).toMatch(/^Not typed:/);
    // Seen again (the code step still showing): the same code, not a second send.
    f.codeSent("shop.test", t0 + 6_000);
    expect(f.sends("shop.test")).toBe(1);
    // Another site is not held by it.
    expect(f.pending("other.test", t0 + 5_000)).toBe(false);
  });

  it("the site's own expiry, or the person's request, lets one new code through; then it is on its way again", () => {
    const f = new SignInFlows();
    f.codeSent("shop.test", 0);
    f.expired("shop.test");
    expect(f.pending("shop.test", 1_000)).toBe(false);
    expect(f.sendGuard("shop.test", 1_000)).toBeNull();
    f.codeSent("shop.test", 2_000);
    expect(f.sends("shop.test")).toBe(2);
    expect(f.pending("shop.test", 3_000)).toBe(true);
    f.resendAsked("shop.test");
    expect(f.pending("shop.test", 3_000)).toBe(false);
  });

  it("a code accepted, a sign-in finished, or the code's time gone: nothing is on its way", () => {
    const f = new SignInFlows();
    f.codeSent("a.test", 0);
    f.accepted("a.test");
    expect(f.pending("a.test", 10)).toBe(false);
    f.codeSent("b.test", 0);
    f.signedIn("b.test");
    expect(f.stage("b.test")).toBe("signed_in");
    expect(f.pending("b.test", 10)).toBe(false);
    f.codeSent("c.test", 0);
    expect(f.pending("c.test", CODE_PENDING_MS - 1)).toBe(true);
    expect(f.pending("c.test", CODE_PENDING_MS + 1)).toBe(false);
  });

  it("what the person answered for a site is remembered: never asked again in the run", () => {
    const f = new SignInFlows();
    expect(f.wasAnswered("shop.test", "identifier")).toBe(false);
    f.answered("shop.test", "identifier");
    expect(f.wasAnswered("shop.test", "identifier")).toBe(true);
    expect(f.wasAnswered("other.test", "identifier")).toBe(false);
  });
});

describe("asksSignIn", () => {
  it("knows a question about what signing in asks, and leaves other codes alone", async () => {
    const { asksSignIn } = await import("./sign-in-flow.js");
    for (const q of ["What is the one-time code the site texted to your mobile number?", "What is your password?", "Which OTP did you get?", "What is the verification code?", "What are your login details for the site?", "What code was sent to your email?", "Your 2FA code?", "Which email do you sign in with?", "Which account should I log in with?"]) expect(asksSignIn(q), q).toBe(true);
    for (const q of ["What is your delivery PIN code?", "Do you have a promo code?", "Which zip code should I search?", "Which dates is the stay for?", "What coupon code should I apply?", "What email should the receipt go to?", "Should I sign up for the newsletter with your email?", "What phone number should the delivery partner call?"]) expect(asksSignIn(q), q).toBe(false);
  });
});
