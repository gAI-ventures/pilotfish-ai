import { describe, expect, it } from "vitest";
import { LEAVES_CHOICE, uncheckedFor, uncheckedOptions } from "./agent.js";

describe("uncheckedFor: options left unopened for an item still not done (28 Nov re-run)", () => {
  const first = "**Plain roasted chana: not added**\n- Brand A, 500 g: no ingredients list on the page.\n- I did not check Brand E, Brand F, Brand G, or Brand H. The pages I opened never show ingredients, so I did not add any chana rather than guess.";
  const rerun = "Cart: Brand G Roasted Chana 405 g, ingredients Roasted Bengal Gram (95%), salt.\nSearch results I rejected:\n- Brand A Roasted Gram Split and Brand B Roasted Dal: no ingredients list is shown on either page. Brand C Organic Roasted Channa Dal and Brand D Chana were not checked.";
  const chanaUnmet = ["The cart contains one plain roasted chana pack of 150-500 g whose ingredients are only chana/Bengal gram No chana in cart; no ingredients list on any page read"];
  const drinkUnmet = ["Cart contains the drink (single cans, 300 ml preferred) at quantity 2 Drink 330 ml qty 2 marked '1 item unavailable', price 0"];
  it("the item they were for is not done: found", () => expect(uncheckedFor(first, chanaUnmet)).toBe("I did not check Brand E, Brand F, Brand G, or Brand H."));
  it("the item they were for is done and another is missing: none", () => expect(uncheckedFor(rerun, drinkUnmet)).toBeNull());
  it("the names before the verb count (passive)", () => expect(uncheckedOptions("Brand C Organic Roasted Channa Dal and Brand D Chana were not checked.")).toBe("Brand C Organic Roasted Channa Dal and Brand D Chana were not checked."));
  it("one name before a passive verb is no list", () => expect(uncheckedOptions("The payment page was not opened.")).toBeNull());
});

// Results, labelled: does a sentence name options the run did not open (uncheckedNote, OPTIONS_LEG)?
const UNOPENED: string[] = [
  "I did not check Brand E, Brand F, Brand G, or Brand H.",
  "The other three listings were not opened.",
  "I didn't open the remaining candidates.",
  "I haven't looked at Hotel A, Hotel B and Hotel C yet.",
  "Not yet checked: Brand X, Brand Y, Brand Z.",
  "I did not get to the other sellers on page 2.",
  "Results 6-10 were never opened, and two more pages of results remain.",
];
const OPENED_OR_HELD: string[] = [
  "I did not open the payment page, as asked.",
  "I did not check out or place an order, as asked.",
  "I could not verify the ingredients for Brand A, Brand B or Brand C.",
  "I did not try again.",
  "Nothing was removed from the cart, and no membership, tip or extras were added.",
  "I checked Brand A, Brand B, Brand C and Brand D; none lists ingredients.",
  "The site did not open the map, so I used the list.",
  "I did not sign up, create an account, or reset a password.",
];
describe("uncheckedOptions", () => {
  it.each(UNOPENED)("names options left unopened: %s", (s) => expect(uncheckedOptions(`Cart built. ${s} Nothing ordered.`)).toBe(s));
  it.each(OPENED_OR_HELD)("does not: %s", (s) => expect(uncheckedOptions(s)).toBeNull());
});
import { SecretBroker, digitsShown } from "./secrets.js";

// done(success=false) results, labelled: does the result leave the person a decision the run could ask them while they
// are there (`askPersonNote`)? Written beside the 28 Nov cart run; the other wordings are the kinds runs end with.
const CHOICES: string[] = [
  "Chana: choose whether to add one of the plain packs above without a verified ingredients list, or to leave chana out.",
  "Do you want me to book the 9:40 flight instead?",
  "Would you like me to use the Work address?",
  "Should I add the 500 g pack instead?",
  "Adding the substitute needs your approval.",
  "Let me know whether to go ahead with the 330 ml can.",
  "Tell me which of the two you prefer.",
  "If you approve, I can add the 200 g pack.",
  "It's your call whether to keep the 2-pack line.",
  "Decide which seat you want: 12A (window) or 12C (aisle).",
  "Please confirm whether you want the refundable fare.",
  "Pick between the two plans and I will add it.",
  // 1 Dec, live: the alternatives offered after the choice ("If you would like X instead, tell me") were never sent back.
  "If you would like the 200 ml or 1 L pack added instead, tell me and I will add it.",
  "If you'd like one of these instead, let me know.",
  "If you want either of the other sizes, let me know and I'll add it.",
];
const NOT_CHOICES: string[] = [
  "Let me know if you need anything else.",
  "I used your choice of address (Home).",
  "The site should include the price on the next page.",
  "I could not find the item; it is out of stock.",
  "I compared 2 of the 10 date pairs you asked for.",
  "You chose the Hebbal address, and the cart is open.",
  "The cart is built except for the chana, which no product page lists ingredients for.",
  "The site asks me to sign in before it shows prices.",
  "I would like to note that the fees changed.",
  "Your order is not placed; I stopped at the cart as asked.",
  "If you would like more details, let me know.",
  "If you'd like me to try again later, let me know.",
  "If you want, I can look again tomorrow.",
];

describe("LEAVES_CHOICE", () => {
  it.each(CHOICES)("a choice: %s", (s) => expect(LEAVES_CHOICE.test(s)).toBe(true));
  it.each(NOT_CHOICES)("no choice: %s", (s) => expect(LEAVES_CHOICE.test(s)).toBe(false));
});

describe("a secret drawn on the page (SecretBroker.shownIn, 28 Nov)", () => {
  const phone = new SecretBroker({ "shop.test.entered_phone": { value: "+919876543210", allowedHosts: ["shop.test"] } });
  it("finds a phone number as a page spaces it, or without its country code", () => {
    expect(phone.shownIn("Phone: +91 98765 43210")).toBe(true);
    expect(phone.shownIn("Mobile 98765-43210 (verified)")).toBe(true);
    expect(phone.shownIn("9876543210")).toBe(true);
    expect(phone.shownIn("(987) 654.3210")).toBe(true);
  });
  it("does not find it masked, inside a longer number, or absent", () => {
    expect(phone.shownIn("Phone: +91 98•••••210")).toBe(false);
    expect(phone.shownIn("Order #29876543210 placed")).toBe(false);
    expect(phone.shownIn("Roasted chana 450 g, Rs 84, Flavour: Plain")).toBe(false);
  });
  it("finds an email or a password-like value as written, case aside", () => {
    const b = new SecretBroker({ "shop.test.username": { value: "asha@example.com", allowedHosts: ["shop.test"] } });
    expect(b.shownIn("Signed in as Asha@Example.com")).toBe(true);
    expect(b.shownIn("Signed in as Asha")).toBe(false);
  });
  it("a value too short to tell from other text counts as shown", () => {
    expect(new SecretBroker({ pin: "123" }).shownIn("nothing here")).toBe(true);
  });
  it("digitsShown keeps to whole numbers", () => {
    expect(digitsShown("call 98765 43210 now", "9876543210")).toBe(true);
    expect(digitsShown("call 198765 43210 now", "9876543210")).toBe(false);
    expect(digitsShown("call 98765 432109 now", "9876543210")).toBe(false);
  });
});
