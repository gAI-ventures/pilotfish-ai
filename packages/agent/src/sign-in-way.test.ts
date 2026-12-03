import { describe, expect, it } from "vitest";
import { signInIdentifierIn,
  looksLikePhone,
  namesProvider,
  parseSignInAsk,
  providerOfSite,
  signsInThemselves,
  withSignInContext,
  readSignIn,
  SIGN_IN_WAY_USED_UP,
  SIGN_IN_WAYS,
  signInAnswerProblem,
  signInAsk,
  signInHowQuestion,
  signInHowWords,
  signInPreference,
  signInWaysText,
  type SignInNode,
} from "./sign-in.js";

const input = (attrs: Record<string, string>, name = ""): SignInNode => ({ tag: "input", attrs, name, visible: true });
const button = (name: string, role = "button"): SignInNode => ({ tag: "button", attrs: {}, role, name, visible: true });
const text = (t: string): SignInNode => ({ tag: "#text", attrs: {}, text: t, visible: true });
const heading = (t: string): SignInNode => ({ tag: "h1", attrs: {}, role: "heading", name: t, visible: true });
const ways = (nodes: SignInNode[]) => readSignIn(nodes).ways;

describe("what a sign-in page offers (readSignIn)", () => {
  it("a password form: an email or phone beside a password is its username, not a code way", () => {
    expect(ways([heading("Sign in"), input({ type: "email" }, "Email"), input({ type: "password" }, "Password"), button("Sign in")])).toEqual(["password"]);
    expect(ways([input({ type: "text", autocomplete: "username" }, "Email or phone"), input({ type: "password" }), button("Log in")])).toEqual(["password"]);
    expect(ways([input({ type: "tel" }, "Mobile number"), input({ type: "password" }, "Password")])).toEqual(["password"]);
  });

  it("an email only, with a magic link or code it says it sends", () => {
    expect(ways([heading("Log in"), input({ type: "email" }, "Work email"), text("We'll email you a magic link for a password-free sign in."), button("Continue")])).toEqual(["email_code"]);
    expect(ways([input({ type: "email" }), button("Email me a sign-in link")])).toEqual(["email_code"]);
  });

  it("a phone and a code by text", () => {
    expect(ways([input({ type: "tel" })])).toEqual(["phone_code"]);
    expect(ways([input({ type: "text", name: "mobile" }), button("Continue")])).toEqual(["phone_code"]);
    expect(ways([input({ type: "text" }, "Enter Mobile Number"), button("Get OTP")])).toEqual(["phone_code"]);
    // A field for either, on a page that says it sends an OTP: both codes.
    expect(ways([input({ type: "text" }, "Email or mobile number"), text("We will send you an OTP"), button("Continue")])).toEqual(["phone_code", "email_code"]);
  });

  it("4 Dec: a code box drawn as a tel field (a phone's number pad) is the code step when its own label names the code; a phone or a country code stays what it is", () => {
    // The live shape: a provider's 2-step page.
    const provider = readSignIn([heading("Get a code to sign in"), text("To get your security code, go to sc.example/get in a new browser window"), input({ type: "tel", name: "Pin", pattern: "[0-9 ]*", autocomplete: "off" }, "Enter security code"), button("Try another way", "link"), button("Next")]);
    expect(provider.ways).toEqual([]);
    expect(provider.codeStep).toBe(true);
    // Shapes it was not written from: a texted code, a verification code, a one-time passcode, each in a tel field.
    expect(readSignIn([heading("Enter code"), text("We texted your phone +X XXXXXXXX12."), input({ type: "tel", name: "otc" }, "Code"), button("Verify")]).codeStep).toBe(true);
    expect(readSignIn([input({ type: "tel", inputmode: "numeric" }, "Verification code"), button("Submit")]).codeStep).toBe(true);
    expect(readSignIn([input({ type: "tel" }, "One-time passcode")]).codeStep).toBe(true);
    // A phone stays a phone (a "Send code" beside it or not); a country or area code is no sign-in code.
    expect(ways([input({ type: "tel" }, "Phone number"), button("Send code")])).toEqual(["phone_code"]);
    expect(ways([input({ type: "tel" }, "Mobile number"), text("We'll text you a verification code"), button("Continue")])).toEqual(["phone_code"]);
    expect(ways([input({ type: "tel" }, "Country code"), input({ type: "tel" }, "Phone")])).toEqual(["phone_code"]);
    expect(ways([input({ type: "tel", autocomplete: "tel" }, "Area code")])).toEqual(["phone_code"]);
    expect(ways([input({ type: "tel", autocomplete: "username" }, "Login code"), input({ type: "password" })])).toEqual(["password"]);
  });

  it("4 Dec: a way is used up only when the page says so, never by a \"Try another way\" link alone", () => {
    for (const s of [
      "OTP attempts exhausted. Please try other login methods.",
      "Too many attempts. Please try again later.",
      "Too many failed attempts. Try another way.",
      "You have reached the maximum number of attempts.",
      "Login attempts have been exceeded",
      "This sign-in method is unavailable right now. Please try another way.",
    ])
      expect(SIGN_IN_WAY_USED_UP.test(s), s).toBe(true);
    for (const s of [
      "Try another way",
      "Get a code to sign in · Enter security code · Try another way · Next",
      "Check your phone. Tap Yes on the notification. Try another way if it does not arrive.",
      "Sign in another way",
      "Use a different method",
      "Didn't get a code? Resend",
    ])
      expect(SIGN_IN_WAY_USED_UP.test(s), s).toBe(false);
  });

  it("split OTP boxes are the code step, not a sign-in form", () => {
    const r = readSignIn([heading("Enter the code"), ...Array.from({ length: 6 }, () => input({ type: "text", maxlength: "1", inputmode: "numeric" }))]);
    expect(r.ways).toEqual([]);
    expect(r.codeStep).toBe(true);
    expect(readSignIn([input({ type: "text", autocomplete: "one-time-code" }, "OTP")]).codeStep).toBe(true);
  });

  it("Google and Apple buttons only: providers, done in the browser, and no form", () => {
    const r = readSignIn([heading("Welcome back"), button("Continue with Google"), button("Sign in with Apple"), button("Facebook", "link")]);
    expect(r.ways).toEqual([]);
    expect(r.providers).toEqual(["Google", "Apple", "Facebook"]);
    expect(readSignIn([button("Continue with email")]).providers).toEqual([]);
    // A link's own note is no part of the name (live on a food-delivery site, 24 Nov): one Google, not two.
    expect(readSignIn([button("Sign in with Google"), button("Sign in with Google. Opens in new tab")]).providers).toEqual(["Google"]);
  });

  it("an email first and the rest on the next page: no code is guessed, and a forgotten-password line is no code", () => {
    expect(ways([heading("Sign in"), input({ type: "email" }, "Email address"), button("Next")])).toEqual(["identifier_first"]);
    expect(ways([input({ type: "text", autocomplete: "username" }, "Username"), text("Forgot your password? We'll email you a reset link."), button("Continue")])).toEqual(["identifier_first"]);
    expect(ways([button("Continue with email"), button("Continue with Google")])).toEqual(["identifier_first"]);
  });

  it("switches and tabs add their ways; the form on screen leads", () => {
    expect(ways([button("Login with OTP", "tab"), input({ type: "email" }), input({ type: "password" })])).toEqual(["password", "phone_code"]);
    expect(ways([input({ type: "email" }), button("Use phone number instead", "link")])).toEqual(["identifier_first", "phone_code"]);
    expect(ways([input({ type: "tel" }), button("Login with password", "link"), button("Sign in with a passkey")])).toEqual(["phone_code", "password", "passkey"]);
  });

  it("a dialog with a sign-in field is the sign-in: the page behind it is left out", () => {
    const dialog: SignInNode = { tag: "div", attrs: { "aria-modal": "true" }, role: "dialog", visible: true };
    const inIt = (n: SignInNode): SignInNode => ({ ...n, parent: dialog });
    expect(ways([input({ type: "email" }, "Subscribe to our newsletter"), dialog, inIt(input({ type: "tel" }, "Phone")), inIt(button("Send One Time Password"))])).toEqual(["phone_code"]);
  });

  it("an unclear page: nothing read, the page's own words kept", () => {
    const r = readSignIn([heading("Members area"), button("Sign in"), { ...input({ type: "password" }), visible: false }, input({ type: "hidden", name: "phone" }), input({ type: "checkbox" }, "Remember my phone")]);
    expect([r.ways, r.providers, r.codeStep]).toEqual([[], [], false]);
    expect(r.pageWords).toBe("Members area · Sign in");
    // A bare "Sign in" names no way: nothing to offer as a choice.
    expect(r.choices).toBeUndefined();
  });

  it("an unclear page's own sign-in buttons that name a way in are offered as choices; never a bare one, sign-up or recovery", () => {
    const r = readSignIn([
      heading("Partner portal"),
      button("Partner login"),
      button("Employee login", "link"),
      button("Sign in"),
      button("Log in now"),
      button("Forgot your password?", "link"),
      button("Create an account", "link"),
      button("Privacy policy", "link"),
      button("Shop the sale"),
      button("partner login"),
      button(`Member login ${"x".repeat(60)}`),
    ]);
    expect([r.ways, r.providers]).toEqual([[], []]);
    expect(r.choices).toEqual(["Partner login", "Employee login"]);
    // At most six.
    expect(readSignIn(Array.from({ length: 9 }, (_, i) => button(`Region ${i + 1} login`))).choices).toHaveLength(6);
  });

  it("no choices once a way, a provider or the code step is read: the form, or the code box, is the question", () => {
    expect(readSignIn([input({ type: "tel" }, "Mobile number"), button("Partner login")]).choices).toBeUndefined();
    expect(readSignIn([button("Continue with Google"), button("Partner login")]).choices).toBeUndefined();
    expect(readSignIn([input({ autocomplete: "one-time-code" }, "Code"), button("Member login")]).choices).toBeUndefined();
  });
});

