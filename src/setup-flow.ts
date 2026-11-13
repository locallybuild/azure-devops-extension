// The SetupLocally task: installs the Locally CLI, prepares TLS material,
// installs plugins, starts `locally ci` in the background and points the
// agent at Locally's DNS - the same steps as the setup-locally GitHub Action.
//
// It's written against Agent and SetupDeps, rather than
// azure-pipelines-task-lib and the network directly, so the whole flow can be
// tested; setup.ts wires them up.

import path from "node:path";

import { CLITarget, cliTarget } from "./shared/cli";
import { credential } from "./shared/credential";
import { parseSetupInputs, SetupInputs } from "./shared/inputs";
import { OidcTokenRequest } from "./shared/oidc";
import { installPlugins, stringEnv } from "./shared/plugins";
import { waitUntilReady } from "./shared/ready";

export interface ExecOptions {
  env?: Record<string, string>;
}

// Agent is what the task needs from the Azure Pipelines agent.
export interface Agent {
  input(name: string): string;
  variable(name: string): string | undefined;
  // setVariable makes name available to later steps, as an environment
  // variable. Never used for a secret.
  setVariable(name: string, value: string): void;
  // setSecret masks value in the logs.
  setSecret(value: string): void;
  prependPath(dir: string): void;
  // which returns the path of tool on the PATH, or undefined.
  which(tool: string): string | undefined;
  endpointScheme(id: string): string | undefined;
  endpointParameter(id: string, key: string): string | undefined;
  // exec runs tool with args (no shell) and fails on a non-zero exit code.
  exec(tool: string, args: string[], options?: ExecOptions): Promise<{ code: number; stdout: string }>;
  // startBackground starts tool so it outlives this task, logging to logPath.
  startBackground(tool: string, args: string[], env: Record<string, string>, logPath: string): { exited(): number | null | undefined };
  info(message: string): void;
  warning(message: string): void;
}

// SetupDeps are the task's network and filesystem operations.
export interface SetupDeps {
  resolveVersion(version: string): Promise<string>;
  // installCLI downloads and verifies the CLI into dir, returning its path.
  installCLI(version: string, target: CLITarget, dir: string, expectedChecksum?: string): Promise<string>;
  requestOidcToken(req: OidcTokenRequest): Promise<string>;
  // probeCI reports whether `locally ci`'s CI server answers, trusting caPath.
  probeCI(caPath: string): Promise<boolean>;
  // resolveHost resolves name through the OS resolver, as every other tool in
  // the job will.
  resolveHost(name: string): Promise<string | undefined>;
  mkdir(dir: string): Promise<void>;
  readLog(logPath: string): Promise<string>;
  readyTimeoutMs: number;
  // intervalMs is how often to check whether `locally ci` is ready.
  intervalMs: number;
  // dnsRetryMs is how long to give the resolver to pick up Locally's DNS
  // between checks.
  dnsRetryMs: number;
}

// The CI server of an instance on the default base port (5000).
export const ciEndpointsURL = "https://127.0.0.1:5674/_locally/ci/endpoints";

export async function runSetup(agent: Agent, deps: SetupDeps, platform: string = process.platform, arch: string = process.arch): Promise<void> {
  const inputs = readInputs(agent);
  if (inputs.auth.kind === "ciKey") {
    agent.setSecret(inputs.auth.ciKey);
  }

  const target = cliTarget(platform, arch);
  const temp = agent.variable("Agent.TempDirectory");
  if (!temp) {
    throw new Error("Agent.TempDirectory isn't set: this task must run in an Azure Pipelines job");
  }
  const cliDir = path.join(temp, "locally-cli");
  const workingDir = path.join(temp, "locally");
  const pluginDir = path.join(temp, "locally-plugins");
  for (const dir of [cliDir, workingDir, pluginDir]) {
    await deps.mkdir(dir);
  }

  const version = await deps.resolveVersion(inputs.version);
  agent.info(`Installing Locally ${version} (${target.os}/${target.arch})`);
  const cli = await deps.installCLI(version, target, cliDir, inputs.expectedChecksum);
  agent.prependPath(cliDir);
  // The absolute path, for running the CLI elevated without picking up
  // whichever `locally` is first on PATH.
  agent.setVariable("LOCALLY_CLI_PATH", cli);
  await agent.exec(cli, ["version"]);

  // What later steps need to find this instance. `locally ci` also records
  // these, but a step that sets one explicitly always wins.
  const settings: Record<string, string> = {
    LOCALLY_WORKING_DIRECTORY: workingDir,
    LOCALLY_PLUGIN_DIRECTORY: pluginDir,
  };
  if (inputs.owner.teamUUID) settings.LOCALLY_TEAM_UUID = inputs.owner.teamUUID;
  if (inputs.owner.userUUID) settings.LOCALLY_USER_UUID = inputs.owner.userUUID;
  if (inputs.acceptSqlServerLicence) settings.LOCALLY_ACCEPT_SQL_SERVER_LICENCE = "true";
  const runtime = containerRuntime(agent, inputs, platform);
  if (runtime) settings.LOCALLY_CONTAINER_RUNTIME = runtime;

  if (!inputs.start) {
    publish(agent, settings);
    return;
  }

  const caPath = path.join(workingDir, "local-ca.pem");
  await agent.exec(cli, ["certificate", "generate", "--out-dir", workingDir, "--source", "builtin", "--no-update-config", "--force"]);
  settings.LOCALLY_TLS_CA_FILE_PATH = caPath;
  settings.LOCALLY_TLS_CERT_FILE_PATH = path.join(workingDir, "localhost.pem");
  settings.LOCALLY_TLS_KEY_FILE_PATH = path.join(workingDir, "localhost.key");
  publish(agent, settings);

  // The credential goes to the CLI processes that sign in, and nowhere else.
  const env: Record<string, string> = { ...stringEnv(process.env), ...settings, ...(await credential(agent, deps, inputs.auth)) };

  await installPlugins(agent, cli, inputs, env);

  const logPath = path.join(workingDir, "ci.log");
  agent.info("Starting locally ci");
  const ci = agent.startBackground(cli, ["ci"], env, logPath);
  try {
    await waitUntilReady({
      probe: () => deps.probeCI(caPath),
      exited: () => ci.exited(),
      timeoutMs: deps.readyTimeoutMs,
      intervalMs: deps.intervalMs,
    });
  } catch (err) {
    agent.info(`locally ci's log (${logPath}):\n${await deps.readLog(logPath).catch(() => "(couldn't read it)")}`);
    throw err;
  }
  agent.info("Locally CI is ready");

  if (inputs.configureDNS) {
    await configureDNS(agent, deps, cli, platform);
  }
}

