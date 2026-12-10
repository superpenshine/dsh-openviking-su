import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Current file format version, written into every saved list. */
const VERSION = 2;
/**
 * Normalise a server address for storing.
 *
 * One spelling of an address: no surrounding whitespace, no trailing slash. It
 * is compared against request URLs and handed to a proxy, and a trailing slash
 * would make `http://h:1` and `http://h:1/` two different servers.
 *
 * @param value - the address as typed.
 * @returns the address, or null when nothing is left (which means "follow dmp").
 */
function normalizeBaseUrl(value) {
  if (typeof value !== "string") return null;
  return value.trim().replace(/\/+$/, "") || null;
}

/**
 * Read and write the token list, and the server address the tokens belong to.
 *
 * Both live in one file that is always written whole, through a temporary file
 * in the same directory followed by a rename, so a crash never leaves a half
 * list — and neither edit can lose the other.
 *
 * The address is null until the user chooses one; null means "wherever dmp is
 * configured to talk to" (its ovcli.conf), which is not a fixed address: dmp's
 * may change, and this follows it.
 *
 * @param filePath - absolute path of the JSON file.
 * @returns the store.
 */
export function createTokenStore(filePath) {
  /**
   * Read the whole file.
   *
   * A missing file is an empty list following dmp. A file that is not valid
   * JSON is moved aside as `<name>.bak-<timestamp>` so the user can recover
   * it. A file from before addresses were stored has none, which reads as
   * "follow dmp".
   *
   * @returns `{ baseUrl, tokens }`.
   */
  const read = () => {
    let text;
    try {
      text = readFileSync(filePath, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return { baseUrl: null, tokens: [] };
      throw error;
    }
    try {
      const parsed = JSON.parse(text);
      return {
        baseUrl: normalizeBaseUrl(parsed?.baseUrl),
        tokens: Array.isArray(parsed?.tokens) ? parsed.tokens : [],
      };
    } catch {
      renameSync(filePath, `${filePath}.bak-${Date.now()}`);
      return { baseUrl: null, tokens: [] };
    }
  };

  /** Write the whole file. */
  const write = (state) => {
    mkdirSync(dirname(filePath), { recursive: true });
    const temporary = `${filePath}.tmp-${process.pid}`;
    writeFileSync(temporary, JSON.stringify({ version: VERSION, baseUrl: state.baseUrl, tokens: state.tokens }, null, 2));
    renameSync(temporary, filePath);
  };

  /** Change the file through `change`, which answers the part of it to replace. */
  const update = (change) => {
    const state = read();
    const next = change(state);
    write({ ...state, ...next });
    return next;
  };

  return {
    /** @returns the stored server address, or null to follow dmp's. */
    baseUrl() {
      return read().baseUrl;
    },

    /**
     * Choose the server the tokens belong to.
     *
     * @param value - the address, or null to follow dmp's.
     * @returns the address as stored.
     */
    setBaseUrl(value) {
      const baseUrl = normalizeBaseUrl(value);
      update(() => ({ baseUrl }));
      return baseUrl;
    },

    /** @returns the stored records. */
    all() {
      return read().tokens;
    },

    /** @returns the stored records. (The name `load` is kept for older callers.) */
    load() {
      return this.all();
    },

    /**
     * Replace the whole list.
     *
     * @param tokens - records to persist.
     * @returns the persisted records.
     */
    save(tokens) {
      update(() => ({ tokens }));
      return tokens;
    },

    /**
     * Look one record up.
     *
     * @param id - stable record id.
     * @returns the record, or undefined.
     */
    get(id) {
      return this.all().find((record) => record.id === id);
    },

    /**
     * Insert a record or replace the one with the same id, keeping its position.
     *
     * @param record - the record to persist.
     * @returns the persisted record.
     */
    upsert(record) {
      update(({ tokens }) => {
        const next = [...tokens];
        const index = next.findIndex((entry) => entry.id === record.id);
        if (index === -1) next.push(record);
        else next[index] = record;
        return { tokens: next };
      });
      return record;
    },

    /**
     * Remove a record. Removing an unknown id does nothing.
     *
     * @param id - stable record id.
     */
    remove(id) {
      update(({ tokens }) => ({ tokens: tokens.filter((record) => record.id !== id) }));
    },

    /**
     * Replace every record at once, in one write.
     *
     * The re-identification that follows an address change settles each token
     * with the identity the new server reported (or with none). Writing them
     * one by one would leave a reader between writes seeing a mix of the old
     * identities and the new, under an address that is already the new one.
     *
     * @param records - the records to persist, in order.
     * @returns the persisted records.
     */
    replaceAll(records) {
      return this.save([...records]);
    },
  };
}
