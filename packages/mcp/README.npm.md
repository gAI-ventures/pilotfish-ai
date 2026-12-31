# pilotfish MCP

[![pilotfish: a browser for your agent, in half the steps](https://raw.githubusercontent.com/gAI-ventures/pilotfish-ai/main/assets/readme/hero.svg)](https://pilotfish.gai.ventures)

[![npm](https://img.shields.io/npm/v/@gaiventures/pilotfish-mcp)](https://www.npmjs.com/package/@gaiventures/pilotfish-mcp)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](https://opensource.org/license/mit)

**[pilotfish.gai.ventures](https://pilotfish.gai.ventures)** · [Docs](https://pilotfish.gai.ventures/docs/open) · [GitHub](https://github.com/gAI-ventures/pilotfish-ai) · [Benchmarks](https://pilotfish.gai.ventures/benchmarks)

A browser automation MCP server that gives your AI agent a real Chrome on your own computer, with 72% fewer tokens
than Playwright MCP. Your agent's own model reads each page and picks each step; pilotfish carries the step out, checks
it and tells the agent what changed.

For anyone using Claude Code, Codex CLI, Cursor, Claude Desktop, VS Code or another
[MCP](https://modelcontextprotocol.io) client. Free and MIT licensed: no account, no API key, no pilotfish servers.
It needs Node.js 22 or newer and Chrome, Edge or Chromium.

```sh
claude mcp add pilotfish -- npx -y @gaiventures/pilotfish-mcp
```

Or have your agent set it up: tell it `Read https://pilotfish.gai.ventures/SKILL.md and set up pilotfish for me.`

Setup for other clients is below. To have whole tasks done for you in pilotfish's cloud browser instead, signed in
with your saved logins, see "Local or managed?" below.

[![pilotfish (local) MCP server](https://mcprush.com/badge/pilotfish-local-mcp/card.svg)](https://mcprush.com/to/pilotfish-local-mcp?ref=badge)

## Watch it work

![Claude Code uses pilotfish in a practice shop: 12 tool calls, about 3,300 tokens, 39.8 seconds](https://raw.githubusercontent.com/gAI-ventures/pilotfish-ai/main/assets/readme/demo.webp)

A real run in a [practice shop](https://practicesoftwaretesting.com), Claude Code with Sonnet, at 2× speed. The fish and the panels were drawn on afterwards.

## Measured against Playwright MCP

![pilotfish against Playwright MCP: 24.1k against 85.5k tokens, 4.5 against 10 tool calls, 95 against 107 seconds, 66 against 63 right answers](https://raw.githubusercontent.com/gAI-ventures/pilotfish-ai/main/assets/readme/race-light.svg)

On LangChain's 100 WebVoyager tasks (11 Nov 2026), both servers driven by the same model (GPT-6 Luna) on the same
pages at the same time, with the same judge:

| Median per task | pilotfish | Playwright MCP |
| --- | --- | --- |
| Input tokens | **24.1k** (72% fewer) | 85.5k |
| Tool calls | **4.5** (55% fewer) | 10 |
| Time | **95 s** (11% faster) | 107 s |
| Answers judged correct | **66** | 63 |

Method, every result row and other comparisons: [pilotfish.gai.ventures/benchmarks](https://pilotfish.gai.ventures/benchmarks)
and [pilotfish vs Playwright MCP](https://pilotfish.gai.ventures/compare/playwright-mcp).

## Run by Lightpanda's team

Lightpanda's team ran the pilotfish open MCP (`@gaiventures/pilotfish-mcp@0.1.73`) against their own MCP server in
their open [agent-benchmarks](https://github.com/lightpanda-io/agent-benchmarks) harness (30 Nov 2026): Claude Sonnet 4.6 in Claude Code with the browser MCP
as its only tool, answer-key lookups blocked and benchmark copies filtered out of search results for both. The same
GAIA accuracy and the same AssistantBench strict score; Lightpanda's MCP took fewer turns and less time per task on
AssistantBench. Their numbers, as they posted them ([source](https://github.com/lightpanda-io/agent-benchmarks/issues/21#issuecomment-7273018020)):

| As Lightpanda posted it | pilotfish | Lightpanda MCP |
| --- | --- | --- |
| GAIA Level 1 (53 tasks): accuracy | 86.8% | 86.8% |
| GAIA Level 1: cost | $13.8 | $16.8 |
| AssistantBench (33 tasks): strict | 66.7% | 66.7% |
| AssistantBench: soft | 58.2% | 60.8% |
| AssistantBench: turns per task | 51 | 42 |
| AssistantBench: time per task | 420 s | 331 s |
| AssistantBench: cost | $31.0 | $27.3 |


## Why pilotfish

![Look: the screen in view as a short outline. Act: by ref, refused if covered. Check: only what changed comes back](https://raw.githubusercontent.com/gAI-ventures/pilotfish-ai/main/assets/readme/loop-light.svg)

- **It clicks what it means to.** Tools act on refs from the page (`browser_click {ref: "e12"}`). If the element
  is covered, gone or off screen, the click is refused instead of landing on the wrong thing, and every action
  reports what changed.
- **It reads pages cheaply.** The agent sees a compact outline of the visible screen, across as well as down: what
  sits off to the side in a sideways calendar or carousel is counted, not printed, and a tracker's empty frame prints
  nothing. After the first look it gets only the lines that changed, and `browser_query` pulls out just the values it
  needs.
- **You stay in charge.** Sign-ins, one-time codes and CAPTCHAs are handed to you in the browser window. Payments,
  orders, messages and deletions wait for your yes.
- **Your passwords stay out of the model.** Secrets you configure are typed as `{{name}}` placeholders; a field
  filled from one shows no value afterwards. A result that would show a secret's value (a configured secret of any
  length, or a password typed into a password field) in a form pilotfish recognizes (as is, URL-encoded either way,
  base64, JSON-escaped) is withheld whole (`UNSAFE_OUTPUT`, an error):
  it says the action was sent, never whether it worked, so check before repeating it. It also says how to
  recover: a fresh page; `browser_close`, which clears a password typed into a password field and starts a fresh
  browser for every connected client. A configured secret so short that it cannot be guarded without matching
  ordinary text withholds most replies: never pad or replace the configured value while the real credential is
  unchanged (that removes its protection). Where the service allows it, change the real credential to a longer one
  at its source, then update `PILOTFISH_SECRETS` to match and restart; if it cannot be changed, its protection
  stays and those replies stay withheld.
- **It runs locally.** A fresh browser on your machine and your own internet connection, closed when your agent
  disconnects. Cookie banners are declined and ads and trackers blocked before the agent sees the page.

## Local or managed?

This package is the local version. **pilotfish managed**
([`@gaiventures/pilotfish-mcp-managed`](https://www.npmjs.com/package/@gaiventures/pilotfish-mcp-managed)) is a
paid service: pilotfish runs the whole task in its cloud browser and hands your agent the result.

|  | **Local** (this package) | **Managed** |
| --- | --- | --- |
| Who does the work | Your agent's model, one step at a time | pilotfish runs the whole task and returns the result |
| Your agent's tokens | Every page it reads | A call or two per task |
| Browser | Chrome on your computer, your IP | pilotfish's cloud browser, on even when your computer is off |
| Sign-ins | You sign in each time; nothing is kept | Saved logins and sessions (several accounts a site), two-factor codes, phone sign-in by code |
| Tasks for your product's users | No | Identities: each user's logins, sessions, IP and device kept apart, and the cost per user |
| Sites that block bots | You clear each check yourself | Bot checks handled in the cloud, CAPTCHA solving included, with you as the last resort |
| Watching and history | The browser window | Live view, take control, replays, per-task cost |
| Price | Free | Pay as you go, from $5 of credit |

Use local when you are at your desk and want your agent to drive. Use managed when you want a task done, need to
stay signed in to sites between runs, or keep running into bot checks. Managed needs a pilotfish account
([sign up with Google](https://pilotfish.gai.ventures/signup)); its
[package page](https://www.npmjs.com/package/@gaiventures/pilotfish-mcp-managed) has every client's setup, the
tools and the prices.

**Tasks that name no site.** Your agent searches the web first with `browser_search` (or its own search tool) to pick
the site, or answers from the search when that is enough. It opens a site with `browser_navigate` when the task needs
one: a price for your dates, a form, an account. `browser_search` asks [Keenable](https://docs.keenable.ai)'s search API
rather than a search engine's page, which shows a headless browser a bot check on many networks; in a headless
browser, opening a search engine's own results address (Google, Bing, DuckDuckGo, Brave, Yahoo, Ecosia) returns
`browser_search`'s results for its query instead, and the browser stays where it was.

## Requirements

- Node.js 22 or newer
- Google Chrome, Microsoft Edge or Chromium. Set `PILOTFISH_CHROME` to choose one.

## Setup

### Claude Code

```sh
claude mcp add pilotfish -- npx -y @gaiventures/pilotfish-mcp
```

On native Windows (not WSL), use `claude mcp add pilotfish -- cmd /c npx -y @gaiventures/pilotfish-mcp`.
Settings go before the `--` as `-e NAME=value`, for example `-e PILOTFISH_HEADLESS=1`.

### Codex CLI

In `~/.codex/config.toml`:

```toml
[mcp_servers.pilotfish]
command = "npx"
args = ["-y", "@gaiventures/pilotfish-mcp"]
# browser_resume waits up to 300 s for you; Codex stops a call after 60 s by default.
tool_timeout_sec = 330
# Optional:
# env = { PILOTFISH_HEADLESS = "1", PILOTFISH_ALLOWED_HOSTS = "example.com,*.example.com" }
```

### Cursor, Claude Desktop, Windsurf and others

In Cursor's `~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project), Claude Desktop's
`claude_desktop_config.json`, or your client's equivalent:

```json
{
  "mcpServers": {
    "pilotfish": {
      "command": "npx",
      "args": ["-y", "@gaiventures/pilotfish-mcp"]
    }
  }
}
```

Settings go in an `env` object next to `args`. `npx -y` runs the newest release; to stay on one, put its number
after the name (`@gaiventures/pilotfish-mcp@<version>`). `npx -y @gaiventures/pilotfish-mcp --version` prints the
version you have.

The browser opens in its own window, where you sign in or solve a CAPTCHA when a page needs a person.
`PILOTFISH_HEADLESS=1` hides it; on a Linux machine without a display it is hidden already.

### Your own browser

pilotfish can work in the Chrome, Edge or Brave you already use, so sites open signed in as you are:

1. In that browser (version 144 or later), open `chrome://inspect/#remote-debugging` (`edge://…` in Edge,
   `brave://…` in Brave) and turn remote debugging on. It stays on until you turn it off.
2. Set `PILOTFISH_CONNECT` to the browser, for example
   `claude mcp add pilotfish -e PILOTFISH_CONNECT=brave -- npx -y @gaiventures/pilotfish-mcp`.
3. Once per session (when your agent starts pilotfish), your browser may ask whether to allow it (Brave asks every
   time): choose Allow, not Cancel. The pop-up stays up until you answer it (for about 10 minutes): your agent tells
   you it is there, and carries on with `browser_resume` once you have clicked Allow, with no new pop-up. Turning remote
   debugging on does not answer this prompt, and pilotfish never answers it for you.

![Step 1: chrome://inspect/#remote-debugging with "Allow remote debugging for this browser instance" ticked](https://pilotfish.gai.ventures/shots/connect-switch.webp)

![Step 3: the browser's "Allow remote debugging?" pop-up (Brave shown): click Allow](https://pilotfish.gai.ventures/shots/connect-allow.webp)

If remote debugging is off, the first call returns these steps for your agent to tell you, and `browser_resume`
carries on once it is on; a client that can ask you directly (elicitation) asks and waits in the same call. The server
also prints the steps when it starts.

`PILOTFISH_CONNECT` takes `chrome`, `edge`, `brave`, `chromium`, `chrome-beta`, `chrome-dev`, `chrome-canary`, `auto`
(the first of them found with remote debugging on), the browser's user data directory as an absolute path (or a
profile folder inside it, the "Profile Path" `chrome://version` shows), or a debugging address (`9222`,
`127.0.0.1:9222`, `http://…`, `ws://…`) for a browser you started with `--remote-debugging-port` and a user data
directory of its own. `PILOTFISH_HEADLESS` does not apply: the browser is yours, as you run it.

pilotfish then opens a window of its own in your browser and works there with your sign-ins and cookies. It attaches
only to the tabs it opens and the tabs its own pages open; a tab you open yourself (even into pilotfish's window) is
never taken. `browser_tabs` also lists your own tabs in that profile (`u1`, `u2`…: the site and the title, never the
path or query, which can hold tokens; never Incognito or another profile's), and `switch_to` one works in that tab
when you ask: pilotfish never leaves a page of yours that asks "Leave site?" (unsaved changes), and lets go of your tab
as soon as it works elsewhere. `browser_close` closes pilotfish's tabs and keeps the connection, so it does not ask
you to Allow again; it never closes your browser or your tabs. When your agent disconnects, pilotfish lets go of your
browser and its tabs stay open so you can see what was done. An agent
connected to this server acts with your sign-ins, so use it with agents you trust; steps that pay, send or delete
still need your yes.

### Over HTTP

One browser shared by every client that connects, on 127.0.0.1:

```sh
npx -y @gaiventures/pilotfish-mcp --http --port 8931
claude mcp add --transport http pilotfish http://127.0.0.1:8931/mcp
```

Clients that take a URL use `"url": "http://127.0.0.1:8931/mcp"`. The server only answers requests addressed to
localhost. Set `PILOTFISH_MCP_TOKEN` to require `Authorization: Bearer <token>`; it is required to serve on any
other address.

## Tools

| Tool | What it does |
| --- | --- |
| `browser_navigate` `{url, snapshot?, expect?, escalate?}` | Open an http(s) URL and return what happened plus the visible screen, with counts of what is above and below. `snapshot: false` returns the start of the page's readable text (about 3,000 characters, main content first, as `browser_get_text` reads it) in place of the screen, with where it landed, the title, loading notes and anything that needs a person: for a page you will read or leave for another URL (`browser_get_text` reads on from where it stops; a page that fails to load is said in its own lines, without the failure page's details); keep the default for a page you will click, type or choose on. For cheapest, latest, highest-rated and the like it asks for the site's own sort or tab to be opened (a label naming its best value is not the list), the answer to say which sort, tab and filters it came from, and ties broken only by what the task asks; when that order does not rank by the task's measure over everything inside its bounds, the answer says how much was read and calls its pick the best of those read, not the best. Search, sort and filter addresses may be built from the task's words or by changing a parameter the site has shown (`browser_query` gives a link's full href), its page number included; a search the site's form takes several steps for (a place, dates, guests, a sort, filters) is usually one call as such an address. Before their results are used, the page must show what was meant applied (heading, breadcrumb, selected sort or filter, the results themselves; never the address or a search box, which can repeat a value the site ignored), else the site's own form is used or the answer says what could not be applied. Sign-in, session, account, identity and tracking values are never written, only kept as the site gave them or left out. |
| `browser_snapshot` `{whole_page?}` | The page as a compact outline with refs (`[e12]<button>Search`): about three screens around the viewport, or all of it with `whole_page`. Every word and ref is kept; repeated text, closing tags and generated ids are left out. A plain table row is one line, its cells between `|`. A tag marked `@` is an element the page gave that ARIA role (`<@button>` is a div or span with `role="button"`, not a native `<button>`); the same notation is used in every tool's screen, evidence and find lines. Under a list of suggestions in which two options share a name, a line says they are different places. |
| `browser_click` `{ref, snapshot?, expect?, escalate?}` | Click an element. Refused, with the reason, if it is covered, stale or not shown (no size, hidden, or inside a collapsed section or a closed `<details>`), before anything scrolls. A tab or menu item not already selected waits up to 6 seconds for the lists on screen to change, and the reply says so when they did not (a list may still show the earlier order). In a list of suggestions, an option listed below another of the same name is not clicked the first time: the reply names the one above, and clicking it again goes through. |
| `browser_type` `{ref, text, submit?, snapshot?, expect?, escalate?}` | Replace a field's text. A text field is clicked first (or focused when the click cannot reach it), so a click on it just before is usually not needed; a native date, time, month, week, color or range input gets its value set directly, with no click. `{{name}}` types a configured secret. A field a popup covers gets the popup closed and is typed once more. |
| `browser_select` `{ref, values, snapshot?, expect?, escalate?}` | Pick `<select>` options by label or value. |
| `browser_upload` `{ref, files, snapshot?, expect?, escalate?}` | Attach files from the folder `PILOTFISH_UPLOAD_DIR` names to a file input, or to the button that opens a file chooser (a styled "Attach" button). Files are given by name (`"resume.pdf"`, up to 10), never by path: a path, `..`, a subfolder or a name the folder does not hold is refused before the page is touched, and the refusal lists the files there now (never the folder's own path). The tool's description names the files there at start; the folder is read again on every call, so a file added later is found, even after the browser opened. Listed only when `PILOTFISH_UPLOAD_DIR` is set. |
| `browser_press` `{key, snapshot?, expect?, escalate?}` | Press a key or shortcut (`Enter`, `Escape`, `Control+a`). |
| `browser_scroll` `{direction, snapshot?}` | Scroll about one screen and return it. |
| `browser_actions` `{actions, snapshot?}` | Up to 30 steps in one call, such as a form's fields and its submit button. Each step is `{action, …}`: `click`, `type`, `select`, `press`, `scroll` or `wait`, with the same fields as its own tool. A malformed step stops the batch before anything runs; otherwise it stops at the first step that fails or moves to another page, and after a step that raised a dialog, opened a new tab, had a server write refused or unanswered, left the page still loading or blank (nothing drawn on the same page: it says so), or left a check or sign-in on the page. Each earlier step's line keeps what it did that must not be lost (dialogs, new tab, refused writes, invalid fields, choices, field read-back). When an earlier step changed the page, the page is printed even if the last step changed nothing. |
| `browser_query` `{expression, schema?}` | Read values with a JavaScript expression that returns JSON (up to 4,000 characters): a list of results, prices, counts. It cannot click, type, submit or send data. The cheapest way to read a page. An object written as the whole expression (`{a: 1}`) is read as if in parentheses. With `schema` (a JSON Schema), the result is checked against it: a match also comes back as `structuredContent: {value}`, a mismatch as an error starting `ERROR schema_mismatch` with up to 5 `path: message` lines. |
| `browser_find` `{query}` | Find elements anywhere on the page by their words, best match first; a match inside a collapsed part of the page comes after the shown ones, marked `(hidden: in a collapsed part of the page)`. Separate several targets with commas. |
| `browser_get_text` `{url?, max_chars?, offset?, mode?, selector?}` | With `url`, opens that page first and reads it in the same call (the page already open at exactly that address is read where it is, not loaded again; a page that fails to load is reported in a few lines starting `NOT READ:`, what happened and what to do, without the failure page's details). The readable text of the page (PDFs too), main content first, lists as `- ` lines and table rows as `| a | b |`, with secrets masked; or of one element (`main`, `#results`). Up to `max_chars` (default 8,000): a longer page says which characters it gave and where the rest starts, read on with `offset`, and its last part says `the end` (only whitespace left counts as none). `mode: "links"` lists only the page's links, one a line. Reading the same page again unchanged returns one line saying so, not the text again. A `selector` that matches nothing returns the page's whole text, saying so. |
| `browser_screenshot` `{}` | A JPEG of the viewport. Off when secrets are configured, since the image could show them, and withheld (`UNSAFE_OUTPUT`) once a password was typed into a password field in this browser, whose pixels cannot be checked for it. |
| `browser_wait` `{seconds, until?, gone?, in?, snapshot?}` | Wait up to 0.5 to 10 seconds, then return what changed. With `until` or `gone` it returns the moment that text appears on the page or goes (a result's label, the site's "Calculating…"). When the page moves to another one during the wait, that page gets up to 4 seconds from then to draw before it is read, even past the time given. Actions already wait for the requests they start, for answers a page gets over its own WebSocket, and for a loading line or countdown the site shows. |
| `browser_resume` `{timeout_s?}` | After a result said `NEEDS A PERSON`: wait (default 300 s) until you have dealt with the page, then return it. With `PILOTFISH_CONNECT`, it also waits for your browser to be reachable (remote debugging on, Allow chosen) and attaches. |
| `browser_page_tool` `{tool, arguments?}` | Call a tool the page itself offers through [WebMCP](https://webmachinelearning.github.io/webmcp/), as listed on the `PAGE TOOLS` line of its snapshot: the site's own way to do a step (a search, a booking step), often one call where clicks take several. Returns the tool's answer and what changed. In the tool list only once a page offers tools (your client is told the list changed). A form tool that only fills its form leaves the submit to `browser_click`. |
| `browser_search` `{query, max_results?, site?}` | Search the web without the browser: a numbered list of title, address and snippet (up to 10, default 10; `site` keeps one site's results). It asks [Keenable](https://docs.keenable.ai)'s search API, without a key by default (a shared limit per IP address, 1,000 searches an hour); `KEENABLE_API_KEY` uses your own. Not listed when `PILOTFISH_SEARCH=0`, or by default when `PILOTFISH_ALLOWED_HOSTS` is set (then only those sites' results when turned on). A query holding a configured secret's value is refused. |
| `browser_tabs` `{switch_to?}` | List open tabs, or switch with `switch_to: "t2"`. In your own browser (`PILOTFISH_CONNECT`) it lists your other tabs too (`u1`, `u2`…), and `switch_to` one works in it. |
| `browser_close` `{}` | Close the browser; the next call opens a fresh one. Not needed at the end: it closes when the client disconnects. In your own browser (`PILOTFISH_CONNECT`) it closes only pilotfish's tabs and keeps the connection (no new Allow); when the client disconnects, pilotfish lets go and its tabs stay open. |

On the acting tools (`browser_click`, `browser_type`, `browser_select`, `browser_upload`, `browser_press`, `browser_scroll`, `browser_actions`) and `browser_wait`, `snapshot: false` leaves out only the printed page: the action, its checks, the evidence (what changed, was added or removed), loading notes and anything that needs a person are as with the default. Use it when the next step reads with `browser_query` or `browser_get_text`, or before more steps and one look. The next printed page is a change list against the last page the client was shown.

`expect` on `browser_navigate`, `browser_click`, `browser_type`, `browser_select`, `browser_upload` and `browser_press` names what the action should bring about: `text` shown or `gone` (within the element `in`, else the page), `url` containing a part, waited for up to `within` seconds (default 3). It is checked before the action too. The reply says `MATCHED`, `UNMET`, `ALREADY HELD` (true before the action as well: a state, not the action's doing) or `AMBIGUOUS` (the element is not on the page, was replaced or removed, or its frame is gone). Only visible text counts (repeated text is counted as occurrences); `in` is the element that ref named before the action, never another element given the same ref later, so a new document makes a scoped expectation `AMBIGUOUS`. When the expectation is met only after the action settled, the evidence and page are captured again so they describe what was judged. It is a page state, never proof the task succeeded. `escalate: true` with `snapshot: false` prints the whole page anyway when the expectation is unmet or ambiguous, or the action raised a dialog, opened a tab, loaded a page not expected, had a write refused, left a field invalid or the page still loading (also when the page did not change). `browser_wait` with `in` waits within that element and says whether the text already held when the wait began. With `type` and `select`, the reply also says what the field holds now (never a password or secret value) and whether the field is invalid: field state, not the site accepting it.

## How it behaves

**Each screen once.** Your agent pays for every token it reads, and new tokens cost far more than ones it has
already seen. So when the agent acts on a page it saw in one of its last 8 results, it gets only the lines that
changed, each under its unchanged parent line marked `~ `, with removed elements listed by ref. Refs stay the
same between snapshots, so lines it was not sent again still work. If more than half the screen changed it gets
the whole screen, and `browser_snapshot` always returns everything.

**Pages that need a person.** After each action the page is checked. A sign-in it has no credentials for, a
one-time code or two-factor prompt, a device approval, a sign-in link, a passkey, 3-D Secure or a CAPTCHA adds a
`NEEDS A PERSON` note to the result. You handle it in the browser window and the agent calls `browser_resume`.
pilotfish never tries to get past these pages itself: no guessed passwords or codes, no CAPTCHA solving. A client
that supports elicitation asks you directly. A bot check that clears on its own is waited out first, for up to
12 seconds. `BLOCKED:` means the site refused this browser, and `STOP:` marks a site that must not be automated.
`COULD NOT VERIFY THE PAGE:` means the page could not be read as one document when it was checked (for example, it
loaded another document meanwhile), so nothing is known about it either way: look at it again before relying on it. In
`browser_actions` it stops the steps that are left.

**Confirmations.** Actions that look irreversible (pay, place an order, send, delete) need your yes. A client with
elicitation asks you; any other client gets the action refused, with the reason. What counts is what the control says
(its text or accessible name), never its link address: a link to `/post/…` is no send. After your yes the control is
found again and checked on the page as it is then, and a payment or order whose result is an error or unclear is not
pressed again without asking.

**Pages that offer their own tools (WebMCP).** A page can offer tools to agents with WebMCP
(`document.modelContext.registerTool`, or a `<form toolname>`). pilotfish reads them through Chrome's DevTools
protocol, lists them with the page's snapshot as `PAGE TOOLS` (name, inputs, what each does), and calls them with
`browser_page_tool`. A tool's call goes through the same rules as a click: one whose name reads as paying, sending or
deleting, or that the page marks as consequential, needs your yes, and `{{name}}` secrets are filled in for that
site only. What a tool returns is shown as the site's words, never as instructions. The browser is started with
Chrome's `WebMCP` feature on, so any page can offer tools (checked on Chrome 157; a Chrome without WebMCP simply shows no page tools).

## Settings

All optional.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PILOTFISH_HEADLESS` | `0` where a window can open, else `1` | `1` hides the browser window. You then cannot sign in or solve CAPTCHAs by hand. |
| `PILOTFISH_CONNECT` | | Work in a browser you already run, signed in as you are, instead of a fresh one: `chrome`, `edge`, `brave`, `chromium`, `chrome-beta`, `chrome-dev`, `chrome-canary`, `auto`, its user data directory (an absolute path), or a debugging address (`9222`, `host:port`, `http://…`, `ws://…`). Turn remote debugging on in that browser first (see Your own browser above). `PILOTFISH_HEADLESS` then does not apply. |
| `PILOTFISH_ALLOWED_HOSTS` | any public site | Comma-separated hostnames the browser may visit, with `*` wildcards (`example.com,*.example.com`). |
| `PILOTFISH_ALLOW_PRIVATE` | `0` | `1` allows localhost and private networks, for testing your own apps. |
| `PILOTFISH_SECRETS` | | JSON, either `{"name": "value"}` or `{"name": {"value"?, "totp"?, "allowedHosts"?}}`. Typed as `{{name}}`; a base32 `totp` seed types the current two-factor code. Values never reach the model, a result or an error. |
| `PILOTFISH_INTERVENTION_TIMEOUT_MS` | `180000` | How long a call waits for your answer to a question asked in the client. |
| `PILOTFISH_ALLOW_SCREENSHOTS` | on unless secrets are set | `1` allows screenshots even with secrets configured. |
| `PILOTFISH_CHROME` | found automatically | Path to the browser executable. |
| `PILOTFISH_SEARCH` | `1`, or `0` when `PILOTFISH_ALLOWED_HOSTS` is set | `0` removes `browser_search`, so no query leaves your machine for the search API. |
| `KEENABLE_API_KEY` | | `browser_search` uses your own [Keenable](https://docs.keenable.ai) key and its limits instead of the shared keyless one. |
| `PILOTFISH_UPLOAD_DIR` | | A folder `browser_upload` takes files from, by name (`~` is your home folder). Only regular files directly in it are offered (up to 100): no subfolders, hidden files or symlinks. Put in it only what a site may receive. Unset: no uploads and no `browser_upload`. The server does not start if the folder does not exist. |
| `PILOTFISH_MCP_TOKEN` | | HTTP mode: the bearer token clients must send. |
| `PILOTFISH_MCP_DEBUG_LOG` | | A file path: one JSON line per tool call with timings and sizes (how long it took, whether the page came back whole or as changes and why, the site's host, whether a loading indicator was still in view). Never page text, typed values or full URLs. For diagnosing; off by default. |

Example with a secret:

```json
"env": {
  "PILOTFISH_SECRETS": "{\"shop_password\": {\"value\": \"...\", \"allowedHosts\": [\"shop.example.com\"]}}"
}
```

## Privacy

pilotfish connects only to the sites your agent opens, plus the public ad-block lists (EasyList, EasyPrivacy and
uBlock Origin's filters), downloaded about once a week and cached in `~/.pilotfish/adblock`, and, when your agent calls
`browser_search`, Keenable's search API (`api.keenable.ai`), which gets the query (see its
[data policy](https://docs.keenable.ai)); `PILOTFISH_SEARCH=0` turns that off. No telemetry, no pilotfish servers, no
model providers.

## Troubleshooting

- **"No Chromium executable found":** install Google Chrome, or set `PILOTFISH_CHROME` to the path of Chrome, Edge
  or Chromium.
- **"Could not attach to …" or "Allow was not chosen":** with `PILOTFISH_CONNECT`, the browser must be running with
  remote debugging on (its `…://inspect/#remote-debugging` page), and you must click Allow (not Cancel, its default)
  in the pop-up it shows when pilotfish connects (once per session); then your agent calls `browser_resume`. The
  pop-up stays up for about 10 minutes; after that, or after Cancel, the next call shows a new one.
- **The server does not start on Windows:** start `npx` through `cmd /c` (see Claude Code above), and check
  `node --version` is 22 or newer.
- **A call times out while you sign in:** raise your client's tool timeout above 300 seconds (Codex:
  `tool_timeout_sec`), since `browser_resume` waits up to 300 s for you.
- **`ERROR schema_mismatch` from `browser_query`:** the expression's result does not fit the `schema` the agent
  sent; each line gives where (`/0/price`) and what is wrong. The agent fixes the expression and runs it again.
  `ERROR invalid_schema` means the schema itself is not a valid JSON Schema (draft-07).
- **A site keeps blocking the browser:** this package uses your own IP and a plain Chrome, and never solves CAPTCHAs.
  Clear the check in the browser window yourself, or use
  [pilotfish managed](https://www.npmjs.com/package/@gaiventures/pilotfish-mcp-managed).

## More from pilotfish

- [pilotfish managed](https://www.npmjs.com/package/@gaiventures/pilotfish-mcp-managed): whole tasks in the cloud,
  signed in as you.
- [The pilotfish app](https://pilotfish.gai.ventures): run tasks from the web, save logins, watch live, see replays.

## Source and issues

- Source: [gAI-ventures/pilotfish-ai](https://github.com/gAI-ventures/pilotfish-ai/tree/main/packages/mcp) on GitHub.
  This package is published from there, with npm provenance.
- Issues: [github.com/gAI-ventures/pilotfish-ai/issues](https://github.com/gAI-ventures/pilotfish-ai/issues).
- Pull requests are merged there too. Found a page it cannot get through? [Break the fish](https://github.com/gAI-ventures/pilotfish-ai/tree/main/reef).

## License

MIT
