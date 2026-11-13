// What the SaveLocallySnapshot and LoadLocallySnapshot tasks share: the rules
// for a snapshot's name, where `locally snapshot save` writes to, and how the
// CLI is given a passphrase. These mirror the github-action-snapshots GitHub
// Actions'.

import path from "node:path";

import { stringEnv } from "./plugins";

// SnapshotAgent is what both tasks need from the agent.
export interface SnapshotAgent {
  input(name: string): string;
  variable(name: string): string | undefined;
  // setSecret masks value in the logs.
  setSecret(value: string): void;
  // exec runs tool with args (no shell) and fails on a non-zero exit code.
  exec(tool: string, args: string[], options?: { env?: Record<string, string> }): Promise<unknown>;
  info(message: string): void;
  warning(message: string): void;
}

// Where the agent keeps its files, which is where Locally's config directory
// is.
export interface Paths {
  home: string;
  // %LOCALAPPDATA%, on Windows.
  localAppData?: string;
}

const namePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export function checkSnapshotName(name: string): void {
  if (!namePattern.test(name)) {
    throw new Error(
      `'${name}' isn't a valid snapshot name - use letters, digits, '.', '_' and '-', starting with a letter or digit (at most 100 characters)`,
    );
  }
}

// snapshotsDir is the snapshots folder in Locally's config directory, which
// is where `locally snapshot save` and `download` write to.
export function snapshotsDir(platform: string, paths: Paths): string {
  if (platform === "win32") {
    if (!paths.localAppData) {
      throw new Error("LOCALAPPDATA isn't set, so Locally's config directory can't be found");
    }
    return path.join(paths.localAppData, "locally", "snapshots");
  }
  return path.join(paths.home, ".config", "locally", "snapshots");
}

// cliPath returns the CLI SetupLocally installed.
export function cliPath(agent: Pick<SnapshotAgent, "variable">): string {
  const cli = agent.variable("LOCALLY_CLI_PATH");
  if (!cli) {
    throw new Error("LOCALLY_CLI_PATH isn't set: SetupLocally must run earlier in the job, to install and start Locally");
  }
  return cli;
}

// snapshotEnv is the environment the CLI runs in: SetupLocally's settings,
// which reach this task as environment variables, plus the passphrase when
// there is one. The CLI only reads a passphrase from its environment or a
// prompt, so that it's never on a command line.
export function snapshotEnv(agent: Pick<SnapshotAgent, "input" | "setSecret">): { env: Record<string, string>; encrypted: boolean } {
  const env = stringEnv(process.env);
  const passphrase = agent.input("passphrase");
  if (!passphrase) {
    return { env, encrypted: false };
  }
  agent.setSecret(passphrase);
  env.LOCALLY_SNAPSHOT_PASSPHRASE = passphrase;
  return { env, encrypted: true };
}

// runSuffix identifies this run of the job, for names that have to differ
// from one run to the next.
export function runSuffix(agent: Pick<SnapshotAgent, "variable">): string {
  return `${agent.variable("Build.BuildId") ?? "0"}-${agent.variable("System.JobAttempt") ?? "1"}`;
}

// printable is a file's name made safe to write to the log. The agent acts on
// logging commands (##vso[...]) wherever they appear in a task's output, and
// a file that came out of an artifact can be called anything.
export function printable(name: string): string {
  return name.replace(/##/g, "# #").replace(/[\r\n]/g, " ");
}
