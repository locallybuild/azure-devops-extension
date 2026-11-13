import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { TeardownAgent, runTeardown } from "../src/teardown-flow";

class FakeTeardownAgent implements TeardownAgent {
  inputs: Record<string, string> = {};
  variables: Record<string, string> = {
    LOCALLY_CLI_PATH: "/agent/_temp/locally-cli/locally",
    LOCALLY_WORKING_DIRECTORY: "/agent/_temp/locally",
    "Agent.JobStatus": "Succeeded",
    "System.JobName": "test",
    "System.JobAttempt": "1",
  };
  execs: string[] = [];
  failing = new Set<string>();
  uploads: { name: string; path: string }[] = [];
  logs: string[] = [];
  // Joined as the task joins it, so that it's the same path on a Windows agent.
  files = new Set<string>([path.join("/agent/_temp/locally", "ci.log")]);

  input(name: string): string {
    return this.inputs[name] ?? "";
  }
  variable(name: string): string | undefined {
    return this.variables[name];
  }
  async exec(tool: string, args: string[]): Promise<{ code: number }> {
    const line = [tool, ...args].join(" ");
    this.execs.push(line);
    return { code: this.failing.has(line) ? 1 : 0 };
  }
  uploadArtifact(name: string, path: string): void {
    this.uploads.push({ name, path });
  }
  exists(path: string): boolean {
    return this.files.has(path);
  }
  info(message: string): void {
    this.logs.push(message);
  }
  warning(message: string): void {
    this.logs.push(`warning: ${message}`);
  }
}

test("teardown stops locally ci", async () => {
  const agent = new FakeTeardownAgent();
  await runTeardown(agent, "linux");
  assert.deepEqual(agent.execs, ["/agent/_temp/locally-cli/locally ci --stop"]);
});

// It runs with condition: always(), including after a setup that never
// started locally ci, so a failed stop mustn't fail the job.
test("a failed stop is a warning, not a failure", async () => {
  const agent = new FakeTeardownAgent();
  agent.failing.add("/agent/_temp/locally-cli/locally ci --stop");
  await runTeardown(agent, "linux");
  assert.ok(agent.logs.some((l) => l.startsWith("warning:")), agent.logs.join("\n"));
});

test("without the CLI there's nothing to tear down", async () => {
  const agent = new FakeTeardownAgent();
  delete agent.variables.LOCALLY_CLI_PATH;
  await runTeardown(agent, "linux");
  assert.deepEqual(agent.execs, []);
  assert.ok(agent.logs.some((l) => l.startsWith("warning:")));
});

// So a self-hosted agent isn't left routing *.locally to a port nothing is
// listening on.
test("DNS is put back when setup configured it, with sudo on Linux and macOS", async () => {
  const agent = new FakeTeardownAgent();
  agent.variables.LOCALLY_DNS_CONFIGURED = "true";
  await runTeardown(agent, "darwin");
  assert.ok(agent.execs.includes("sudo -n -- /agent/_temp/locally-cli/locally configure dns --remove"), agent.execs.join("\n"));
});

test("on Windows DNS is put back without sudo", async () => {
  const agent = new FakeTeardownAgent();
  agent.variables.LOCALLY_DNS_CONFIGURED = "true";
  agent.variables.LOCALLY_CLI_PATH = "C:\\agent\\_temp\\locally-cli\\locally.exe";
  await runTeardown(agent, "win32");
  assert.ok(agent.execs.includes("C:\\agent\\_temp\\locally-cli\\locally.exe configure dns --remove"), agent.execs.join("\n"));
});

test("DNS is left alone when setup didn't configure it", async () => {
  const agent = new FakeTeardownAgent();
  await runTeardown(agent, "linux");
  assert.ok(!agent.execs.some((e) => e.includes("dns")));
});

test("failing to put DNS back is a warning", async () => {
  const agent = new FakeTeardownAgent();
  agent.variables.LOCALLY_DNS_CONFIGURED = "true";
  agent.failing.add("sudo -n -- /agent/_temp/locally-cli/locally configure dns --remove");
  await runTeardown(agent, "linux");
  assert.ok(agent.logs.some((l) => l.includes("warning:") && l.includes("DNS")), agent.logs.join("\n"));
});

test("locally ci's log is uploaded when the job has failed", async () => {
  const agent = new FakeTeardownAgent();
  agent.variables["Agent.JobStatus"] = "Failed";
  agent.variables["System.JobName"] = "Linux";
  agent.variables["System.JobAttempt"] = "2";
  await runTeardown(agent, "linux");
  // Artifact names are unique within a run, so they carry the job and attempt.
  assert.deepEqual(agent.uploads, [{ name: "locally-ci-log-Linux-2", path: path.join("/agent/_temp/locally", "ci.log") }]);
});

test("the log isn't uploaded when the job succeeded", async () => {
  const agent = new FakeTeardownAgent();
  await runTeardown(agent, "linux");
  assert.deepEqual(agent.uploads, []);
});

test("the log isn't uploaded when uploadLogsOnFailure is false", async () => {
  const agent = new FakeTeardownAgent();
  agent.variables["Agent.JobStatus"] = "Failed";
  agent.inputs.uploadLogsOnFailure = "false";
  await runTeardown(agent, "linux");
  assert.deepEqual(agent.uploads, []);
});

test("a missing log isn't uploaded", async () => {
  const agent = new FakeTeardownAgent();
  agent.variables["Agent.JobStatus"] = "Failed";
  agent.files.clear();
  await runTeardown(agent, "linux");
  assert.deepEqual(agent.uploads, []);
});
