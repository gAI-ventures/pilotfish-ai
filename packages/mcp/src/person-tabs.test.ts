import { describe, expect, it } from "vitest";
import { mayWorkIn } from "./session.js";

describe("which of the person's own tabs pilotfish may list and work in (PILOTFISH_CONNECT)", () => {
  const open = { allowedHosts: [], allowPrivateNetwork: false };

  it("takes every public http(s) site by name (1 Dec: an address check that read every name as private left them all out)", () => {
    for (const url of ["https://www.social.example/feed/", "https://www.food.example/search?query=lunch", "http://example.com/", "https://www.rail.example.in/train-search", "https://8.8.8.8/"]) expect(mayWorkIn(url, open), url).toBe(true);
  });

  it("leaves out the browser's own pages, extensions, files and blank tabs", () => {
    for (const url of ["chrome://newtab/", "brave://inspect/#remote-debugging", "edge://settings", "chrome-extension://abc/popup.html", "file:///C:/Users/a/notes.txt", "about:blank", "devtools://devtools/bundled/inspector.html", "not a url"]) expect(mayWorkIn(url, open), url).toBe(false);
  });

  it("leaves out localhost and private addresses unless private networks are allowed, as navigation does", () => {
    for (const url of ["http://localhost:3000/", "http://127.0.0.1:8080/", "http://192.168.1.10/", "http://router.local/", "http://[::1]:9000/"]) {
      expect(mayWorkIn(url, open), url).toBe(false);
      expect(mayWorkIn(url, { allowedHosts: [], allowPrivateNetwork: true }), url).toBe(true);
    }
  });

  it("keeps to the allowed hosts when they are set", () => {
    const only = { allowedHosts: ["social.example", "*.food.example"], allowPrivateNetwork: false };
    expect(mayWorkIn("https://social.example/in/x", only)).toBe(true);
    expect(mayWorkIn("https://www.social.example/feed/", only)).toBe(false);
    expect(mayWorkIn("https://www.food.example/", only)).toBe(true);
    expect(mayWorkIn("https://food.example/", only)).toBe(true);
    expect(mayWorkIn("https://notfood.example/", only)).toBe(false);
  });
});