describe("the sign-in question's field (signInAsk)", () => {
  const seen = { ways: ["password", "phone_code"] as const, providers: ["Google"] };
  it("opens on the person's way when the page offers it, else the page's first form; never adds one", () => {
    expect(signInAsk({ ...seen, ways: [...seen.ways] }, "phone")).toEqual({ ways: ["password", "phone_code"], providers: ["Google"], opensOn: "phone_code" });
    expect(signInAsk({ ...seen, ways: [...seen.ways] })).toMatchObject({ opensOn: "password" });
    // Asked for an emailed code: the page has none, so it is said, never offered.
    expect(signInAsk({ ...seen, ways: [...seen.ways] }, "email_code")).toEqual({ ways: ["password", "phone_code"], providers: ["Google"], opensOn: "password", asked: "email_code" });
    // An email or username first takes any of them.
    expect(signInAsk({ ways: ["identifier_first"], providers: [] }, "phone")).toEqual({ ways: ["identifier_first"], providers: [], opensOn: "identifier_first" });
    // Providers only: nothing to open a form on.
    expect(signInAsk({ ways: [], providers: ["Google"] }, "password")).toEqual({ ways: [], providers: ["Google"], asked: "password" });
  });

  it("keeps the page's choices only when nothing else was read, each once, at most six of up to 60 characters", () => {
    expect(signInAsk({ ways: [], providers: [], choices: ["Partner login", "Partner login", " Employee  login "] })).toEqual({ ways: [], providers: [], choices: ["Partner login", "Employee login"] });
    expect(signInAsk({ ways: ["password"], providers: [], choices: ["Partner login"] })).not.toHaveProperty("choices");
    expect(signInAsk({ ways: [], providers: [], choices: ["x".repeat(61)] })).not.toHaveProperty("choices");
    expect(parseSignInAsk({ ways: [], providers: [], choices: ["Partner login"] })).toEqual({ ways: [], providers: [], choices: ["Partner login"] });
    expect(parseSignInAsk({ ways: [], providers: [], choices: Array.from({ length: 7 }, (_, i) => `Login ${i}`) })).toBeNull();
    expect(parseSignInAsk({ ways: [], providers: [], choices: ["x".repeat(61)] })).toBeNull();
  });

  it("drops what is not a way, and repeats", () => {
    expect(signInAsk({ ways: ["password", "password", "phone" as never], providers: ["Google", "Google", " "] })).toEqual({ ways: ["password"], providers: ["Google"], opensOn: "password" });
  });

  it("is checked when read back: known ways once, opensOn among the form ways offered, asked not offered", () => {
    expect(parseSignInAsk({ ways: ["phone_code"], providers: [], opensOn: "phone_code" })).toEqual({ ways: ["phone_code"], providers: [], opensOn: "phone_code" });
    expect(parseSignInAsk({ ways: ["phone"], providers: [] })).toBeNull();
    expect(parseSignInAsk({ ways: ["password"], providers: [], opensOn: "phone_code" })).toBeNull();
    expect(parseSignInAsk({ ways: ["passkey"], providers: [], opensOn: "passkey" })).toBeNull();
    expect(parseSignInAsk({ ways: ["password"], providers: [], asked: "password" })).toBeNull();
    expect(parseSignInAsk({ ways: ["password", "password"], providers: [] })).toBeNull();
    expect(parseSignInAsk({ ways: [], providers: [], extra: 1 })).toBeNull();
    expect(SIGN_IN_WAYS).toEqual(["password", "phone_code", "email_code", "identifier_first", "passkey"]);
  });

  it("an answer must fit a way offered", () => {
    const phoneOnly = { ways: ["phone_code" as const], providers: [] };
    expect(signInAnswerProblem(phoneOnly, { type: "credentials" })).toMatch(/does not sign in with a password; it offers a phone number and a code sent by text/);
    expect(signInAnswerProblem(phoneOnly, { type: "code_login", channel: "sms" })).toBeNull();
    expect(signInAnswerProblem(phoneOnly, { type: "code_login", channel: "email" })).toMatch(/emailed code/);
    expect(signInAnswerProblem({ ways: ["identifier_first"], providers: [] }, { type: "code_login", channel: "email" })).toBeNull();
    expect(signInAnswerProblem({ ways: ["identifier_first"], providers: [] }, { type: "credentials" })).toBeNull();
    expect(signInAnswerProblem(phoneOnly, { type: "done" })).toBeNull();
  });

  it("says the ways in words, and asks how when none could be read", () => {
    expect(signInWaysText({ ways: ["password", "phone_code"], providers: ["Google"] })).toBe("a password (with an email, phone or username); a phone number and a code sent by text; or Google (your Google account's email and password, or in the browser)");
    expect(signInWaysText({ ways: [], providers: ["Truecaller"] })).toBe("Truecaller, in the browser");
    expect(signInWaysText({ ways: [], providers: [] })).toBe("");
    expect(signInHowQuestion("food.example", { ways: [], providers: [], pageWords: "Login · Continue" })).toMatch(/^How do you sign in to food.example\? .*it shows: "Login · Continue".*for example "email and password".*Never a password or code here\.$/);
    // The page's own sign-in buttons, when it named some, are what the question offers.
    expect(signInHowQuestion("b2b.example", { ways: [], providers: [], choices: ["Partner login", "Employee login"] })).toContain(`Say how, one of the page's own ways ("Partner login", "Employee login") or in your own words, or sign in yourself in the browser.`);
  });

  it("the person's words for how they sign in never carry a secret", () => {
    expect(signInHowWords("with my phone number and a code")).toBe("with my phone number and a code");
    expect(signInHowWords("email and password, my password is hunter2")).toBe("email and password, my password [hidden]");
    expect(signInHowWords("phone 9876543210 then OTP")).toBe("phone [hidden] then OTP");
    expect(signInHowWords("Google, account ab12cd34ef")).toBe("Google, account [hidden]");
  });
});

