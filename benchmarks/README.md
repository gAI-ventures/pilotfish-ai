# Benchmarks

The runs behind the figures on [pilotfish.gai.ventures/benchmarks](https://pilotfish.gai.ventures/benchmarks), and
other runs we keep for the record. Every file here is the pilotfish team's own run. One set of figures on the
website is not ours: Lightpanda's team ran it (below).

| Folder | What it is | On the website |
|---|---|---|
| [`webvoyager-100/`](webvoyager-100/) | LangChain's 100 WebVoyager tasks, pilotfish open MCP against Playwright MCP on GPT-6 Luna, 11 Nov 2026: runner, task file and every result row; per-step token counts with no model (`step_tokens.py`, 30 Nov 2026) | Yes: tokens, tool calls, latency and model cost |
| [`live-tasks-browser-use-cloud/`](live-tasks-browser-use-cloud/) | Eight live tasks, pilotfish app against Browser Use Cloud on GPT-6 Luna, 5 Nov 2026: each task, answer and time | Yes: time, cost and model spend |
| [`online-mind2web/`](online-mind2web/) | Online-Mind2Web runs: 60 tasks × 2 trials against open-source browser-use (25 Oct 2026, Claude models), and a 10-task GPT-6 Luna check (18 Nov 2026) | No |

If you rerun any of these, please open an issue with your numbers, whichever way they go.

## Run by Lightpanda's team

On 30 Nov 2026 Lightpanda's team ran the pilotfish open MCP (`@gaiventures/pilotfish-mcp@0.1.73`) against their own
MCP server (Lightpanda 1.1.0-dev) on GAIA Level 1 (53 validation tasks) and AssistantBench (33), in their open
[agent-benchmarks](https://github.com/lightpanda-io/agent-benchmarks) harness: Claude Sonnet 4.6 in Claude Code with the browser MCP as its only tool, 1,800 s
per task, 2 workers, answer-key lookups blocked and benchmark copies filtered out of search results for both. Their
setup and figures are in [their comment on GitHub](https://github.com/lightpanda-io/agent-benchmarks/issues/21#issuecomment-7273018020); the harness has a pilotfish backend
(`--backend pilotfish`), so anyone can run it again. As they posted them:

| As Lightpanda posted it | pilotfish | Lightpanda MCP |
| --- | --- | --- |
| GAIA Level 1 (53 tasks): accuracy | 86.8% | 86.8% |
| GAIA Level 1: cost | $13.8 | $16.8 |
| AssistantBench (33 tasks): strict | 66.7% | 66.7% |
| AssistantBench: soft | 58.2% | 60.8% |
| AssistantBench: turns per task | 51 | 42 |
| AssistantBench: time per task | 420 s | 331 s |
| AssistantBench: cost | $31.0 | $27.3 |

The website shows the same table: [pilotfish.gai.ventures/benchmarks](https://pilotfish.gai.ventures/benchmarks).
