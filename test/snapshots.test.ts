import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { checkSnapshotName, snapshotsDir } from "../src/shared/snapshots";
import { SnapshotLoadAgent, runSnapshotLoad } from "../src/snapshot-load-flow";
import { SnapshotSaveAgent, parseUpload, runSnapshotSave } from "../src/snapshot-save-flow";

const cli = "/agent/_temp/locally-cli/locally";
const paths = { home: "/home/vsts", localAppData: "C:\\Users\\vsts\\AppData\\Local" };
const linuxDir = path.join("/home/vsts", ".config", "locally", "snapshots");

class FakeAgent implements SnapshotSaveAgent, SnapshotLoadAgent {
  inputs: Record<string, string> = {};
  variables: Record<string, string> = {
    LOCALLY_CLI_PATH: cli,
    "Build.BuildId": "42",
    "System.JobAttempt": "2",
    "System.JobId": "0f1e2d3c-aaaa-bbbb-cccc-000000000000",
  };
  secrets: string[] = [];
  execs: { line: string; env?: Record<string, string> }[] = [];
  failing = new Set<string>();
  outputs: Record<string, string> = {};
  uploads: { name: string; path: string }[] = [];
  logs: string[] = [];
  // What `locally snapshot save` leaves behind. Joined as the task joins it,
  // so that it's the same path on a Windows agent.
  files = new Set<string>();
  directories: Record<string, string[]> = {};

  input(name: string): string {
    return this.inputs[name] ?? "";
  }
  variable(name: string): string | undefined {
    return this.variables[name];
  }
  setSecret(value: string): void {
    this.secrets.push(value);
  }
  setOutput(name: string, value: string): void {
    this.outputs[name] = value;
  }
  async exec(tool: string, args: string[], options: { env?: Record<string, string> } = {}): Promise<unknown> {
    const line = [tool, ...args].join(" ");
    this.execs.push({ line, env: options.env });
    if (this.failing.has(line)) {
      throw new Error(`${line} failed`);
    }
    return { code: 0 };
  }
  async run(tool: string, args: string[], options: { env?: Record<string, string> } = {}): Promise<{ code: number }> {
    const line = [tool, ...args].join(" ");
    this.execs.push({ line, env: options.env });
    return { code: this.failing.has(line) ? 1 : 0 };
  }
  uploadArtifact(name: string, path: string): void {
    this.uploads.push({ name, path });
  }
  exists(path: string): boolean {
    return this.files.has(path);
  }
  isDirectory(path: string): boolean {
    return path in this.directories;
  }
  findSnapshots(dir: string): string[] {
    return this.directories[dir] ?? [];
  }
  info(message: string): void {
    this.logs.push(message);
  }
  warning(message: string): void {
    this.logs.push(`warning: ${message}`);
  }

  lines(): string[] {
    return this.execs.map((e) => e.line);
  }
}

function saving(name: string, inputs: Record<string, string> = {}): FakeAgent {
  const agent = new FakeAgent();
  agent.inputs = inputs;
  agent.files.add(path.join(linuxDir, `${name}.locallysnap`));
  return agent;
}

