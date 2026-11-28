import { describe, expect, it } from "vitest";
import { narration, TOOL_MARKUP } from "./agent.js";

// Tool calls a model wrote out as text instead of calling the tool (29 Nov, a cart run's feed): never its words.
describe("narration", () => {
  const calls = `<invoke name="navigate"> <parameter name="url">https://shop.example/cart</parameter> </invoke> <invoke name="done"> <parameter name="success">false</parameter> <parameter name="result">Placeholder, ignore.</parameter> </invoke>`;
  it("keeps the words before tool-call markup, any namespace or tag", () => {
    expect(narration(`I'll note it and add one pack.\n\n${calls}`)).toBe("I'll note it and add one pack.");
    expect(narration(`Opening the cart. <x:invoke name="wait"></x:invoke>`)).toBe("Opening the cart.");
    expect(narration(`Next step: <function_calls><invoke name="read_page"/></function_calls>`)).toBe("Next step:");
  });
  it("nothing when the text is markup alone", () => expect(narration(calls)).toBe(""));
  it("leaves words with other angle brackets as they are", () => {
    for (const s of ["The price is <₹100.", "Its HTML has a <b> tag and a <parameterized> note.", "Use <tool> as the placeholder name."]) {
      expect(TOOL_MARKUP.test(s), s).toBe(false);
      expect(narration(s)).toBe(s);
    }
  });
});
