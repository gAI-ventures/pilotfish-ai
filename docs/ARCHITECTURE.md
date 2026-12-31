# How pilotfish works

pilotfish gives an AI agent a real Chrome through a small set of tools. The agent's model decides; pilotfish reads the
page, acts on it, and reports what changed.

```
your agent  ->  packages/mcp  ->  packages/agent  ->  packages/perception  ->  packages/browser  ->  packages/cdp  ->  Chrome
                 tools             rules, secrets      what is on the page      pages and input       protocol
                                                       packages/interrupts: cookie banners and ads
```

## One action, step by step

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="../assets/readme/loop-dark-phone.svg">
  <source media="(max-width: 600px)" srcset="../assets/readme/loop-light-phone.svg">
  <source media="(prefers-color-scheme: dark)" srcset="../assets/readme/loop-dark.svg">
  <img alt="Look: the screen in view as a short outline. Act: by ref, refused if covered. Check: only what changed comes back." src="../assets/readme/loop-light.svg" width="100%">
</picture>

1. The agent calls a tool, for example `browser_click` with `ref: "e12"`.
2. **Policy** decides whether it may run. A step that looks irreversible needs the person's yes.
3. The **ref** is resolved to a live element. If the page replaced it, pilotfish finds the same element again or refuses. It never guesses.
4. The click goes to the point where the element really is, after checking that nothing covers it.
5. pilotfish waits only for what the action started, then compares the page with how it was.
6. The reply is **evidence**: what changed, not the whole page again. That is where most of the token savings come from.

## The packages

| Package | Start reading at |
| --- | --- |
| `cdp`: a typed Chrome DevTools Protocol client | `src/connection.ts` |
| `browser`: launching Chrome, pages, frames, input, settling | `src/browser.ts`, `src/page.ts` |
| `perception`: snapshots, element handles, evidence | `src/snapshot.ts`, `src/serialize.ts`, `src/evidence.ts` |
| `interrupts`: cookie banners and ads | `src/consent.ts`, `src/adblock.ts` |
| `agent`: the executor behind every tool | `src/tools.ts`, `src/policy.ts`, `src/secrets.ts`; `src/agent.ts` is very long |
| `mcp`: the MCP server | `src/server.ts`, `src/session.ts` |
| `sdk`, `sdks/python`: clients in TypeScript and Python | `src/index.ts`, `src/pilotfish/` |

A package may import only from those to its right in the diagram. Every package's `src/index.ts` is its public face.

## Rules the code keeps

- **`Runtime.enable` and `Console.enable` are never sent.** The CDP client refuses them. Use `Runtime.evaluate` or an isolated world.
- **Secrets never reach the model.** Page content passes through `SecretBroker.scrub` before it leaves.
- **Policy comes before any action that affects the page.**
- **No model calls** from the MCP server.

## Extension points

An application built on the core can plug in without changing it: `setLaunchExtension` and `setInputDriver` (browser),
`registerModelProvider`, `registerModelPrice` and `registerChallengeHandler` (agent). With none registered, the core uses its own plain behaviour.
