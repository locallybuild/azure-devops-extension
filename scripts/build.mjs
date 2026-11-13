// Bundles each task's code into tasks/<task>/index.js. azure-pipelines-task-lib
// stays external: it loads its own resource files from disk, so it's
// installed into each task by scripts/package.mjs instead.
import { build } from "esbuild";

import { tasks } from "./tasks.mjs";

for (const [task, entry] of Object.entries(tasks)) {
  await build({
    entryPoints: [entry],
    outfile: `tasks/${task}/index.js`,
    bundle: true,
    platform: "node",
    target: "node20",
    format: "cjs",
    external: ["azure-pipelines-task-lib"],
    logLevel: "info",
  });
}
