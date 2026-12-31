#!/usr/bin/env node
// The token scoreboard: what each page of the reef costs an agent, in characters of tool output (docs/SCOREBOARD.md).
//   node scripts/scoreboard.mjs <costs.json>            compare with reef/scoreboard.json; fails when a page costs more
//   node scripts/scoreboard.mjs <costs.json> --update   accept the new numbers and rewrite both files, and the README's pictures
// <costs.json> is what the reef's browser test writes with PILOTFISH_SCOREBOARD set (npm run reef).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Growth a page may show before the check fails: 2%, plus 200 characters (about 50 tokens). The fixed part is there
 * because a read can land just before or just after a page redraws, depending on the machine.
 */
export const SLACK = { share: 0.02, chars: 200 };

export function compare(before, now, slack = SLACK) {
  const worse = [], better = [], added = [];
  for (const [slug, c] of Object.entries(now)) {
    const b = before[slug];
    if (!b) added.push(slug);
    else if (c.calls > b.calls || c.chars > b.chars * (1 + slack.share) + slack.chars) worse.push(slug);
    else if (c.calls < b.calls || c.chars < b.chars * (1 - slack.share) - slack.chars) better.push(slug);
  }
  return { worse, better, added, gone: Object.keys(before).filter((s) => !now[s]) };
}

export function table(now) {
  const rows = Object.entries(now).sort(([a], [b]) => a.localeCompare(b));
  const sum = (k) => rows.reduce((n, [, c]) => n + c[k], 0);
  return [
    "| Page | Calls | Characters | Tokens, about |",
    "| --- | ---: | ---: | ---: |",
    ...rows.map(([s, c]) => `| [${s}](../reef/${s}/) | ${c.calls} | ${c.chars.toLocaleString("en-US")} | ${Math.round(c.chars / 4).toLocaleString("en-US")} |`),
    `| **All** | **${sum("calls")}** | **${sum("chars").toLocaleString("en-US")}** | **${Math.round(sum("chars") / 4).toLocaleString("en-US")}** |`,
  ].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const file = join(root, "reef/scoreboard.json"), doc = join(root, "docs/SCOREBOARD.md");
  if (!process.argv[2]) throw new Error("Usage: node scripts/scoreboard.mjs <costs.json> [--update]");
  const now = JSON.parse(readFileSync(process.argv[2], "utf8"));
  if (!Object.keys(now).length) throw new Error("No costs in that file: did the reef's browser test run?");
  if (process.argv.includes("--update")) {
    const sorted = Object.fromEntries(Object.entries(now).sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync(file, `${JSON.stringify(sorted, null, 2)}\n`);
    const text = readFileSync(doc, "utf8");
    writeFileSync(doc, text.replace(/<!-- scoreboard -->[\s\S]*<!-- \/scoreboard -->/, () => `<!-- scoreboard -->\n${table(sorted)}\n<!-- /scoreboard -->`));
    console.log("Updated reef/scoreboard.json and docs/SCOREBOARD.md");
  } else {
    const before = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    const r = compare(before, now);
    console.log(table(now));
    for (const s of r.better) console.log(`Cheaper: ${s} ${before[s].chars} -> ${now[s].chars} characters, ${before[s].calls} -> ${now[s].calls} calls`);
    for (const s of r.worse) console.error(`Dearer: ${s} ${before[s].chars} -> ${now[s].chars} characters, ${before[s].calls} -> ${now[s].calls} calls`);
    if (r.added.length || r.gone.length) console.error(`Not in step with reef/scoreboard.json (new: ${r.added.join(", ") || "none"}; gone: ${r.gone.join(", ") || "none"}).`);
    if (r.worse.length || r.added.length || r.gone.length) {
      console.error("If that is intended, run `npm run reef:update` and say why in the pull request.");
      process.exit(1);
    }
  }
}
