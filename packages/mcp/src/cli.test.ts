import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

describe("pilotfish-mcp option errors", () => {
  it.each([
    { args: ["--prot"], problem: /unknown option.*--prot/i },
    { args: ["--port", "--http"], problem: /--port/ },
    { args: ["--http", "--port", "abc"], problem: /--port.*integer/ },
    { args: ["--http", "--port", "65536"], problem: /--port.*65535/ },
  ])("reports $args on one line and exits with code 2", ({ args, problem }) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", timeout: 10_000 });
    expect(status).toBe(2);
    expect(stdout).toBe("");
    expect(stderr).toMatch(/^pilotfish-mcp: [^\r\n]+\n$/);
    expect(stderr).toMatch(problem);
    expect(stderr).not.toMatch(/RangeError|at /);
  });
});