describe("saved provider accounts, the identifier already given, and signing in oneself (3 Dec)", () => {
  const page = signInAsk({ ways: ["identifier_first", "password"], providers: ["Google", "Apple"] });

  it("the question carries the saved accounts of providers the page offers, the identifier given, and the person's own way", () => {
    const q = withSignInContext(page, {
      accounts: [
        { provider: "Google", account: "a•••@example.com" },
        { provider: "Google", account: "a•••@example.com" },
        { provider: "Microsoft", account: "a•••@example.org" },
      ],
      identifier: "a•••@example.com",
      byPerson: true,
    });
    // Only a provider the page offers, each account once; the password asked alone, the form opening on it.
    expect(q.accounts).toEqual([{ provider: "Google", account: "a•••@example.com" }]);
    expect(q).toMatchObject({ identifier: "a•••@example.com", opensOn: "password", byPerson: true });
    // It survives being stored and read back on every surface.
    expect(parseSignInAsk(JSON.parse(JSON.stringify(q)))).toEqual(q);
    // A page with no password field asks for no password: the identifier is not said.
    expect(withSignInContext(signInAsk({ ways: ["phone_code"], providers: [] }), { identifier: "a•••@example.com" }).identifier).toBeUndefined();
    // Nothing known beside the page: the field is the page's alone.
    expect(withSignInContext(page, {})).toEqual(page);
    // An account for a provider the page does not offer is no field.
    expect(parseSignInAsk({ ...page, accounts: [{ provider: "Microsoft", account: "x" }] })).toBeNull();
  });

  it("words saying the person signs in themselves, the latest that speaks of signing in winning", () => {
    for (const t of ["I'll sign in myself", "Let me log in in the browser, then carry on", "I will do the login on my own", "Open the site. Don't type my password anywhere", "do not enter anything on the sign-in page"]) expect(signsInThemselves([t]), t).toBe(true);
    for (const t of ["sign in to my account and order the usual", "log in with my phone number and OTP", "Find a cafe that lets me sign in myself to its wifi?"]) expect(signsInThemselves([t]), t).toBe(t.startsWith("Find"));
    expect(signsInThemselves(["I'll sign in myself", "use my email and password"])).toBe(false);
    expect(signsInThemselves(["use my email and password", "actually I'll log in myself"])).toBe(true);
    expect(signsInThemselves(["", "book a table"])).toBe(false);
  });

  it("the person's words naming a provider pick its saved account", () => {
    expect(namesProvider("sign in with my Google account and book it", "Google")).toBe(true);
    expect(namesProvider("Continue with Google", "Google")).toBe(true);
    expect(namesProvider("use my saved google", "Google")).toBe(true);
    expect(namesProvider("search Google for the cheapest one", "Google")).toBe(false);
    expect(namesProvider("with my Apple ID", "Google")).toBe(false);
    expect(providerOfSite("google.com")).toBe("Google");
    expect(providerOfSite("live.com")).toBe("Microsoft");
    expect(providerOfSite("example.com")).toBeNull();
  });

  it("each new answer takes only what the question offered", () => {
    const q = withSignInContext(page, { accounts: [{ provider: "Google", account: "a•••@example.com" }] });
    expect(signInAnswerProblem(q, { type: "saved_account", provider: "Google" })).toBeNull();
    expect(signInAnswerProblem(q, { type: "saved_account", provider: "Apple" })).toMatch(/no saved Apple account/);
    expect(signInAnswerProblem(page, { type: "saved_account", provider: "Google" })).toMatch(/no saved Google account/);
    // An email or phone alone: only for a page that asks for it first.
    expect(signInAnswerProblem(page, { type: "identifier" })).toBeNull();
    expect(signInAnswerProblem(signInAsk({ ways: ["password"], providers: [] }), { type: "identifier" })).toMatch(/does not take an email or username first/);
    // The password alone: only once an identifier was given in this sign-in.
    expect(signInAnswerProblem(page, { type: "credentials", username: false })).toMatch(/Give the email, phone or username/);
    expect(signInAnswerProblem(withSignInContext(page, { identifier: "a•••@example.com" }), { type: "credentials", username: false })).toBeNull();
    expect(signInAnswerProblem(page, { type: "credentials", username: true })).toBeNull();
  });
});

