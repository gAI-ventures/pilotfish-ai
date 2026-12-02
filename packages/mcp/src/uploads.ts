// browser_upload's files: only what sits in the folder PILOTFISH_UPLOAD_DIR names, chosen by name. The client's model
// never gives a path: a name is looked up in the folder's listing, so "../x", "/etc/passwd" or "sub/a.pdf" are never
// files it can send. Only regular files directly in the folder are listed (no subfolders, no dotfiles, no symlinks,
// which could point anywhere), and each one's real path is checked to be inside the folder.

import { readdirSync, realpathSync, statSync, type Dirent } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

/** At most this many files are offered (a refusal names them all to the model). */
export const MAX_UPLOADS = 100;

/** Whether `path` is inside `dir` (both real paths). */
const inside = (dir: string, path: string): boolean => {
  const r = relative(dir, path);
  return !!r && !r.startsWith("..") && !isAbsolute(r);
};

/** The files that may be uploaded: name → real absolute path, sorted by name. A folder that cannot be read has none. */
export function listUploads(dir: string): Record<string, string> {
  let real: string;
  let entries: Dirent[];
  try {
    real = realpathSync(dir);
    entries = readdirSync(real, { withFileTypes: true });
  } catch {
    return {};
  }
  const out: Record<string, string> = {};
  let count = 0;
  for (const e of entries.filter((e) => e.isFile() && !e.name.startsWith(".")).sort((a, b) => a.name.localeCompare(b.name))) {
    if (count >= MAX_UPLOADS) break;
    try {
      const path = realpathSync(join(real, e.name));
      if (inside(real, path) && statSync(path).isFile()) {
        out[e.name] = path;
        count++;
      }
    } catch {
      /* gone or unreadable: not offered */
    }
  }
  return out;
}

/** Whether a name could ever be a file of the folder's: no separator, no NUL, not "." or "..". */
export const plainName = (n: string): boolean => !!n && !/[/\\\0]/.test(n) && n !== "." && n !== "..";

/** The names asked for that are not files of the folder (a path, or a name it does not hold). */
export function unknownNames(names: string[], available: Record<string, string>): string[] {
  return names.filter((n) => !plainName(n) || !Object.hasOwn(available, n));
}
