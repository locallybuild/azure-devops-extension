import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { Agent, ExecOptions, SetupDeps, isMicrosoftHosted, runSetup, ciEndpointsURL } from "../src/setup-flow";

interface Exec {
  tool: string;
  args: string[];
  env?: Record<string, string>;
}

// fakeAgent records what the task does, in order.
class FakeAgent implements Agent {
  inputs: Record<string, string> = {
    version: "v2026.11",
    authentication: "serviceConnection",
    serviceConnection: "sc-id",
    teamUUID: "team-uuid",
    plugins: "recommended",
  };
  variables: Record<string, string> = {
    "Agent.TempDirectory": "/agent/_temp",
    "System.OidcRequestUri": "https://dev.azure.com/org/project/_apis/oidctoken",
  };
  endpointSchemes: Record<string, string> = { "sc-id": "WorkloadIdentityFederation" };
  set: Record<string, string> = {};
  secrets: string[] = [];
  paths: string[] = [];
  execs: Exec[] = [];
  events: string[] = [];
  started?: Exec;
  dnsStatus = "dns: configured (resolver)";
  logs: string[] = [];
  platform: NodeJS.Platform = "linux";

  input(name: string): string {
    return this.inputs[name] ?? "";
  }
  variable(name: string): string | undefined {
    return this.variables[name];
  }
  setVariable(name: string, value: string): void {
    this.set[name] = value;
    this.events.push(`set ${name}`);
  }
  setSecret(value: string): void {
    this.secrets.push(value);
  }
  prependPath(dir: string): void {
    this.paths.push(dir);
  }
  installed = new Set<string>(["docker", "podman"]);
  which(tool: string): string | undefined {
    return this.installed.has(tool) ? `/usr/bin/${tool}` : undefined;
  }
  endpointScheme(id: string): string | undefined {
    return this.endpointSchemes[id];
  }
  endpointParameter(id: string, key: string): string | undefined {
    return id === "SystemVssConnection" && key === "AccessToken" ? "job-token" : undefined;
  }
  async exec(tool: string, args: string[], options: ExecOptions = {}): Promise<{ code: number; stdout: string }> {
    this.execs.push({ tool, args, env: options.env });
    this.events.push(`exec ${[path.basename(tool), ...args].join(" ")}`);
    if (args.join(" ") === "configure dns --status") {
      return { code: 0, stdout: this.dnsStatus };
    }
    return { code: 0, stdout: "" };
  }
  startBackground(tool: string, args: string[], env: Record<string, string>) {
    this.started = { tool, args, env };
    this.events.push(`start ${[path.basename(tool), ...args].join(" ")}`);
    return { exited: () => null };
  }
  info(message: string): void {
    this.logs.push(message);
  }
  warning(message: string): void {
    this.logs.push(`warning: ${message}`);
  }
}

function fakeDeps(overrides: Partial<SetupDeps> = {}): SetupDeps & { oidcRequests: unknown[] } {
  const oidcRequests: unknown[] = [];
  return {
    oidcRequests,
    resolveVersion: async (v) => (v === "latest" ? "v2026.11" : v),
    installCLI: async (_version, _target, dir) => path.join(dir, "locally"),
    requestOidcToken: async (req) => {
      oidcRequests.push(req);
      return "the.oidc.token";
    },
    probeCI: async () => true,
    resolveHost: async () => "127.0.0.1",
    mkdir: async () => undefined,
    readLog: async () => "",
    readyTimeoutMs: 1000,
    intervalMs: 1,
    dnsRetryMs: 1,
    ...overrides,
  };
}

test("with a service connection, it requests an OIDC token for it and starts locally ci", async () => {
  const agent = new FakeAgent();
  const deps = fakeDeps();

  await runSetup(agent, deps);

  assert.deepEqual(deps.oidcRequests, [
    { requestUri: "https://dev.azure.com/org/project/_apis/oidctoken", serviceConnectionId: "sc-id", accessToken: "job-token" },
  ]);
  assert.equal(agent.started?.args.join(" "), "ci");
  assert.equal(agent.started?.env?.LOCALLY_OIDC_TOKEN, "the.oidc.token");
  assert.equal(agent.started?.env?.LOCALLY_TEAM_UUID, "team-uuid");
});

// Pipeline variables reach every later step, and their values can turn up in
// logs: the token and the key only ever go to the processes that need them.
test("the OIDC token is a secret, and never a pipeline variable", async () => {
  const agent = new FakeAgent();
  await runSetup(agent, fakeDeps());

  assert.ok(agent.secrets.includes("the.oidc.token"), "the token wasn't registered as a secret");
  assert.ok(!Object.values(agent.set).includes("the.oidc.token"), "the token was set as a pipeline variable");
  assert.ok(!("LOCALLY_OIDC_TOKEN" in agent.set));
});