describe("the way the person asks to sign in", () => {
  it("phone and a texted code", () => {
    for (const t of ["so can you help me login with phone number and otp", "use my mobile", "text me the code", "log in with OTP", "sign in with my cell number"]) expect(signInPreference([t]), t).toBe("phone");
  });

  it("an email and a code, or a password", () => {
    expect(signInPreference(["send the code to my email"])).toBe("email_code");
    expect(signInPreference(["use the magic link in my inbox"])).toBe("email_code");
    expect(signInPreference(["log in with my email and password"])).toBe("password");
    expect(signInPreference(["my password is in the vault, use that"])).toBe("password");
  });

  it("the latest that names a way wins; text that names none changes nothing", () => {
    expect(signInPreference(["log in to grocerysite with my phone", "actually use email and password"])).toBe("password");
    expect(signInPreference(["use email and password", "no wait, OTP to my phone"])).toBe("phone");
    expect(signInPreference(["order milk on instamart", "hurry up please"])).toBeNull();
    expect(signInPreference(["log in without a password, by OTP"])).toBe("phone");
    expect(signInPreference(["I don't have a password"])).toBeNull();
  });
});

describe("a phone number", () => {
  it("is 7 to 15 digits with the usual separators", () => {
    for (const t of ["7875710083", "+91 98765 43210", "(415) 555-0134", "+1.415.555.0134"]) expect(looksLikePhone(t), t).toBe(true);
    for (const t of ["ada@example.com", "12345", "1234567890123456", "call 4155550134"]) expect(looksLikePhone(t), t).toBe(false);
  });
});

