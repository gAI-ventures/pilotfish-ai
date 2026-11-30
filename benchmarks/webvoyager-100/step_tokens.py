"""Per-step token counts for two browser MCPs, with no model in the loop.

Each page runs the same fixed steps (open, type into a search box, click a link) through pilotfish's open MCP and
Playwright MCP at the same moment, and counts the tokens of every tool response with tiktoken's o200k_base. A
script picks each element by the name it shows on the page, so nothing depends on a model and a run costs $0.

What it measures is what an agent would be sent back after each action. In an agent loop each response stays in the
history, so the running total is what the next model turn re-reads. Tool definitions are counted too, once per arm.

    uv run --with mcp --with tiktoken python step_tokens.py --steps steps.example.json --out results/steps.jsonl
    python step_tokens.py --summary --out results/steps.jsonl      (plain Python: prints the tables)

Steps file: a JSON list of pages, each {"id": ..., "steps": [...]}. A step is one of
    {"do": "navigate", "url": "https://..."}
    {"do": "snapshot"}                  (always calls browser_snapshot)
    {"do": "type", "target": "<the field's label, placeholder or name>", "text": "...", "submit": true}
    {"do": "click", "target": "<the element's text or label>"}
    {"do": "look"}                      (browser_snapshot only if the last reply did not show the page)
    {"do": "whole_page"}                (the whole page in each MCP's format, kept apart from the step totals)
The target is matched against the arm's latest reply. When that reply doesn't show it, the script looks further the
way an agent on that MCP would, and counts the call as a step of its own: pilotfish's browser_find for an element
outside its screen-sized view, Playwright's browser_snapshot when its last reply had no page in it (Playwright MCP
writes the page to a file after navigate and click, and returns a link). A target still not found is recorded as not
found and the page's remaining steps are skipped on that arm.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import shutil
import statistics
import sys
import tempfile
import time
from pathlib import Path

NPX = shutil.which("npx") or "npx"


def arms(pw_version: str, pf_version: str, headed: bool) -> dict[str, dict]:
    pw_args = ["-y", f"@playwright/mcp@{pw_version}", "--isolated"] + ([] if headed else ["--headless"])
    return {
        "pilotfish": {
            "command": NPX,
            "args": ["-y", f"@gaiventures/pilotfish-mcp@{pf_version}"],
            "env": {**os.environ, "PILOTFISH_HEADLESS": "0" if headed else "1"},
        },
        "playwright": {"command": NPX, "args": pw_args, "env": dict(os.environ)},
    }


# ---- token counting -------------------------------------------------------------------------------------------

_enc = None


def tokens(text: str) -> int:
    global _enc
    if _enc is None:
        import tiktoken

        _enc = tiktoken.get_encoding("o200k_base")
    return len(_enc.encode(text, disallowed_special=()))


def result_text(res) -> tuple[str, int]:
    """The text an agent would be sent, plus how many non-text parts (images) came with it."""
    parts, other = [], 0
    for c in res.content or []:
        if getattr(c, "type", "") == "text":
            parts.append(c.text)
        else:
            other += 1
    return "\n".join(parts), other


# ---- finding an element by its name in an arm's own output ---------------------------------------------------

PF_LINE = re.compile(r"\[(f?\d*e\d+)\]<(@?[\w-]+)([^>]*)>(.*)$")
PW_LINE = re.compile(r"^\s*-\s+([\w-]+)(?:\s+\"((?:[^\"\\]|\\.)*)\")?[^\n]*?\[ref=([\w-]+)\]")
PF_ATTR = re.compile(r'(aria-label|placeholder|title|value|name|alt)="([^"]*)"')
FIELD_TAGS = {"input", "textarea", "@textbox", "@searchbox", "@combobox", "select"}
FIELD_SKIP_TYPES = {"hidden", "checkbox", "radio", "submit", "button", "image", "reset", "file"}
PW_FIELD_ROLES = {"textbox", "searchbox", "combobox"}


def has_page(arm: str, output: str) -> bool:
    """Whether a reply shows the page's elements, so an agent could act on it without asking again."""
    return bool(re.search(r"\[f?\d*e\d+\]<" if arm == "pilotfish" else r"\[ref=[\w-]+\]", output))


def _score(name: str, target: str) -> int:
    n, t = " ".join(name.lower().split()), " ".join(target.lower().split())
    if not n or not t:
        return 0
    if n == t:
        return 3
    if n.startswith(t):
        return 2
    return 1 if t in n else 0


