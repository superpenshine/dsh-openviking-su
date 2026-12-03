// Run the plugin's tests. When the DSH packages were extracted next to this
// file (see dsh-openviking-su.md), the test that needs them runs too.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const extracted = join(tmpdir(), "dsh-packages-for-ovsu");
const env = { ...process.env };
if (existsSync(join(extracted, "node_modules", "@deepseek-ai", "dsh-typert-protocol"))) {
  env.OVSU_TYPERT_DIR = extracted;
}
const result = spawnSync(process.execPath, ["--test", ...process.argv.slice(2)], { stdio: "inherit", env });
process.exit(result.status ?? 1);