describe("a question for the phone number to sign in with", () => {
  it("is the sign-in hand-off's: asked with sign-in words, or on a sign-in page", async () => {
    const { asksSignInNumber } = await import("./sign-in.js");
    expect(asksSignInNumber("What phone number should GrocerySite use to send the sign-in OTP?")).toBe(true);
    expect(asksSignInNumber("Which mobile number should I use to log in?")).toBe(true);
    expect(asksSignInNumber("Please provide the phone number for your GrocerySite account so I can request the OTP.")).toBe(true);
    expect(asksSignInNumber("What is your phone number?", true)).toBe(true);
  });

  it("not a question for the code, nor a phone number with no sign-in in view", async () => {
    const { asksSignInNumber } = await import("./sign-in.js");
    expect(asksSignInNumber("Please enter the OTP sent to your mobile number")).toBe(false);
    expect(asksSignInNumber("What is the verification code texted to your phone number?")).toBe(false);
    expect(asksSignInNumber("What phone number should the courier call for delivery?")).toBe(false);
    expect(asksSignInNumber("Veg or non-veg?", true)).toBe(false);
  });
});

describe("the step a person is asked to approve", () => {
  it("names the control by its own label, the site and the kind of step, never markup or refs", async () => {
    const { approvalText } = await import("./agent.js");
    expect(approvalText("click", { ref: "e12" }, '[e12]<button aria-label="Remove 1 item from cart" data-testid="add_buttons_minus">−</button>', "www.grocery.example", "delete")).toBe("Press “Remove 1 item from cart” on grocery.example? It deletes or removes something.");
    expect(approvalText("click", { ref: "e3" }, "[e3]<button>Place order · ₹285</button>", "www.grocery.example", "pay")).toBe("Press “Place order · ₹285” on grocery.example? It pays or places an order.");
    expect(approvalText("type", { ref: "e5", submit: true }, '[e5]<input placeholder="Write a reply">', "x.com", "send")).toBe("Submit “Write a reply” on x.com? It sends or publishes something.");
    expect(approvalText("click", { ref: "e9" }, undefined, "", undefined)).toBe("Press this control? It may not be undoable.");
  });
});

