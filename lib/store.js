import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** File format version written into every saved list. */
const VERSION = 1;

/**
 * Read and write the token list. Every write goes through a temporary file in
 * the same directory followed by a rename, so a crash never leaves a half list.
 *
 * @param filePath - absolute path of the JSON file.
 * @returns the store.
 */
export function createTokenStore(filePath) {
  const write = (tokens) => {
    mkdirSync(dirname(filePath), { recursive: true });
    const temporary = `${filePath}.tmp-${process.pid}`;
    writeFileSync(temporary, JSON.stringify({ version: VERSION, tokens }, null, 2));
    renameSync(temporary, filePath);
  };

  return {
    /**
     * Read the list. A missing file is an empty list; a file that is not valid
     * JSON is moved aside as `<name>.bak-<timestamp>` so the user can recover it.
     *
     * @returns the stored records.
     */
    load() {
      let text;
      try {
        text = readFileSync(filePath, "utf8");
      } catch (error) {
        if (error.code === "ENOENT") return [];
        throw error;
      }
      try {
        const parsed = JSON.parse(text);
        return Array.isArray(parsed?.tokens) ? parsed.tokens : [];
      } catch {
        renameSync(filePath, `${filePath}.bak-${Date.now()}`);
        return [];
      }
    },

    /**
     * Replace the whole list.
     *
     * @param tokens - records to persist.
     * @returns the persisted records.
     */
    save(tokens) {
      write(tokens);
      return tokens;
    },

    /** @returns the stored records. */
    all() {
      return this.load();
    },

    /**
     * Look one record up.
     *
     * @param id - stable record id.
     * @returns the record, or undefined.
     */
    get(id) {
      return this.load().find((record) => record.id === id);
    },

    /**
     * Insert a record or replace the one with the same id, keeping its position.
     *
     * @param record - the record to persist.
     * @returns the persisted record.
     */
    upsert(record) {
      const tokens = this.load();
      const index = tokens.findIndex((entry) => entry.id === record.id);
      if (index === -1) tokens.push(record);
      else tokens[index] = record;
      write(tokens);
      return record;
    },

    /**
     * Remove a record. Removing an unknown id does nothing.
     *
     * @param id - stable record id.
     */
    remove(id) {
      write(this.load().filter((record) => record.id !== id));
    },
  };
}
