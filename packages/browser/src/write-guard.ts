// Holding a tab to reading only: its write requests fail, and a world where page-changing calls throw.
// The skill check replays a saved path with writes blocked (blockPageWrites); `query` runs the model's own expression in
// the read-only world, which covers what that expression itself could make the page write, and nothing of the page's
// own traffic (29 Nov: failing every POST in the tab while a query ran failed a bot manager's sensor posts too).

import type { FrameSession, Page } from "./page.js";
import { RequestInterceptor } from "./intercept.js";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Fail every write request of the tab, across its main frame AND its cross-origin iframes (each an
 * OOPIF with its own CDP session). Frames that attach meanwhile are armed as they appear: a session
 * initializer scoped to this tab arms each new frame, not just the ones present now. Returns a
 * disposer that removes the initializer and the handlers.
 */
export async function blockPageWrites(tab: Page): Promise<() => void> {
  const block = {
    types: ["Document", "XHR", "Fetch", "Ping", "Other"] as const,
    onRequest: (e: { request: { method: string } }) => (WRITE_METHODS.has(e.request.method) ? { action: "fail" as const, reason: "BlockedByClient" as const } : undefined),
  };
  const regs: Array<{ remove(): void }> = [];
  // The service worker is bypassed while writes are blocked (a worker's own fetch is not the page's), and given back
  // after: left bypassed, a site's worker stopped answering for the rest of the frame's life (29 Nov).
  const bypassed: FrameSession[] = [];
  const arm = (frame: FrameSession) => {
    bypassed.push(frame);
    void frame.session.send("Network.setBypassServiceWorker", { bypass: true }).catch(() => undefined);
    return RequestInterceptor.for(frame.session).add(block);
  };
  // Future frames of THIS tab. addSessionInitializer runs browser-wide, so scope it to this tab and skip the
  // main frame (armed explicitly below so it can be awaited).
  const off = tab.browser.addSessionInitializer(async (frame) => {
    if (frame.page === tab && !frame.isMain) regs.push(arm(frame));
  });
  for (const frame of tab.main.walk()) regs.push(arm(frame));
  await Promise.all(regs.map((r) => (r as { enabled?: Promise<void> }).enabled));
  return () => {
    off();
    for (const r of regs.splice(0)) r.remove();
    for (const f of bypassed.splice(0)) void f.session.send("Network.setBypassServiceWorker", { bypass: false }).catch(() => undefined);
  };
}

/**
 * Run once in a world of its own (FrameSession.readOnlyWorld): every call that acts on the page, sends
 * data, changes what it shows or keeps, or wakes the page's own scripts (an event they hear: a focus, a dialog, a
 * media element, a form's validity bubble) throws there, so whatever the page writes while it runs is the page's own.
 * Reads (querySelector, innerText, getters, scrolling) work. The page's own scripts never see this world, so nothing
 * here changes how the page behaves for them. `location` cannot be locked (its members are unforgeable): a
 * navigation is caught by the caller instead.
 */
export const READ_ONLY_GUARD = `(() => {
  const refuse = (what) => function () { throw new Error("read-only: " + what + " is not allowed here; act with the click, type, select_option or press tools"); };
  const lock = (obj, key) => { try { if (obj && key in obj) Object.defineProperty(obj, key, { value: refuse(key + "()"), writable: false, configurable: false }); } catch {} };
  const calls = [
    [HTMLElement.prototype, ["click"]],
    [EventTarget.prototype, ["dispatchEvent"]],
    [HTMLFormElement.prototype, ["submit", "requestSubmit", "reset"]],
    [Node.prototype, ["appendChild", "insertBefore", "replaceChild", "removeChild"]],
    [Element.prototype, ["append", "prepend", "after", "before", "replaceWith", "remove", "insertAdjacentElement", "insertAdjacentHTML", "insertAdjacentText", "setAttribute", "setAttributeNS", "removeAttribute", "toggleAttribute", "attachShadow", "setHTMLUnsafe"]],
    [Document.prototype, ["write", "writeln", "open", "execCommand"]],
    [XMLHttpRequest.prototype, ["open", "send"]],
    [Navigator.prototype, ["sendBeacon", "vibrate", "share", "setAppBadge", "clearAppBadge"]],
    [window, ["fetch", "open", "WebSocket", "EventSource", "postMessage", "Worker", "SharedWorker", "BroadcastChannel", "RTCPeerConnection"]],
    // What wakes the page's own scripts with an event they hear, or opens something over the page.
    [HTMLElement.prototype, ["focus", "blur", "showPopover", "hidePopover", "togglePopover", "requestFullscreen", "requestPointerLock"]],
    [self.SVGElement && SVGElement.prototype, ["focus", "blur"]],
    [self.HTMLDialogElement && HTMLDialogElement.prototype, ["show", "showModal", "close", "requestClose"]],
    [self.HTMLMediaElement && HTMLMediaElement.prototype, ["play", "pause", "load", "fastSeek"]],
    [HTMLFormElement.prototype, ["reportValidity"]],
    [HTMLInputElement.prototype, ["reportValidity", "setCustomValidity", "showPicker", "select", "setRangeText", "setSelectionRange", "stepUp", "stepDown"]],
    [HTMLTextAreaElement.prototype, ["reportValidity", "setCustomValidity", "select", "setRangeText", "setSelectionRange"]],
    [HTMLSelectElement.prototype, ["reportValidity", "setCustomValidity", "showPicker"]],
    [self.MessagePort && MessagePort.prototype, ["postMessage"]],
    // What the page and the site keep: history entries, storage, cookies, caches, databases, the clipboard.
    [History.prototype, ["pushState", "replaceState", "back", "forward", "go"]],
    [self.Storage && Storage.prototype, ["setItem", "removeItem", "clear"]],
    [self.CookieStore && CookieStore.prototype, ["set", "delete"]],
    [self.CacheStorage && CacheStorage.prototype, ["open", "delete"]],
    [self.IDBFactory && IDBFactory.prototype, ["open", "deleteDatabase"]],
    [self.Clipboard && Clipboard.prototype, ["write", "writeText"]],
    [self.ServiceWorkerContainer && ServiceWorkerContainer.prototype, ["register"]],
  ];
  for (const [obj, keys] of calls) for (const k of keys) lock(obj, k);
  const setters = [
    [HTMLInputElement.prototype, ["value", "checked", "files", "valueAsDate", "valueAsNumber"]],
    [HTMLTextAreaElement.prototype, ["value"]],
    [HTMLSelectElement.prototype, ["value", "selectedIndex"]],
    [HTMLOptionElement.prototype, ["selected"]],
    [HTMLFormElement.prototype, ["action"]],
    [Element.prototype, ["innerHTML", "outerHTML"]],
    [HTMLElement.prototype, ["innerText", "outerText"]],
    [Node.prototype, ["textContent", "nodeValue"]],
    [Document.prototype, ["cookie", "title", "designMode"]],
    [self.HTMLDetailsElement && HTMLDetailsElement.prototype, ["open"]],
    [self.HTMLDialogElement && HTMLDialogElement.prototype, ["open"]],
  ];
  for (const [proto, keys] of setters) for (const k of keys) {
    const d = proto && Object.getOwnPropertyDescriptor(proto, k);
    if (d && d.set) try { Object.defineProperty(proto, k, { get: d.get, set: refuse("setting " + k), enumerable: d.enumerable, configurable: false }); } catch {}
  }
  return true;
})()`;
