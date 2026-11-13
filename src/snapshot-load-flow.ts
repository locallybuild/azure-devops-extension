// The LoadLocallySnapshot task: replaces everything in Locally with a
// snapshot, using `locally snapshot load`. The snapshot is one on the agent
// (by name, by path, or the one in a folder a pipeline artifact was
// downloaded to) or one shared with a Locally Team.
//
// It needs no credential of its own: `locally ci` cached SetupLocally's
// sign-in in the working directory.

import { checkSnapshotName, cliPath, printable, runSuffix, SnapshotAgent, snapshotEnv } from "./shared/snapshots";

export interface SnapshotLoadAgent extends SnapshotAgent {
  // run runs tool with args (no shell) and returns its exit code without
  // failing on a non-zero one.
  run(tool: string, args: string[], options?: { env?: Record<string, string> }): Promise<{ code: number }>;
  isDirectory(path: string): boolean;
  // findSnapshots returns the .locallysnap files in dir, at any depth.
  findSnapshots(dir: string): string[];
}

export async function runSnapshotLoad(agent: SnapshotLoadAgent): Promise<void> {
  const snapshot = agent.input("snapshot").trim();
  if (!snapshot) {
    throw new Error("snapshot is required: the name of a snapshot, or the path of a .locallysnap file or of a folder holding one");
  }
  const source = agent.input("source").trim() || "local";
  if (source !== "local" && source !== "team") {
    throw new Error(`source must be one of: local, team (got '${source}')`);
  }
  const team = agent.input("team").trim();
  if (team && source !== "team") {
    throw new Error("team only applies when source=team");
  }
  const timeout = agent.input("timeout").trim();
  const { env } = snapshotEnv(agent);
  const cli = cliPath(agent);

  const load = async (ref: string) => {
    const args = ["snapshot", "load", ref];
    if (timeout) args.push("--timeout", timeout);
    await agent.exec(cli, args, { env });
  };

  if (source === "local") {
    await load(localSnapshot(agent, snapshot));
    return;
  }

  // Downloaded under a name of its own, so that it can't clash with (or
  // replace) a snapshot that's already on the agent, then removed again.
  checkSnapshotName(snapshot);
  const ref = `ado-load-${runSuffix(agent)}-${(agent.variable("System.JobId") ?? "job").slice(0, 8)}`;
  const downloadArgs = ["snapshot", "download", snapshot, "--as", ref];
  if (team) downloadArgs.push("--team", team);
  await agent.exec(cli, downloadArgs, { env });
  try {
    await load(ref);
  } finally {
    if ((await agent.run(cli, ["snapshot", "delete", ref], { env })).code !== 0) {
      agent.warning(`failed to remove the downloaded snapshot '${ref}'`);
    }
  }
}

// localSnapshot is what to hand `locally snapshot load`: the name or path as
// given, or the one snapshot in a folder - which is what downloading a
// pipeline artifact leaves.
function localSnapshot(agent: SnapshotLoadAgent, snapshot: string): string {
  // It's handed to the CLI as an argument, which would read it as a flag.
  if (snapshot.startsWith("-")) {
    throw new Error(`snapshot can't start with '-' (got '${snapshot}'): for a file of that name, give its path, e.g. ./${snapshot}`);
  }
  if (!agent.isDirectory(snapshot)) {
    return snapshot;
  }
  const found = agent.findSnapshots(snapshot);
  if (found.length === 0) {
    throw new Error(`there's no .locallysnap file in ${snapshot}`);
  }
  if (found.length > 1) {
    throw new Error(`there are ${found.length} .locallysnap files in ${snapshot}: give the path of the one to load (${found.map(printable).join(", ")})`);
  }
  agent.info(`Loading ${printable(found[0])}`);
  return found[0];
}
