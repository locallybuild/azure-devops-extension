// The real Agent, over azure-pipelines-task-lib.

import { spawn } from "node:child_process";
import { openSync } from "node:fs";

import * as im from "azure-pipelines-task-lib/internal";
import * as tl from "azure-pipelines-task-lib/task";

// run runs tool with args through the task lib's ToolRunner, which spawns it
// without a shell, and returns its exit code and stdout.
export async function run(
  tool: string,
  args: string[],
  options: { env?: Record<string, string>; ignoreReturnCode?: boolean } = {},
): Promise<{ code: number; stdout: string }> {
  const runner = tl.tool(tool).arg(args);
  let stdout = "";
  runner.on("stdout", (data: Buffer) => (stdout += data.toString()));
  const code = await runner.execAsync({ env: options.env, ignoreReturnCode: options.ignoreReturnCode ?? false, failOnStdErr: false });
  return { code, stdout };
}

// Inputs that hold a secret, and which part of each to mask. tl.getInput
// writes every input's value to the debug log, so these are read from the
// task lib's vault directly instead, and masked straight away. (A secret
// variable referenced in the input, such as $(LOCALLY_CI_KEY), is masked by
// the agent anyway; this covers a value put in the YAML itself.)
const secretInputs: Record<string, (value: string) => string> = {
  ciKey: (value) => value,
  passphrase: (value) => value,
};

function input(name: string): string {
  const secretPart = secretInputs[name];
  if (!secretPart) {
    return tl.getInput(name, false) ?? "";
  }
  const value = (im._vault.retrieveSecret(`INPUT_${im._getVariableKey(name)}`) ?? "").trim();
  const secret = secretPart(value);
  if (secret) {
    tl.setSecret(secret);
  }
  return value;
}

// endpointParameter returns a service connection's authorization parameter
// (the job's access token, say). tl.getEndpointAuthorizationParameter writes
// the value to the debug log, so it's read from the vault directly, and
// masked.
export function endpointParameter(id: string, key: string): string | undefined {
  const value = im._vault.retrieveSecret(`ENDPOINT_AUTH_PARAMETER_${id}_${key.toUpperCase()}`);
  if (value) {
    tl.setSecret(value);
  }
  return value;
}

export const common = {
  input,
  variable: (name: string) => tl.getVariable(name),
  info: (message: string) => console.log(message),
  warning: (message: string) => tl.warning(message),
};

// startBackground starts tool detached, with its output going to logPath, so
// it outlives this task and the agent doesn't wait on its output.
export function startBackground(tool: string, args: string[], env: Record<string, string>, logPath: string) {
  const log = openSync(logPath, "a");
  const child = spawn(tool, args, { detached: true, stdio: ["ignore", log, log], env, windowsHide: true });
  child.unref();
  return {
    exited: (): number | null | undefined => {
      if (child.exitCode !== null) return child.exitCode;
      return child.signalCode !== null ? -1 : null;
    },
  };
}

export function report(promise: Promise<void>): void {
  promise.then(
    () => tl.setResult(tl.TaskResult.Succeeded, ""),
    (err: unknown) => tl.setResult(tl.TaskResult.Failed, err instanceof Error ? err.message : String(err)),
  );
}