function readInputs(agent: Agent): SetupInputs {
  return parseSetupInputs({
    version: agent.input("version"),
    authentication: agent.input("authentication"),
    serviceConnection: agent.input("serviceConnection"),
    ciKey: agent.input("ciKey"),
    teamUUID: agent.input("teamUUID"),
    userUUID: agent.input("userUUID"),
    plugins: agent.input("plugins"),
    pluginsList: agent.input("pluginsList"),
    start: agent.input("start"),
    configureDNS: agent.input("configureDNS"),
    acceptSqlServerLicence: agent.input("acceptSqlServerLicence"),
    containerRuntime: agent.input("containerRuntime"),
    expectedChecksum: agent.input("expectedChecksum"),
  });
}

function publish(agent: Agent, settings: Record<string, string>): void {
  for (const [name, value] of Object.entries(settings)) {
    agent.setVariable(name, value);
  }
}

// containerRuntime is the runtime to tell `locally ci` to use, or undefined
// to leave it to Locally's own detection (podman, then docker).
//
// Microsoft-hosted Linux agents have both, and some images (mysql, say) don't
// run correctly under their rootless podman, so "auto" picks docker there. A
// LOCALLY_CONTAINER_RUNTIME the pipeline has already set is left alone.
function containerRuntime(agent: Agent, inputs: SetupInputs, platform: string): string | undefined {
  let runtime: string | undefined;
  if (inputs.containerRuntime !== "auto") {
    runtime = inputs.containerRuntime;
  } else if (!agent.variable("LOCALLY_CONTAINER_RUNTIME") && platform === "linux" && isMicrosoftHosted(agent)) {
    runtime = "docker";
  }
  if (runtime && inputs.start && !agent.which(runtime)) {
    throw new Error(`containerRuntime resolved to '${runtime}', but ${runtime} isn't installed on this agent`);
  }
  return runtime;
}

// isMicrosoftHosted reports whether the job is on a Microsoft-hosted agent:
// the agent says so itself, and those agents are named "Hosted Agent" or
// "Azure Pipelines <n>".
export function isMicrosoftHosted(agent: Pick<Agent, "variable">): boolean {
  const selfHosted = (agent.variable("Agent.IsSelfHosted") ?? "").trim().toLowerCase();
  if (selfHosted === "0" || selfHosted === "false") return true;
  if (selfHosted === "1" || selfHosted === "true") return false;
  return /^(Hosted Agent|Azure Pipelines \d+)$/.test(agent.variable("Agent.Name") ?? "");
}

// configureDNS points the agent's resolver at Locally's DNS, so *.locally
// addresses (Key Vault data planes, say) resolve, then checks it took effect
// rather than trusting the exit code.
async function configureDNS(agent: Agent, deps: SetupDeps, cli: string, platform: string): Promise<void> {
  // Recorded first, so teardown also cleans up after a partial configuration;
  // `--remove` only removes what Locally added.
  agent.setVariable("LOCALLY_DNS_CONFIGURED", "true");
  if (platform === "win32") {
    // Microsoft-hosted Windows agents already run elevated.
    await agent.exec(cli, ["configure", "dns"]);
  } else {
    await agent.exec("sudo", ["-n", "--", cli, "configure", "dns"]);
  }

  const status = (await agent.exec(cli, ["configure", "dns", "--status"])).stdout;
  if (!/^dns: configured/m.test(status)) {
    throw new Error(`locally configure dns --status doesn't report DNS as configured:\n${status}`);
  }

  // Locally's DNS only answers for names it serves, so check one it always
  // does. The resolver can take a moment to pick up the change.
  const name = "control-plane.locally";
  let address: string | undefined;
  for (let i = 0; i < 10; i++) {
    address = await deps.resolveHost(name).catch(() => undefined);
    if (address === "127.0.0.1") {
      agent.info(`${name} resolves to ${address}`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, deps.dnsRetryMs));
  }
  throw new Error(`${name} resolved to '${address ?? "nothing"}' (expected 127.0.0.1): *.locally isn't routed to Locally's DNS`);
}

