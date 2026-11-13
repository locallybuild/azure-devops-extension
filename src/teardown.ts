import { existsSync } from "node:fs";

import * as tl from "azure-pipelines-task-lib/task";

import { common, report, run } from "./agent";
import { runTeardown } from "./teardown-flow";

report(
  runTeardown({
    ...common,
    exec: (tool, args) => run(tool, args, { ignoreReturnCode: true }),
    uploadArtifact: (name, path) => tl.uploadArtifact("locally", path, name),
    exists: (path) => existsSync(path),
  }),
);