test("with a CI Key, it passes the key to locally and requests no OIDC token", async () => {
  const agent = new FakeAgent();
  agent.inputs = { version: "v2026.11", authentication: "ciKey", ciKey: "locallyci_team_secret", plugins: "recommended" };
  const deps = fakeDeps();

  await runSetup(agent, deps);

  assert.equal(deps.oidcRequests.length, 0);
  assert.ok(agent.secrets.includes("locallyci_team_secret"));
  assert.equal(agent.started?.env?.LOCALLY_CI_KEY, "locallyci_team_secret");
  assert.ok(!Object.values(agent.set).includes("locallyci_team_secret"), "the key was set as a pipeline variable");
  assert.ok(!("LOCALLY_TEAM_UUID" in agent.set), "a CI Key says who it belongs to; no team should be set");
});

// Azure DevOps only issues OIDC tokens for Workload Identity Federation
// service connections; a secret-based one would fail later, less clearly.
test("a service connection that doesn't use Workload Identity Federation is refused", async () => {
  const agent = new FakeAgent();
  agent.endpointSchemes["sc-id"] = "ServicePrincipal";

  await assert.rejects(runSetup(agent, fakeDeps()), /Workload Identity Federation/);
});

test("later steps get the CLI on PATH and the LOCALLY_* settings as pipeline variables", async () => {
  const agent = new FakeAgent();
  await runSetup(agent, fakeDeps());

  const wd = path.join("/agent/_temp", "locally");
  assert.deepEqual(agent.paths, [path.join("/agent/_temp", "locally-cli")]);
  assert.equal(agent.set.LOCALLY_CLI_PATH, path.join("/agent/_temp", "locally-cli", "locally"));
  assert.equal(agent.set.LOCALLY_WORKING_DIRECTORY, wd);
  assert.equal(agent.set.LOCALLY_PLUGIN_DIRECTORY, path.join("/agent/_temp", "locally-plugins"));
  assert.equal(agent.set.LOCALLY_TLS_CA_FILE_PATH, path.join(wd, "local-ca.pem"));
  assert.equal(agent.set.LOCALLY_TLS_CERT_FILE_PATH, path.join(wd, "localhost.pem"));
  assert.equal(agent.set.LOCALLY_TLS_KEY_FILE_PATH, path.join(wd, "localhost.key"));
  assert.equal(agent.set.LOCALLY_TEAM_UUID, "team-uuid");
  assert.ok(!("LOCALLY_ACCEPT_SQL_SERVER_LICENCE" in agent.set));
});

test("the TLS material comes from the CLI's built-in CA", async () => {
  const agent = new FakeAgent();
  await runSetup(agent, fakeDeps());

  const generate = agent.execs.find((e) => e.args[0] === "certificate");
  assert.deepEqual(generate?.args, [
    "certificate", "generate",
    "--out-dir", path.join("/agent/_temp", "locally"),
    "--source", "builtin",
    "--no-update-config", "--force",
  ]);
});

test("plugins are installed before locally ci starts", async () => {
  const agent = new FakeAgent();
  agent.inputs.plugins = "custom";
  agent.inputs.pluginsList = "Microsoft.ServiceBus,Microsoft.Storage";
  await runSetup(agent, fakeDeps());

  const installs = agent.events.filter((e) => e.startsWith("exec locally plugin install"));
  assert.deepEqual(installs, [
    "exec locally plugin install --name Microsoft.ServiceBus",
    "exec locally plugin install --name Microsoft.Storage",
  ]);
  assert.ok(agent.events.indexOf(installs[1]) < agent.events.indexOf("start locally ci"));
  // plugin install signs in too, so it needs the token.
  const install = agent.execs.find((e) => e.args[0] === "plugin");
  assert.equal(install?.env?.LOCALLY_OIDC_TOKEN, "the.oidc.token");
});

test("no plugins are installed with plugins=none", async () => {
  const agent = new FakeAgent();
  agent.inputs.plugins = "none";
  await runSetup(agent, fakeDeps());
  assert.ok(!agent.execs.some((e) => e.args[0] === "plugin"));
});

// Recorded first, so teardown also cleans up after a partial configuration.
test("DNS is recorded as configured before it's configured, with sudo on Linux", async () => {
  const agent = new FakeAgent();
  await runSetup(agent, fakeDeps(), "linux", "x64");

  const recorded = agent.events.indexOf("set LOCALLY_DNS_CONFIGURED");
  const configured = agent.events.indexOf("exec sudo -n -- " + path.join("/agent/_temp", "locally-cli", "locally") + " configure dns");
  assert.ok(recorded >= 0 && configured > recorded, `events: ${agent.events.join(", ")}`);
});

test("on Windows DNS is configured without sudo", async () => {
  const agent = new FakeAgent();
  agent.platform = "win32";
  await runSetup(agent, fakeDeps({ installCLI: async (_v, _t, dir) => path.join(dir, "locally.exe") }), "win32", "x64");
  assert.ok(agent.events.some((e) => e === "exec locally.exe configure dns"), `events: ${agent.events.join(", ")}`);
});

test("setup fails when *.locally doesn't resolve to Locally", async () => {
  const agent = new FakeAgent();
  await assert.rejects(runSetup(agent, fakeDeps({ resolveHost: async () => "10.0.0.1" })), /control-plane\.locally resolved to '10\.0\.0\.1'/);
});

