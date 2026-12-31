<a href="https://pilotfish.gai.ventures">
<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="assets/readme/hero-dark-phone.svg">
  <source media="(max-width: 600px)" srcset="assets/readme/hero-phone.svg">
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/hero-dark.svg">
  <img alt="pilotfish: a browser for your agent, in half the steps. 72% fewer input tokens, 55% fewer tool calls and 11% faster a task than Playwright MCP. MIT licensed, no key, no account." src="assets/readme/hero.svg" width="100%">
</picture>
</a>

<p align="center"><sub>Median per task against Playwright MCP, on 100 WebVoyager tasks. <a href="#benchmarks">How it was measured</a></sub></p>

<p align="center">
<a href="https://www.npmjs.com/package/@gaiventures/pilotfish-mcp"><img alt="npm version" src="https://img.shields.io/npm/v/@gaiventures/pilotfish-mcp?label=npm&color=d6e6f8&style=flat-square&labelColor=eef1f4"></a>
<a href="https://pypi.org/project/pilotfish-ai/"><img alt="PyPI version" src="https://img.shields.io/pypi/v/pilotfish-ai?label=pypi&color=d6e6f8&style=flat-square&labelColor=eef1f4"></a>
<a href="https://github.com/gAI-ventures/pilotfish-ai/actions/workflows/ci.yml"><img alt="Tests" src="https://img.shields.io/github/actions/workflow/status/gAI-ventures/pilotfish-ai/ci.yml?branch=main&label=tests&style=flat-square&labelColor=eef1f4"></a>
<a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-d6e6f8?style=flat-square&labelColor=eef1f4"></a>
</p>

<p align="center">
<a href="#install">Install</a> &nbsp;·&nbsp;
<a href="#how-it-works">How it works</a> &nbsp;·&nbsp;
<a href="#benchmarks">Benchmarks</a> &nbsp;·&nbsp;
<a href="https://pilotfish.gai.ventures/docs/open">Docs</a> &nbsp;·&nbsp;
<a href="https://pilotfish.gai.ventures">Website</a> &nbsp;·&nbsp;
<a href="https://x.com/gai_ventures_">X</a>
</p>

pilotfish gives an AI agent a real Chrome. The agent reads the screen as a short outline, acts on it, and after each
click gets back only what changed. It is an MCP server for Claude Code, Codex, Cursor, VS Code and any other MCP client,
and it runs on your own computer.

![Claude Code uses pilotfish to find the cheapest pliers in a practice shop, puts two in the cart and reads the total: 12 tool calls, about 3,300 tokens, 39.8 seconds](assets/readme/demo.webp)