describe("a page saying the site does not serve this country", () => {
  it("is read as a geo block, a delivery-area or shipping note is not", async () => {
    const { GEO_BLOCK_TEXT } = await import("@pilotfish/perception");
    for (const t of ["Sorry, this service is not available in your country.", "The content is not available in your region", "We do not currently ship to your country", "Zillow is not available outside the US", "This site is only available in the United States", "not available in this country or region"]) expect(GEO_BLOCK_TEXT.test(t), t).toBe(true);
    for (const t of ["Free shipping only available in stores", "Our app is available in your region", "Delivery is not available outside Bengaluru", "Not available in this size"]) expect(GEO_BLOCK_TEXT.test(t), t).toBe(false);
  });
});

describe("a phone number fitted to its field", () => {
  it("leaves out the country code the page shows, and keeps to the field's length and digits", async () => {
    const { fitPhone } = await import("./sign-in.js");
    expect(fitPhone("+91 98765 43210", { dialCode: "+91", maxLength: 10 })).toBe("9876543210");
    expect(fitPhone("+91 98765 43210", { maxLength: 10 })).toBe("9876543210");
    expect(fitPhone("07875710083", { maxLength: 10 })).toBe("7875710083");
    expect(fitPhone("(415) 555-0134", { numeric: true })).toBe("4155550134");
    expect(fitPhone("+1 415 555 0134", { dialCode: "+1" })).toBe("4155550134");
    // A field that takes it as given gets it as given.
    expect(fitPhone("+91 98765 43210", {})).toBe("+91 98765 43210");
    expect(fitPhone("7875710083", { maxLength: 15 })).toBe("7875710083");
    // A shown code that is not the number's own is not cut from it.
    expect(fitPhone("+44 7700 900123", { dialCode: "+91" })).toBe("447700900123");
    // Given with "+" and its country code, for a digits-only or national field that shows no code: the national number
    // (24 Nov: a tel-national, inputmode=numeric field with no code beside it got "91" and the 10 digits).
    expect(fitPhone("+919876543210", { numeric: true })).toBe("9876543210");
    expect(fitPhone("+91 98765 43210", { national: true })).toBe("9876543210");
    expect(fitPhone("+1 (415) 555-0134", { numeric: true })).toBe("4155550134");
    expect(fitPhone("+44 7700 900123", { national: true })).toBe("7700900123");
    expect(fitPhone("+971 50 123 4567", { numeric: true })).toBe("501234567");
    // Without its "+" the digits may be the national number itself: kept.
    expect(fitPhone("9198765432", { numeric: true })).toBe("9198765432");
  });

  it("finds the country code shown by the field", async () => {
    const { dialCodeIn } = await import("./sign-in.js");
    expect(dialCodeIn(["Mobile number", "+91"])).toBe("+91");
    expect(dialCodeIn(["IN +91 ▾"])).toBe("+91");
    expect(dialCodeIn(["(+1)"])).toBe("+1");
    expect(dialCodeIn(["Save +20% today", "Enter your number"])).toBeUndefined();
  });
});


