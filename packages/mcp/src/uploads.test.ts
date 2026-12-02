// browser_upload's folder (no browser): only regular files directly in it are offered, by name; a path, "..", a
// subfolder, a dotfile, a symlink (even one to a file inside) and a name the folder does not hold are never files.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listUploads, MAX_UPLOADS, plainName, unknownNames } from "./uploads.js";

describe("upload folder", () => {
  let root: string;
  let dir: string;
  /** Windows makes symlinks only with developer mode or admin rights: those cases run where they can be made. */
  let links = true;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "pf-uploads-")));
    dir = join(root, "uploads");
    mkdirSync(join(dir, "sub"), { recursive: true });
    writeFileSync(join(dir, "resume.pdf"), "%PDF-1.4");
    writeFileSync(join(dir, "cover letter.txt"), "Dear team");
    writeFileSync(join(dir, ".DS_Store"), "x");
    writeFileSync(join(dir, "sub", "deep.pdf"), "x");
    writeFileSync(join(root, "secret.txt"), "outside");
    try {
      symlinkSync(join(root, "secret.txt"), join(dir, "link-out.txt"));
      symlinkSync(join(dir, "resume.pdf"), join(dir, "link-in.pdf"));
    } catch {
      links = false;
    }
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("lists only regular files directly in it, sorted, with their real paths (no subfolder, dotfile or symlink)", () => {
    expect(listUploads(dir)).toEqual({ "cover letter.txt": join(dir, "cover letter.txt"), "resume.pdf": join(dir, "resume.pdf") });
  });

  it("a folder that cannot be read offers nothing", () => {
    expect(listUploads(join(root, "gone"))).toEqual({});
  });

  it("refuses paths and names the folder does not hold; accepts its own names", () => {
    const available = listUploads(dir);
    expect(unknownNames(["resume.pdf", "cover letter.txt"], available)).toEqual([]);
    const bad = ["../secret.txt", "/etc/passwd", "C:\\Windows\\win.ini", "sub/deep.pdf", "sub", "..", ".", ".DS_Store", "nope.pdf", "resume.pdf\0", "..\\secret.txt", "toString", "__proto__", "constructor"];
    if (links) bad.push("link-out.txt", "link-in.pdf");
    expect(unknownNames(bad, available)).toEqual(bad);
    for (const n of ["../x", "a/b", "a\\b", "..", ".", ""]) expect(plainName(n)).toBe(false);
    expect(plainName("resume.pdf")).toBe(true);
    expect(plainName("cover letter.txt")).toBe(true);
  });

  it(`offers at most ${MAX_UPLOADS} files`, () => {
    const many = join(root, "many");
    mkdirSync(many);
    for (let i = 0; i < MAX_UPLOADS + 5; i++) writeFileSync(join(many, `f${String(i).padStart(3, "0")}.txt`), "x");
    const listed = Object.keys(listUploads(many));
    expect(listed).toHaveLength(MAX_UPLOADS);
    expect(listed[0]).toBe("f000.txt");
  });
});
