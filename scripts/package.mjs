// Installs each task's runtime dependency into it, and packages the
// extension into out/ as a .vsix.
import { execFileSync } from "node:child_process";

import { tasks } from "./tasks.mjs";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

// `npm ci` installs exactly what each task's package-lock.json pins, so what
// ships is what was reviewed; nothing a task needs has an install script, so
// none are run.
for (const task of Object.keys(tasks)) {
  execFileSync(npm, ["ci", "--omit=dev", "--ignore-scripts", "--no-fund", "--no-audit"], { cwd: `tasks/${task}`, stdio: "inherit" });
}

execFileSync(npx, ["tfx", "extension", "create", "--manifest-globs", "vss-extension.json", "--output-path", "out/"], { stdio: "inherit" });