describe("a sign-in page's address", () => {
  it("is a path segment of its own, not a word in a slug", async () => {
    const { isAuthPath } = await import("./sign-in.js");
    for (const path of ["/auth", "/login", "/sign-in", "/account/login", "/signin/v2"]) expect(isAuthPath(path), path).toBe(true);
    for (const path of ["/how-to-fix-login-problems", "/authors", "/instamart"]) expect(isAuthPath(path), path).toBe(false);
  });
});

describe("a sign-in's identifier given in words (1 Dec)", () => {
  it("a phone number or an email is the identifier of a sign-in by code; a password spoken of, a code, or two numbers is none", () => {
    expect(signInIdentifierIn("use my number 415 555 0134 and an OTP")).toEqual({ identifier: "415 555 0134", channel: "sms" });
    expect(signInIdentifierIn("+91 98765-43210")).toEqual({ identifier: "+91 98765-43210", channel: "sms" });
    expect(signInIdentifierIn("send the code to ada@example.com")).toEqual({ identifier: "ada@example.com", channel: "email" });
    expect(signInIdentifierIn("phone 4155550134 and OTP, password is pw-123456")).toBeNull();
    expect(signInIdentifierIn("the OTP is 482913")).toBeNull();
    expect(signInIdentifierIn("either 4155550134 or 4155550199")).toBeNull();
    expect(signInIdentifierIn("I sign in with Google")).toBeNull();
    // A provider's sign-in, a PIN, or a code read out is no phone or email to sign in with (review of 1 Dec).
    expect(signInIdentifierIn("I use Continue with Google, ada@example.com")).toBeNull();
    expect(signInIdentifierIn("Apple ID ada@example.com")).toBeNull();
    expect(signInIdentifierIn("the code they sent is 48291357")).toBeNull();
    expect(signInIdentifierIn("number 9876543210 and my PIN")).toBeNull();
    expect(signInIdentifierIn("my MPIN")).toBeNull();
    // Seven digits with no word saying it is a phone is no phone either.
    expect(signInIdentifierIn("try 5550134")).toBeNull();
    expect(signInIdentifierIn("my mobile 5550134")).toEqual({ identifier: "5550134", channel: "sms" });
    // Both given: only words that name one channel and not the other decide; else neither (the person is asked how).
    expect(signInIdentifierIn("text the code to my phone 4155550134, not ada@example.com")).toEqual({ identifier: "4155550134", channel: "sms" });
    expect(signInIdentifierIn("text the code to 4155550134, my email is ada@example.com")).toBeNull();
    expect(signInIdentifierIn("4155550134 ada@example.com")).toBeNull();
  });
});
