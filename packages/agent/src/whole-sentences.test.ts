// The model's words on a question card are kept to whole sentences, never cut mid-word
// (3 Dec: "…then tell me when d..." under a sign-in card's title).
import { describe, expect, it } from "vitest";
import { wholeSentences } from "./agent.js";

describe("wholeSentences", () => {
  it("keeps short text as it is, spaces folded", () => {
    expect(wholeSentences("  The code   was refused. ", 200)).toBe("The code was refused.");
  });

  it("keeps the sentences that fit and leaves the rest out", () => {
    const t = "Google asked for a security code and the code step is used up. Please sign in to Google in the live view (choose another way the page offers: email, a password, or Google prompt), then tell me when done.";
    expect(wholeSentences(t, 120)).toBe("Google asked for a security code and the code step is used up.");
  });

  it("takes a sentence ending in a quote or bracket as whole", () => {
    expect(wholeSentences('The page said "Try again later." Then it signed me out of the site and asked for the number again.', 40)).toBe('The page said "Try again later."');
  });

  it("cuts one long sentence at a word, with an ellipsis", () => {
    const out = wholeSentences("The sign-in page shows a phone field and three buttons for other ways in but none of them answered when pressed", 60);
    expect(out.length).toBeLessThanOrEqual(60);
    expect(out.endsWith("…")).toBe(true);
    expect(out).not.toMatch(/\s…$/);
    expect("The sign-in page shows a phone field and three buttons for other ways in".startsWith(out.slice(0, -1))).toBe(true);
  });
});
