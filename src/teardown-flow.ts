// The TeardownLocally task: stops `locally ci`, puts the agent's DNS back,
// and uploads `locally ci`'s log when the job has failed - the same steps as
// the setup-locally GitHub Action's teardown. Add it to the job with
// `condition: always()`.

import path from "node:path";

export interface TeardownAgent {
  input(name: string): string;
  variable(name: string): string | undefined;
  // exec runs tool with args (no shell) and returns its exit code without
  // failing on a non-zero one.
  exec(tool: string, args: string[]): Promise<{ code: number }>;
  uploadArtifact(name: string, path: string): void;
  exists(path: string): boolean;
  info(message: string): void;
  warning(message: string): void;
}

export async function runTeardown(agent: TeardownAgent, platform: string = process.platform): Promise<void> {
  const cli = agent.variable("LOCALLY_CLI_PATH");
  if (!cli) {
    agent.warning("LOCALLY_CLI_PATH isn't set, so SetupLocally didn't install Locally in this job: nothing to tear down");
    return;
  }

  if ((await agent.exec(cli, ["ci", "--stop"])).code !== 0) {
    agent.warning("locally ci --stop failed: locally ci may not have been running");
  }

  if (agent.variable("LOCALLY_DNS_CONFIGURED") === "true") {
    const [tool, args] =
      platform === "win32"
        ? [cli, ["configure", "dns", "--remove"]]
        : ["sudo", ["-n", "--", cli, "configure", "dns", "--remove"]];
    if ((await agent.exec(tool, args)).code !== 0) {
      agent.warning("failed to remove the DNS configuration for *.locally");
    }
  }

  const uploadLogs = (agent.input("uploadLogsOnFailure").trim() || "true").toLowerCase() !== "false";
  const failed = agent.variable("Agent.JobStatus") === "Failed";
  const workingDir = agent.variable("LOCALLY_WORKING_DIRECTORY");
  if (uploadLogs && failed && workingDir) {
    const log = path.join(workingDir, "ci.log");
    if (agent.exists(log)) {
      const name = `locally-ci-log-${agent.variable("System.JobName") ?? "job"}-${agent.variable("System.JobAttempt") ?? "1"}`;
      agent.info(`The job failed: uploading locally ci's log as ${name}`);
      agent.uploadArtifact(name, log);
    }
  }
}
