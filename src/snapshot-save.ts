import { existsSync } from "node:fs";
import { homedir } from "node:os";

import * as tl from "azure-pipelines-task-lib/task";

import { common, report, run } from "./agent";
import { runSnapshotSave } from "./snapshot-save-flow";

report(
  runSnapshotSave(
    {
      ...common,
      setSecret: (value) => tl.setSecret(value),
      setOutput: (name, value) => tl.setVariable(name, value, false, true),
      exec: (tool, args, options) => run(tool, args, { env: options?.env }),
      // Each artifact gets a container folder of its own: artifacts that
      // share one share its files.
      uploadArtifact: (name, path) => tl.uploadArtifact(name, path, name),
      exists: (path) => existsSync(path),
    },
    { home: homedir(), localAppData: process.env.LOCALAPPDATA },
  ),
);