def find_ref(arm: str, output: str, target: str, field: bool) -> str | None:
    best, best_score = None, 0
    for line in output.splitlines():
        if arm == "pilotfish":
            m = PF_LINE.search(line)
            if not m:
                continue
            ref, tag, attrs, text = m.groups()
            if field:
                kind = re.search(r'type="([^"]*)"', attrs)
                if tag.lower() not in FIELD_TAGS and "contenteditable" not in attrs:
                    continue
                if kind and kind.group(1).lower() in FIELD_SKIP_TYPES:
                    continue
            names = [text] + [v for _, v in PF_ATTR.findall(attrs)]
        else:
            m = PW_LINE.search(line)
            if not m:
                continue
            role, name, ref = m.groups()
            if field and role not in PW_FIELD_ROLES:
                continue
            names = [name or ""]
        s = max(_score(n, target) for n in names)
        if s > best_score:
            best, best_score = ref, s
            if s == 3:
                break
    return best


# ---- one page on one arm --------------------------------------------------------------------------------------


async def run_page(arm: str, spec: dict, page: dict, save_dir: Path | None = None) -> dict:
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client

    row = {"arm": arm, "page": page["id"], "steps": [], "status": "ok"}
    # each session runs in a scratch folder, so files an MCP writes beside it (Playwright's page dumps) stay out
    work = Path(tempfile.mkdtemp(prefix=f"step-tokens-{arm}-"))
    params = StdioServerParameters(command=spec["command"], args=spec["args"], env=spec["env"], cwd=str(work))
    started = time.time()
    try:
        async with stdio_client(params) as (r, w), ClientSession(r, w) as s:
            init = await s.initialize()
            info = getattr(init, "serverInfo", None) or getattr(init, "server_info", None)
            row["server"] = f"{getattr(info, 'name', '?')} {getattr(info, 'version', '?')}"
            listed = await s.list_tools()
            # the definitions as they go over the wire (camelCase), whatever the SDK calls its fields
            defs, props = [], {}
            for t in listed.tools:
                wire = t.model_dump(by_alias=True, exclude_none=True, mode="json")
                defs.append({k: wire[k] for k in ("name", "description", "inputSchema") if k in wire})
                props[t.name] = set((wire.get("inputSchema") or {}).get("properties", {}))

            def act_args(tool: str, ref: str, target: str) -> dict:
                """An element argument in the tool's own words: `ref` (pilotfish, older Playwright MCP) or
                `target` (Playwright MCP 0.0.8x), plus Playwright's human-readable `element`."""
                p = props.get(tool, set())
                args = {"target" if "target" in p and "ref" not in p else "ref": ref}
                if "element" in p:
                    args["element"] = target
                return args
            row["tool_count"] = len(defs)
            row["tool_def_tokens"] = tokens(json.dumps(defs, ensure_ascii=False))
            last = ""

            async def call(tool: str, args: dict, label: str) -> str:
                t0 = time.time()
                res = await s.call_tool(tool, args)
                text, other = result_text(res)
                if save_dir:
                    n = len(row["steps"]) + 1
                    (save_dir / f"{page['id']}.{arm}.{n:02d}.{tool}.txt").write_text(text, encoding="utf-8")
                row["steps"].append({
                    "step": label, "tool": tool, "args": args, "tokens": tokens(text), "chars": len(text),
                    "non_text_parts": other,
                    "error": bool(getattr(res, "isError", None) or getattr(res, "is_error", None)),
                    "seconds": round(time.time() - t0, 1),
                })
                return text

            for st in page["steps"]:
                do = st["do"]
                if do == "navigate":
                    last = await call("browser_navigate", {"url": st["url"]}, f"navigate {st['url']}")
                elif do == "snapshot":
                    last = await call("browser_snapshot", {}, "snapshot")
                elif do == "whole_page":
                    # like for like, outside the step totals: the whole final page in each MCP's own format
                    # (pilotfish's snapshot shows about three screens unless whole_page is set; Playwright's is whole)
                    args = {"whole_page": True} if "whole_page" in props.get("browser_snapshot", set()) else {}
                    res = await s.call_tool("browser_snapshot", args)
                    text, _ = result_text(res)
                    if save_dir:
                        (save_dir / f"{page['id']}.{arm}.whole_page.txt").write_text(text, encoding="utf-8")
                    row["whole_page_tokens"] = tokens(text)
                elif do == "look":
                    # see the page the last step led to: a snapshot only when that reply did not show it
                    if not has_page(arm, last):
                        last = await call("browser_snapshot", {}, "snapshot (to see the page)")
                elif do in ("click", "type"):
                    field = do == "type"
                    ref = find_ref(arm, last, st["target"], field)
                    if ref is None:
                        # look further the way an agent on that MCP would: pilotfish's find for an element off its
                        # screen-sized view, Playwright's snapshot when its last reply had no page in it (since
                        # 0.0.69 navigate and click write the page to a file and return a link to it)
                        if arm == "pilotfish":
                            more = await call("browser_find", {"query": st["target"]}, f"find '{st['target']}'")
                        else:
                            more = last = await call("browser_snapshot", {}, "snapshot (for refs)")
                        ref = find_ref(arm, more, st["target"], field)
                    if ref is None:
                        row["status"] = f"not found: {st['target']}"
                        break
                    if field:
                        args = {**act_args("browser_type", ref, st["target"]), "text": st["text"]}
                        if st.get("submit"):
                            args["submit"] = True
                        last = await call("browser_type", args, f"type '{st['text']}' into '{st['target']}'")
                    else:
                        args = act_args("browser_click", ref, st["target"])
                        last = await call("browser_click", args, f"click '{st['target']}'")
                    if row["steps"][-1]["error"]:
                        row["status"] = f"tool error: {last[:160]}"
                        break
                else:
                    raise ValueError(f"unknown step {do!r}")
    except Exception as e:  # a failed session is a result, not a crash of the whole run
        while isinstance(e, BaseExceptionGroup) and e.exceptions:
            e = e.exceptions[0]
        row["status"] = f"error: {type(e).__name__}: {e}"[:300]
    shutil.rmtree(work, ignore_errors=True)
    row["seconds"] = round(time.time() - started, 1)
    row["total_tokens"] = sum(x["tokens"] for x in row["steps"])
    return row


