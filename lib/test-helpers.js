import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A temporary directory that exists only for one test.
 *
 * Tests used to leave their directories behind in the system temp folder; this
 * removes each one when its test ends, however the test ends.
 *
 * @param t - the test context of the test that owns the directory.
 * @param prefix - name prefix, so leftovers are recognisable.
 * @returns the directory path.
 */
export function tempDirFor(t, prefix = "ovsu-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => removeTree(dir));
  return dir;
}

/**
 * Delete a directory tree without following links out of it.
 *
 * A junction inside may point at the repository, so links are unlinked first
 * and never traversed.
 *
 * @param dir - the directory to remove.
 */
export function removeTree(dir) {
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return; // already gone
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      try { rmSync(path, { force: true }); } catch { /* already gone */ }
    }
  }
  rmSync(dir, { recursive: true, force: true });
}
