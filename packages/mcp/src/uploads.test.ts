// browser_upload's folder (no browser): only regular files directly in it are offered, by name; a path, "..", a
// subfolder, a dotfile, a symlink (even one to a file inside) and a name the folder does not hold are never files.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listUploads, plainName, unknownNames } from "./uploads.js";

describe("upload folder", () => {
  let root: string;
  let dir: string;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "pf-uploads-")));
    dir = join(root, "uploads");
    mkdirSync(join(dir, "sub"), { recursive: true });
    writeFileSync(join(dir, "resume.pdf"), "%PDF-1.4");
    writeFileSync(join(dir, "cover letter.txt"), "Dear team");
    writeFileSync(join(dir, ".DS_Store"), "x");
    writeFileSync(join(dir, "sub", "deep.pdf"), "x");
    writeFileSync(join(root, "secret.txt"), "outside");
    symlinkSync(join(root, "secret.txt"), join(dir, "link-out.txt"));
    symlinkSync(join(dir, "resume.pdf"), join(dir, "link-in.pdf"));
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("lists only regular files directly in it, sorted, with their real paths", () => {
    expect(listUploads(dir)).toEqual({ "cover letter.txt": join(dir, "cover letter.txt"), "resume.pdf": join(dir, "resume.pdf") });
  });

  it("a folder that cannot be read offers nothing", () => {
    expect(listUploads(join(root, "gone"))).toEqual({});
  });

  it("refuses paths and names the folder does not hold; accepts its own names", () => {
    const available = listUploads(dir);
    expect(unknownNames(["resume.pdf", "cover letter.txt"], available)).toEqual([]);
    const bad = ["../secret.txt", "/etc/passwd", "sub/deep.pdf", "sub", "..", ".", "link-out.txt", ".DS_Store", "nope.pdf", "resume.pdf\0", "..\\secret.txt", "toString", "__proto__"];
    expect(unknownNames(bad, available)).toEqual(bad);
    for (const n of ["../x", "a/b", "a\\b", "..", "."]) expect(plainName(n)).toBe(false);
    expect(plainName("resume.pdf")).toBe(true);
  });
});