# ---- summary --------------------------------------------------------------------------------------------------


def summarize(path: Path) -> None:
    rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    by_page: dict[str, dict[str, dict]] = {}
    for r in rows:
        by_page.setdefault(r["page"], {})[r["arm"]] = r
    arms_seen = sorted({r["arm"] for r in rows})
    for pid, per in by_page.items():
        print(f"\n## {pid}")
        for arm in arms_seen:
            r = per.get(arm)
            if not r:
                continue
            running = 0
            whole = r.get("whole_page_tokens")
            print(f"\n{arm} ({r.get('server', '?')}), status {r['status']}"
                  + (f"; whole final page: {whole:,} tokens" if whole is not None else ""))
            print("| # | step | tool | tokens | running total |")
            print("|---|---|---|---|---|")
            for i, st in enumerate(r["steps"], 1):
                running += st["tokens"]
                print(f"| {i} | {st['step'][:60]} | {st['tool']} | {st['tokens']:,} | {running:,} |")
    print("\n## Totals")
    print("| arm | tool definitions | pages ok | calls | median tokens per call | response tokens, all pages "
          "| whole final pages |")
    print("|---|---|---|---|---|---|---|")
    for arm in arms_seen:
        mine = [r for r in rows if r["arm"] == arm]
        steps = [st["tokens"] for r in mine for st in r["steps"]]
        defs = max((r.get("tool_def_tokens", 0) for r in mine), default=0)
        ok = sum(1 for r in mine if r["status"] == "ok")
        med = int(statistics.median(steps)) if steps else 0
        whole = sum(r.get("whole_page_tokens", 0) for r in mine)
        print(f"| {arm} | {defs:,} | {ok}/{len(mine)} | {len(steps)} | {med:,} | {sum(steps):,} | {whole:,} |")


# ---- main -----------------------------------------------------------------------------------------------------


async def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--steps", default="steps.example.json")
    ap.add_argument("--out", default="results/steps.jsonl")
    ap.add_argument("--arms", default="pilotfish,playwright")
    ap.add_argument("--pages", default="", help="comma-separated page ids to run (default: all in the steps file)")
    ap.add_argument("--pf-version", default=os.environ.get("PF_MCP_VERSION", "latest"))
    ap.add_argument("--pw-version", default="0.0.84", help="the version in the 11 Nov WebVoyager run")
    ap.add_argument("--headed", action="store_true")
    ap.add_argument("--save-text", default="", help="a folder to write every tool response to, one file per step")
    ap.add_argument("--summary", action="store_true", help="print tables from --out and stop")
    a = ap.parse_args()

    out = Path(a.out)
    if a.summary:
        summarize(out)
        return
    pages = json.loads(Path(a.steps).read_text(encoding="utf-8-sig"))
    if a.pages:
        keep = {p.strip() for p in a.pages.split(",")}
        pages = [p for p in pages if p["id"] in keep]
    specs = arms(a.pw_version, a.pf_version, a.headed)
    chosen = [x.strip() for x in a.arms.split(",") if x.strip()]
    out.parent.mkdir(parents=True, exist_ok=True)
    save_dir = Path(a.save_text) if a.save_text else None
    if save_dir:
        save_dir.mkdir(parents=True, exist_ok=True)
    with out.open("a", encoding="utf-8") as f:
        for page in pages:
            # both arms open the page at the same moment, so they see the same live content
            results = await asyncio.gather(*(run_page(arm, specs[arm], page, save_dir) for arm in chosen))
            for r in results:
                r["at"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
                f.write(json.dumps(r, ensure_ascii=False) + "\n")
                f.flush()
                print(f"{page['id']:<16} {r['arm']:<10} {r['status'][:40]:<40} {len(r['steps'])} steps "
                      f"{r['total_tokens']:>8,} tokens {r['seconds']:>6}s", file=sys.stderr)
    summarize(out)


if __name__ == "__main__":
    asyncio.run(main())
