// The SaveLocallySnapshot task: takes a snapshot of everything in Locally
// with `locally snapshot save`, and optionally uploads it as a pipeline
// artifact and/or shares it with a Locally Team - the same job as the
// github-action-snapshots GitHub Action's save.
//
// It needs no credential of its own: `locally ci` cached SetupLocally's
// sign-in in the working directory.

import path from "node:path";

import { checkSnapshotName, cliPath, Paths, SnapshotAgent, snapshotEnv, snapshotsDir } from "./shared/snapshots";

export interface SnapshotSaveAgent extends SnapshotAgent {
  // setOutput sets an output variable, for later steps to read as
  // $(<step name>.<name>).
  setOutput(name: string, value: string): void;
  // uploadArtifact uploads the file at path as the artifact called name.
  uploadArtifact(name: string, path: string): void;
  exists(path: string): boolean;
}

export interface Upload {
  artifact: boolean;
  team: boolean;
}

// parseUpload reads a comma- or newline-separated list of where to upload a
// snapshot to: any of none, artifact and team.
export function parseUpload(raw: string): Upload {
  const upload: Upload = { artifact: false, team: false };
  for (const entry of raw.split(/[,\n]/).map((e) => e.trim())) {
    switch (entry) {
      case "":
      case "none":
        break;
      case "artifact":
        upload.artifact = true;
        break;
      case "team":
        upload.team = true;
        break;
      default:
        throw new Error(`upload must be any of: none, artifact, team (got '${entry}')`);
    }
  }
  return upload;
}

export async function runSnapshotSave(agent: SnapshotSaveAgent, paths: Paths, platform: string = process.platform): Promise<void> {
  const name = agent.input("name").trim();
  if (!name) {
    throw new Error("name is required: the name to save the snapshot under");
  }
  checkSnapshotName(name);
  const upload = parseUpload(agent.input("upload"));
  const artifactName = agent.input("artifactName").trim() || `locally-snapshot-${name}`;
  const team = agent.input("team").trim();
  if (team && !upload.team) {
    throw new Error("team only applies when upload includes team");
  }
  const description = agent.input("description").trim();
  const timeout = agent.input("timeout").trim();
  const { env, encrypted } = snapshotEnv(agent);
  const cli = cliPath(agent);

  const args = ["snapshot", "save", "--name", name];
  if (description) args.push("--description", description);
  if (timeout) args.push("--timeout", timeout);
  if (encrypted) args.push("--passphrase");
  await agent.exec(cli, args, { env });

  const file = path.join(snapshotsDir(platform, paths), `${name}.locallysnap`);
  if (!agent.exists(file)) {
    throw new Error(`the snapshot was saved, but isn't at ${file}`);
  }
  agent.setOutput("snapshotName", name);
  agent.setOutput("snapshotPath", file);

  if (upload.artifact) {
    agent.info(`Uploading the snapshot as the artifact ${artifactName}`);
    agent.uploadArtifact(artifactName, file);
    agent.setOutput("artifactName", artifactName);
  }

  if (upload.team) {
    const shareArgs = ["snapshot", "share", name];
    if (team) shareArgs.push("--team", team);
    await agent.exec(cli, shareArgs, { env });
  }
}