test("DNS is left alone with configureDNS=false", async () => {
  const agent = new FakeAgent();
  agent.inputs.configureDNS = "false";
  await runSetup(agent, fakeDeps());
  assert.ok(!agent.execs.some((e) => e.args.includes("dns")));
  assert.ok(!("LOCALLY_DNS_CONFIGURED" in agent.set));
});

test("with start=false only the CLI is installed", async () => {
  const agent = new FakeAgent();
  agent.inputs.start = "false";
  const deps = fakeDeps();
  await runSetup(agent, deps);
  assert.equal(agent.started, undefined);
  assert.equal(deps.oidcRequests.length, 0);
  assert.ok(agent.set.LOCALLY_CLI_PATH);
});

// A start that fails (it couldn't sign in, say) shows why, from locally ci's
// own log, rather than only "not ready".
test("when locally ci doesn't become ready, its log is shown", async () => {
  const agent = new FakeAgent();
  const deps = fakeDeps({ probeCI: async () => false, readyTimeoutMs: 5, readLog: async () => "exchanging the CI Key: nope" });

  await assert.rejects(runSetup(agent, deps), /did not become ready/);
  assert.ok(agent.logs.some((l) => l.includes("exchanging the CI Key: nope")), `logs: ${agent.logs.join("\n")}`);
});

test("the SQL Server licence is only accepted when asked", async () => {
  const agent = new FakeAgent();
  agent.inputs.acceptSqlServerLicence = "true";
  await runSetup(agent, fakeDeps());
  assert.equal(agent.set.LOCALLY_ACCEPT_SQL_SERVER_LICENCE, "true");
  assert.equal(agent.started?.env?.LOCALLY_ACCEPT_SQL_SERVER_LICENCE, "true");
});

test("the CI server's endpoints are on base port 5000", () => {
  assert.equal(ciEndpointsURL, "https://127.0.0.1:5674/_locally/ci/endpoints");
});

// Microsoft-hosted Linux agents have both runtimes, and some images don't run
// correctly under their rootless podman, which Locally would otherwise prefer.
test("on a Microsoft-hosted Linux agent, the container runtime defaults to docker", async () => {
  const agent = new FakeAgent();
  agent.variables["Agent.IsSelfHosted"] = "0";
  await runSetup(agent, fakeDeps(), "linux", "x64");
  assert.equal(agent.set.LOCALLY_CONTAINER_RUNTIME, "docker");
  assert.equal(agent.started?.env?.LOCALLY_CONTAINER_RUNTIME, "docker");
});

test("elsewhere, the container runtime is left to Locally's own detection", async () => {
  const selfHosted = new FakeAgent();
  selfHosted.variables["Agent.IsSelfHosted"] = "1";
  await runSetup(selfHosted, fakeDeps(), "linux", "x64");
  assert.ok(!("LOCALLY_CONTAINER_RUNTIME" in selfHosted.set));

  const hostedMac = new FakeAgent();
  hostedMac.variables["Agent.IsSelfHosted"] = "0";
  await runSetup(hostedMac, fakeDeps(), "darwin", "x64");
  assert.ok(!("LOCALLY_CONTAINER_RUNTIME" in hostedMac.set));
});

test("a container runtime the pipeline already set is left alone", async () => {
  const agent = new FakeAgent();
  agent.variables["Agent.IsSelfHosted"] = "0";
  agent.variables.LOCALLY_CONTAINER_RUNTIME = "podman";
  await runSetup(agent, fakeDeps(), "linux", "x64");
  assert.ok(!("LOCALLY_CONTAINER_RUNTIME" in agent.set));
});

test("an explicit container runtime is used everywhere, and must be installed", async () => {
  const agent = new FakeAgent();
  agent.inputs.containerRuntime = "podman";
  await runSetup(agent, fakeDeps(), "darwin", "arm64");
  assert.equal(agent.set.LOCALLY_CONTAINER_RUNTIME, "podman");

  const missing = new FakeAgent();
  missing.inputs.containerRuntime = "podman";
  missing.installed.delete("podman");
  await assert.rejects(runSetup(missing, fakeDeps(), "linux", "x64"), /podman isn't installed on this agent/);
});

test("a Microsoft-hosted agent is recognised by what it says, or by its name", () => {
  const agent = (variables: Record<string, string>) => ({ variable: (name: string) => variables[name] });
  assert.equal(isMicrosoftHosted(agent({ "Agent.IsSelfHosted": "0" })), true);
  assert.equal(isMicrosoftHosted(agent({ "Agent.IsSelfHosted": "1", "Agent.Name": "Hosted Agent" })), false);
  assert.equal(isMicrosoftHosted(agent({ "Agent.Name": "Azure Pipelines 12" })), true);
  assert.equal(isMicrosoftHosted(agent({ "Agent.Name": "Hosted Agent" })), true);
  assert.equal(isMicrosoftHosted(agent({ "Agent.Name": "build-box-3" })), false);
});