test("snapshot names follow the CLI's rules", () => {
  for (const name of ["before", "ci-42-1", "v1.2_3", "a".repeat(100)]) {
    checkSnapshotName(name);
  }
  for (const name of ["", "-before", ".hidden", "has space", "a/b", "a".repeat(101)]) {
    assert.throws(() => checkSnapshotName(name), /isn't a valid snapshot name/, name);
  }
});

test("the snapshots folder is in Locally's config directory", () => {
  assert.equal(snapshotsDir("linux", paths), linuxDir);
  assert.equal(snapshotsDir("darwin", paths), linuxDir);
  assert.equal(snapshotsDir("win32", paths), path.join(paths.localAppData, "locally", "snapshots"));
  assert.throws(() => snapshotsDir("win32", { home: "C:\\Users\\vsts" }), /LOCALAPPDATA isn't set/);
});

test("upload takes a comma- or newline-separated list", () => {
  assert.deepEqual(parseUpload(""), { artifact: false, team: false });
  assert.deepEqual(parseUpload("none"), { artifact: false, team: false });
  assert.deepEqual(parseUpload("artifact"), { artifact: true, team: false });
  assert.deepEqual(parseUpload(" artifact , team "), { artifact: true, team: true });
  assert.deepEqual(parseUpload("artifact\nteam\n"), { artifact: true, team: true });
  assert.throws(() => parseUpload("artifact,s3"), /upload must be any of: none, artifact, team \(got 's3'\)/);
});

test("save saves the snapshot under its name, and reports where it is", async () => {
  const agent = saving("before", { name: "before" });
  await runSnapshotSave(agent, paths, "linux");

  assert.deepEqual(agent.lines(), [`${cli} snapshot save --name before`]);
  assert.deepEqual(agent.outputs, { snapshotName: "before", snapshotPath: path.join(linuxDir, "before.locallysnap") });
  assert.deepEqual(agent.uploads, []);
});

test("save passes the description and timeout on", async () => {
  const agent = saving("before", { name: "before", description: "before the tests", timeout: "5m" });
  await runSnapshotSave(agent, paths, "linux");
  assert.deepEqual(agent.lines(), [`${cli} snapshot save --name before --description before the tests --timeout 5m`]);
});

// The CLI reads the passphrase from its environment, so that it's never on a
// command line.
test("save encrypts with a passphrase, given through the environment", async () => {
  const agent = saving("before", { name: "before", passphrase: "hunter2" });
  await runSnapshotSave(agent, paths, "linux");

  assert.deepEqual(agent.lines(), [`${cli} snapshot save --name before --passphrase`]);
  assert.equal(agent.execs[0].env?.LOCALLY_SNAPSHOT_PASSPHRASE, "hunter2");
  assert.deepEqual(agent.secrets, ["hunter2"]);
  assert.ok(!agent.lines().join(" ").includes("hunter2"));
});

test("save uploads the snapshot as an artifact", async () => {
  const agent = saving("deployed", { name: "deployed", upload: "artifact" });
  await runSnapshotSave(agent, paths, "linux");

  const file = path.join(linuxDir, "deployed.locallysnap");
  assert.deepEqual(agent.uploads, [{ name: "locally-snapshot-deployed", path: file }]);
  assert.equal(agent.outputs.artifactName, "locally-snapshot-deployed");
});

test("save uploads under the artifact name it's given", async () => {
  const agent = saving("deployed", { name: "deployed", upload: "artifact", artifactName: "baseline" });
  await runSnapshotSave(agent, paths, "linux");
  assert.deepEqual(agent.uploads.map((u) => u.name), ["baseline"]);
});

test("save shares the snapshot with a team", async () => {
  const agent = saving("deployed", { name: "deployed", upload: "artifact, team", team: "Platform" });
  await runSnapshotSave(agent, paths, "linux");

  assert.deepEqual(agent.lines(), [`${cli} snapshot save --name deployed`, `${cli} snapshot share deployed --team Platform`]);
  assert.equal(agent.uploads.length, 1);
});

test("save leaves the team to the CLI when there's only one", async () => {
  const agent = saving("deployed", { name: "deployed", upload: "team" });
  await runSnapshotSave(agent, paths, "linux");
  assert.deepEqual(agent.lines()[1], `${cli} snapshot share deployed`);
});

test("save looks in LOCALAPPDATA on Windows", async () => {
  const agent = new FakeAgent();
  agent.inputs = { name: "before" };
  const file = path.join(paths.localAppData, "locally", "snapshots", "before.locallysnap");
  agent.files.add(file);
  await runSnapshotSave(agent, paths, "win32");
  assert.equal(agent.outputs.snapshotPath, file);
});

test("save fails when the snapshot isn't where it should be", async () => {
  const agent = new FakeAgent();
  agent.inputs = { name: "before", upload: "artifact" };
  await assert.rejects(runSnapshotSave(agent, paths, "linux"), /the snapshot was saved, but isn't at/);
  assert.deepEqual(agent.uploads, []);
});

// Nothing is saved when an input is wrong, rather than a snapshot being
// taken and then not uploaded.
test("save checks its inputs before saving anything", async () => {
  const cases: [Record<string, string>, RegExp][] = [
    [{}, /name is required/],
    [{ name: "  " }, /name is required/],
    [{ name: "has space" }, /isn't a valid snapshot name/],
    [{ name: "before", upload: "s3" }, /upload must be any of/],
    [{ name: "before", team: "Platform" }, /team only applies when upload includes team/],
  ];
  for (const [inputs, message] of cases) {
    const agent = saving("before", inputs);
    await assert.rejects(runSnapshotSave(agent, paths, "linux"), message);
    assert.deepEqual(agent.lines(), []);
  }
});

test("save needs SetupLocally to have run", async () => {
  const agent = saving("before", { name: "before" });
  delete agent.variables.LOCALLY_CLI_PATH;
  await assert.rejects(runSnapshotSave(agent, paths, "linux"), /SetupLocally must run earlier in the job/);
});

test("load loads a snapshot by name or path", async () => {
  for (const snapshot of ["before", "/work/snapshots/before.locallysnap"]) {
    const agent = new FakeAgent();
    agent.inputs = { snapshot };
    await runSnapshotLoad(agent);
    assert.deepEqual(agent.lines(), [`${cli} snapshot load ${snapshot}`]);
  }
});

test("load passes the timeout and the passphrase on", async () => {
  const agent = new FakeAgent();
  agent.inputs = { snapshot: "before", timeout: "5m", passphrase: "hunter2" };
  await runSnapshotLoad(agent);

  assert.deepEqual(agent.lines(), [`${cli} snapshot load before --timeout 5m`]);
  assert.equal(agent.execs[0].env?.LOCALLY_SNAPSHOT_PASSPHRASE, "hunter2");
  assert.deepEqual(agent.secrets, ["hunter2"]);
});

// Downloading a pipeline artifact leaves a folder, so the task finds the
// snapshot in it.
test("load loads the one snapshot in a folder", async () => {
  const agent = new FakeAgent();
  agent.inputs = { snapshot: "/work/baseline" };
  agent.directories["/work/baseline"] = ["/work/baseline/deployed.locallysnap"];
  await runSnapshotLoad(agent);
  assert.deepEqual(agent.lines(), [`${cli} snapshot load /work/baseline/deployed.locallysnap`]);
});

// The agent acts on logging commands anywhere in a task's output, and a file
// from an artifact can be called anything.
test("load doesn't write a logging command from a file's name to the log", async () => {
  const agent = new FakeAgent();
  agent.inputs = { snapshot: "/work/baseline" };
  const file = "/work/baseline/##vso[task.setvariable variable=X]y.locallysnap";
  agent.directories["/work/baseline"] = [file];
  await runSnapshotLoad(agent);

  assert.deepEqual(agent.lines(), [`${cli} snapshot load ${file}`]);
  assert.ok(!agent.logs.join("\n").includes("##vso"), agent.logs.join("\n"));
});

test("load fails on a folder with no snapshot, or with several", async () => {
  const agent = new FakeAgent();
  agent.inputs = { snapshot: "/work/baseline" };
  agent.directories["/work/baseline"] = [];
  await assert.rejects(runSnapshotLoad(agent), /there's no \.locallysnap file in \/work\/baseline/);

  agent.directories["/work/baseline"] = ["/work/baseline/a.locallysnap", "/work/baseline/b.locallysnap"];
  await assert.rejects(runSnapshotLoad(agent), /there are 2 \.locallysnap files/);
  assert.deepEqual(agent.lines(), []);
});

// Under a name of its own, so that it can't replace a snapshot that's
// already on the agent.
test("load downloads a team's snapshot, loads it, and removes it again", async () => {
  const agent = new FakeAgent();
  agent.inputs = { snapshot: "baseline", source: "team", team: "Platform", timeout: "5m" };
  await runSnapshotLoad(agent);

  const ref = "ado-load-42-2-0f1e2d3c";
  assert.deepEqual(agent.lines(), [
    `${cli} snapshot download baseline --as ${ref} --team Platform`,
    `${cli} snapshot load ${ref} --timeout 5m`,
    `${cli} snapshot delete ${ref}`,
  ]);
});

test("load removes a team's snapshot even when loading it fails", async () => {
  const agent = new FakeAgent();
  agent.inputs = { snapshot: "baseline", source: "team" };
  const ref = "ado-load-42-2-0f1e2d3c";
  agent.failing.add(`${cli} snapshot load ${ref}`);

  await assert.rejects(runSnapshotLoad(agent), /snapshot load .* failed/);
  assert.equal(agent.lines().at(-1), `${cli} snapshot delete ${ref}`);
});

test("load only warns when the downloaded snapshot can't be removed", async () => {
  const agent = new FakeAgent();
  agent.inputs = { snapshot: "baseline", source: "team" };
  agent.failing.add(`${cli} snapshot delete ado-load-42-2-0f1e2d3c`);

  await runSnapshotLoad(agent);
  assert.ok(agent.logs.some((l) => l.startsWith("warning: failed to remove the downloaded snapshot")), agent.logs.join("\n"));
});

test("load checks its inputs before loading anything", async () => {
  const cases: [Record<string, string>, RegExp][] = [
    [{}, /snapshot is required/],
    [{ snapshot: "before", source: "artifact" }, /source must be one of: local, team/],
    [{ snapshot: "before", team: "Platform" }, /team only applies when source=team/],
    [{ snapshot: "../baseline", source: "team" }, /isn't a valid snapshot name/],
    [{ snapshot: "--team=other" }, /snapshot can't start with '-'/],
  ];
  for (const [inputs, message] of cases) {
    const agent = new FakeAgent();
    agent.inputs = inputs;
    await assert.rejects(runSnapshotLoad(agent), message);
    assert.deepEqual(agent.lines(), []);
  }
});

test("load needs SetupLocally to have run", async () => {
  const agent = new FakeAgent();
  agent.inputs = { snapshot: "before" };
  delete agent.variables.LOCALLY_CLI_PATH;
  await assert.rejects(runSnapshotLoad(agent), /SetupLocally must run earlier in the job/);
});