<sub>A real run, recorded on 30 Dec 2026: Claude Code with Sonnet in a [practice shop](https://practicesoftwaretesting.com), at 2× speed. It starts when the shop opens, 11 seconds after the prompt. The pointer and the panels around the page were added afterwards, and the prompt is shortened. Tokens are what the browser tools returned, counted as characters divided by four.</sub>

## Install

You need Node 22 or later and Chrome, Edge or Chromium.

```sh
claude mcp add pilotfish -- npx -y @gaiventures/pilotfish-mcp
```

<a href="https://cursor.com/install-mcp?name=pilotfish&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBnYWl2ZW50dXJlcy9waWxvdGZpc2gtbWNwIl19"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/readme/add-cursor-dark.svg"><img alt="Add to Cursor" src="assets/readme/add-cursor-light.svg" height="34"></picture></a>
<a href="https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522pilotfish%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522%2540gaiventures%252Fpilotfish-mcp%2522%255D%257D"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/readme/add-vscode-dark.svg"><img alt="Add to VS Code" src="assets/readme/add-vscode-light.svg" height="34"></picture></a>
<a href="https://insiders.vscode.dev/redirect?url=vscode-insiders%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522pilotfish%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522%2540gaiventures%252Fpilotfish-mcp%2522%255D%257D"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/readme/add-insiders-dark.svg"><img alt="Add to VS Code Insiders" src="assets/readme/add-insiders-light.svg" height="34"></picture></a>

<details>
<summary><img src="assets/readme/icon-mcp.svg" width="14" height="14" alt=""> <b>Codex, Claude Desktop, Windsurf, Cline and other clients</b></summary>
<br>

Add this to the client's MCP settings:

```json
{
  "mcpServers": {
    "pilotfish": { "command": "npx", "args": ["-y", "@gaiventures/pilotfish-mcp"] }
  }
}
```

Codex uses `~/.codex/config.toml`:

```toml
[mcp_servers.pilotfish]
command = "npx"
args = ["-y", "@gaiventures/pilotfish-mcp"]
tool_timeout_sec = 330
```

On Windows, Claude Code needs `claude mcp add pilotfish -- cmd /c npx -y @gaiventures/pilotfish-mcp`.
Every client, step by step: [pilotfish.gai.ventures/docs/open](https://pilotfish.gai.ventures/docs/open).

</details>

<details>
<summary><img src="assets/readme/icon-claude.svg" width="14" height="14" alt=""> <b>As a Claude Code plugin</b></summary>
<br>

```text
/plugin marketplace add gAI-ventures/pilotfish-ai
/plugin install pilotfish-browser@pilotfish
```

</details>

<details>
<summary><img src="assets/readme/icon-googlechrome.svg" width="14" height="14" alt=""> <b>In the Chrome, Edge or Brave you already use, signed in as you</b></summary>
<br>

1. Open `chrome://inspect/#remote-debugging` (`edge://` or `brave://` in those), version 144 or later, and turn remote debugging on.
2. Add `-e PILOTFISH_CONNECT=chrome` (or `edge`, `brave`, `auto`) to the server.
3. Click **Allow** if your browser asks, once a session.

pilotfish opens a window of its own there and leaves your other tabs alone unless you ask it to work in one.

![Remote debugging turned on at chrome://inspect/#remote-debugging](https://pilotfish.gai.ventures/shots/connect-switch.webp)

![The browser's "Allow remote debugging?" pop-up, shown in Brave](https://pilotfish.gai.ventures/shots/connect-allow.webp)

</details>

Or paste this into your agent and let it do the setup:

```text
Add the open pilotfish MCP to this client: npx -y @gaiventures/pilotfish-mcp.
Then open example.com with it and tell me the heading.
```

Then ask for something on the web:

```text
On practicesoftwaretesting.com, find the cheapest hammer in stock, put it in the cart
and tell me the total. Don't check out.
```

To let it open pages on your own machine, such as `localhost:3000`, add `-e PILOTFISH_ALLOW_PRIVATE=1` to the server.

## How it works

**The agent reads an outline.** Everything it can use has a short ref. The picture is from the run above, with one long link shortened.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="assets/readme/look-dark-phone.webp">
  <source media="(max-width: 600px)" srcset="assets/readme/look-light-phone.webp">
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/look-dark.webp">
  <img alt="On the left, a shop page as you see it, with a label on each checkbox and product. On the right, the text pilotfish gives the agent for the same page, where each of them has the same ref, such as e34 for Pliers." src="assets/readme/look-light.webp" width="100%">
</picture>

**It acts by ref, and gets back what changed.** This is the whole answer after it pressed "+" on the product page:

```text
EVIDENCE:
- value e59: "1" → "2"
- scrolled by (0, 5)
- focus: none → e60
- no network; network idle, DOM quiet

(No page snapshot, as asked.)
```

- **It clicks what it means to.** A covered, hidden or replaced element is refused, with the reason.
- **Your passwords stay out of the model.** Secrets are typed as `{{name}}`, and a result that would show one is withheld.
- **You keep the last word.** Sign-ins, codes and CAPTCHAs come to you in the browser window. Paying, sending and deleting wait for your yes.
- **It cleans the page first.** Cookie banners are declined, ads and trackers blocked.
- **It uses a site's own tools** when a page offers them through [WebMCP](https://webmachinelearning.github.io/webmcp/).

More: [how pilotfish works](docs/ARCHITECTURE.md) and [every tool](https://pilotfish.gai.ventures/docs/open).

## Benchmarks

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="assets/readme/race-dark-phone.svg">
  <source media="(max-width: 600px)" srcset="assets/readme/race-light-phone.svg">
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/race-dark.svg">
  <img alt="Median a task, pilotfish against Playwright MCP: 24.1k against 85.5k tokens, 4.5 against 10 tool calls, 95 against 107 seconds, 66 against 63 right answers of 100." src="assets/readme/race-light.svg" width="100%">
</picture>

LangChain's 100 WebVoyager tasks, 11 Nov 2026: both servers driven by GPT-6 Luna, on the same pages at the same time, with the same judge.
Run it yourself: the runner, the tasks and every result row are in [`benchmarks/`](benchmarks/).

<details>
<summary><b>The numbers as a table</b></summary>
<br>

| Median per task | pilotfish | Playwright MCP |
| --- | --- | --- |
| Input tokens | **24.1k** (72% fewer) | 85.5k |
| Tool calls | **4.5** (55% fewer) | 10 |
| Time | **95 s** (11% faster) | 107 s |
| Answers judged correct | **66** | 63 |

</details>

<details>
<summary><b>Run by someone else: Lightpanda's team, 30 Nov 2026</b></summary>
<br>

Lightpanda's team ran the pilotfish open MCP (`@gaiventures/pilotfish-mcp@0.1.73`) against their own MCP server in
their open [agent-benchmarks](https://github.com/lightpanda-io/agent-benchmarks) harness: Claude Sonnet 4.6 in Claude Code with the browser MCP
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

</details>

More comparisons, with the method: [benchmarks](https://pilotfish.gai.ventures/benchmarks) and [compare](https://pilotfish.gai.ventures/compare).

## Use it from code

The same browser from TypeScript or Python. `LocalBrowser` needs no key and makes no model calls.

```sh
npm install @gaiventures/pilotfish     # TypeScript and JavaScript
pip install pilotfish-ai               # Python
```

```ts
import { LocalBrowser } from "@gaiventures/pilotfish";

const browser = await LocalBrowser.start();
await browser.navigate("https://news.ycombinator.com");
console.log((await browser.query("document.title")).value);
await browser.close();
```

<details>
<summary><b>The same in Python</b></summary>
<br>

```python
from pilotfish import LocalBrowser

with LocalBrowser.start() as browser:
    browser.navigate("https://news.ycombinator.com")
    print(browser.query("document.title").value)
```

</details>

<details>
<summary><b>Send a whole task to pilotfish's cloud</b></summary>
<br>

Make an API key in the [app](https://pilotfish.gai.ventures) (Org settings → API keys) and set `PILOTFISH_API_KEY`.

```ts
import { Pilotfish } from "@gaiventures/pilotfish";

const pf = new Pilotfish();
const task = await pf.tasks.run("Top story on Hacker News right now, with its points");
console.log(task.result?.result);
```

```python
from pilotfish import Pilotfish

pf = Pilotfish()
task = pf.tasks.run("Top story on Hacker News right now, with its points")
print(task["result"]["result"])
```

</details>

SDK docs: [pilotfish.gai.ventures/docs/sdk](https://pilotfish.gai.ventures/docs/sdk). REST API: [pilotfish.gai.ventures/docs/api](https://pilotfish.gai.ventures/docs/api).

## Local or managed

This repository is everything you need to run pilotfish on your own computer. [pilotfish.gai.ventures](https://pilotfish.gai.ventures)
is a separate paid service that does whole tasks in a cloud browser, from the app, over MCP or through the API. It is pay as you go, from $5.

[![The pilotfish app: type a task and it works through it in a live browser](https://pilotfish.gai.ventures/shots/home.webp)](https://pilotfish.gai.ventures)

|  | **Local** (this repository) | **Managed** |
| --- | --- | --- |
| Who does the work | Your agent's model, step by step | pilotfish does the whole task and returns the answer |
| Browser | Chrome on your computer, your own IP | A cloud browser that keeps going when your computer is off |
| Sign-ins | You sign in, or use the browser you are signed in to | Saved logins in an encrypted vault, with codes from your app, email or phone |
| Sites that block bots | You clear each check yourself | Handled for you, and you are asked last |
| Watching | The browser window | Live view, take control, replays and the cost of each task |
| The same job again and again | Your agent's model, each time | Connectors with fixed steps and no model, chained into errands on a schedule |
| Compliance | Under your own controls | SOC 2 Type II ([report](https://pilotfish.gai.ventures/security#soc-2)) |
| Price | Free | [Pay as you go](https://pilotfish.gai.ventures/pricing) |

```sh
claude mcp add --transport http pilotfish https://pilotfish-be.gai.ventures/mcp
```

[Open the app](https://pilotfish.gai.ventures/signup) · [Managed MCP docs](https://pilotfish.gai.ventures/docs/managed) · [Connectors](https://pilotfish.gai.ventures/docs/connectors) · [Cloud browsers for your own agent](https://pilotfish.gai.ventures/docs/browsers#get-access) · [Pricing](https://pilotfish.gai.ventures/pricing)

## Questions

<details>
<summary><b>Is it really free?</b></summary>
<br>

The MCP and both SDKs' local browser are free and MIT licensed, with no account and no key. Your agent's own model reads the pages, so you pay your model provider as you already do. Only pilotfish's cloud costs money.

</details>

<details>
<summary><b>Which models and agents does it work with?</b></summary>
<br>

Any MCP client and any model that can call tools. This server makes no model calls of its own.

</details>

<details>
<summary><b>Can it see my passwords?</b></summary>
<br>

You type them into the browser window yourself, or set them in `PILOTFISH_SECRETS`, where the model only sees `{{name}}`. [How secrets are kept](https://www.npmjs.com/package/@gaiventures/pilotfish-mcp).

</details>

<details>
<summary><b>Does it solve CAPTCHAs?</b></summary>
<br>

The open MCP doesn't. It says <code>NEEDS A PERSON</code>, you clear the check in the window, and your agent carries on. The managed service handles them for you.

</details>

<details>
<summary><b>What is in this repository?</b></summary>
<br>

| Folder | What |
| --- | --- |
| `packages/mcp` | The open MCP server, `@gaiventures/pilotfish-mcp` |
| `packages/sdk`, `sdks/python` | The SDKs, `@gaiventures/pilotfish` and `pilotfish-ai` |
| `packages/mcp-managed` | A small relay to the hosted MCP, for clients that only start local servers |
| `packages/cdp`, `packages/browser` | Chrome over its DevTools Protocol: launching, pages, frames, input |
| `packages/perception` | Page outlines, refs, and what changed after each action |
| `packages/interrupts` | Cookie banners and ads |
| `packages/agent` | The rules every action passes: approvals, secrets, evidence |
| `reef` | Small pages that are hard for browser agents, each one a test |
| `benchmarks` | The runners, tasks and results |
| `plugins/pilotfish-browser` | The plugin for Claude Code and Cursor |

</details>

> **AI agents:** read [pilotfish.gai.ventures/llms.txt](https://pilotfish.gai.ventures/llms.txt) for the product map, or [SKILL.md](https://pilotfish.gai.ventures/SKILL.md) to set pilotfish up for the person you work for.

## Contributing

```sh
npm ci && npm run build
npm test          # unit tests
npm run reef      # the hard pages, in a real Chrome
```

**The most useful thing you can send is a page pilotfish can't get through.** [Report it](https://github.com/gAI-ventures/pilotfish-ai/issues/new?template=break-the-fish.yml),
or add it to [`reef/`](reef/README.md) yourself. It becomes a test that runs in a real Chrome on every pull request, with your name on it. You don't have to fix it.

To start with code, take a [good first issue](https://github.com/gAI-ventures/pilotfish-ai/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)
and read [CONTRIBUTING.md](CONTRIBUTING.md). Ask anything in [Discussions](https://github.com/gAI-ventures/pilotfish-ai/discussions).
Security problems go [here, privately](SECURITY.md).

[Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md) · [Contributors](CONTRIBUTORS.md) · [Governance](GOVERNANCE.md) · [Code of conduct](CODE_OF_CONDUCT.md)

## Acceptable use

The MIT License covers the code, not what you automate with it. By using pilotfish you agree to automate only sites and
accounts you are authorized to use, in line with each site's terms and the law, and never to use it for:

- spam or creating accounts in bulk;
- collecting personal data you have no right to, credential harvesting or phishing;
- getting around blocks, bans, paywalls or rate limits a site has placed on you.

The hosted service has its own [terms](https://pilotfish.gai.ventures/terms).

## License

[MIT](LICENSE). Made by [gAI Ventures](https://gai.ventures).
