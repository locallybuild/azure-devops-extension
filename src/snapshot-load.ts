import { readdirSync, statSync } from "node:fs";
import path from "node:path";

import * as tl from "azure-pipelines-task-lib/task";

import { common, report, run } from "./agent";
import { runSnapshotLoad } from "./snapshot-load-flow";

report(
  runSnapshotLoad({
    ...common,
    setSecret: (value) => tl.setSecret(value),
    exec: (tool, args, options) => run(tool, args, { env: options?.env }),
    run: (tool, args, options) => run(tool, args, { env: options?.env, ignoreReturnCode: true }),
    isDirectory: (p) => statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false,
    findSnapshots: (dir) =>
      readdirSync(dir, { recursive: true, encoding: "utf8" })
        .filter((entry) => entry.endsWith(".locallysnap"))
        .map((entry) => path.join(dir, entry))
        .sort(),
  }),
);
