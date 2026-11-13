import { test } from "node:test";
import assert from "node:assert/strict";

import { InstallPluginsAgent, runInstallPlugins } from "../src/install-plugins-flow";

class FakePluginsAgent implements InstallPluginsAgent {
  inputs: Record<string, string> = { plugins: "custom", pluginsList: "Microsoft.ServiceBus\nMicrosoft.Storage" };
  variables: Record<string, string> = {
    LOCALLY_CLI_PATH: "/agent/_temp/locally-cli/locally",
    LOCALLY_TEAM_UUID: "team-uuid",
    "System.OidcRequestUri": "https://dev.azure.com/org/project/_apis/oidctoken",
  };
  endpointSchemes: Record<string, string> = { "sc-id": "WorkloadIdentityFederation" };
  secrets: string[] = [];
  execs: { line: string; env?: Record<string, string> }[] = [];
  logs: string[] = [];

  input(name: string): string {
    return this.inputs[name] ?? "";
  }
  variable(name: string): string | undefined {
    return this.variables[name];
  }
  setSecret(value: string): void {
    this.secrets.push(value);
  }
  endpointScheme(id: string): string | undefined {
    return this.endpointSchemes[id];
  }
  endpointParameter(id: string, key: string): string | undefined {
    return id === "SystemVssConnection" && key === "AccessToken" ? "job-token" : undefined;
  }
  async exec(tool: string, args: string[], options: { env?: Record<string, string> } = {}): Promise<unknown> {
    this.execs.push({ line: [tool, ...args].join(" "), env: options.env });
    return { code: 0 };
  }
  info(message: string): void {
    this.logs.push(message);
  }
}

function fakeDeps() {
  const oidcRequests: unknown[] = [];
  return {
    oidcRequests,
    requestOidcToken: async (req: unknown) => {
      oidcRequests.push(req);
      return "the.oidc.token";
    },
  };
}

// `locally ci` cached its sign-in in the working directory, so by default no
// credential is requested or passed on.
test("it installs each plugin in the list, reusing SetupLocally's sign-in", async () => {
  const agent = new FakePluginsAgent();
  const deps = fakeDeps();
  await runInstallPlugins(agent, deps);

  assert.deepEqual(
    agent.execs.map((e) => e.line),
    [
      "/agent/_temp/locally-cli/locally plugin install --name Microsoft.ServiceBus",
      "/agent/_temp/locally-cli/locally plugin install --name Microsoft.Storage",
    ],
  );
  assert.equal(deps.oidcRequests.length, 0);
  assert.equal(agent.execs[0].env?.LOCALLY_TEAM_UUID, "team-uuid");
  assert.ok(!("LOCALLY_OIDC_TOKEN" in (agent.execs[0].env ?? {})));
});

test("the recommended and all sets use the CLI's own flags", async () => {
  const recommended = new FakePluginsAgent();
  recommended.inputs = { plugins: "recommended" };
  await runInstallPlugins(recommended, fakeDeps());
  assert.deepEqual(recommended.execs.map((e) => e.line), ["/agent/_temp/locally-cli/locally plugin install --recommended"]);

  const all = new FakePluginsAgent();
  all.inputs = { plugins: "all" };
  await runInstallPlugins(all, fakeDeps());
  assert.deepEqual(all.execs.map((e) => e.line), ["/agent/_temp/locally-cli/locally plugin install --all"]);
});

test("with plugins=none nothing is installed, even without the CLI", async () => {
  const agent = new FakePluginsAgent();
  agent.inputs = {};
  delete agent.variables.LOCALLY_CLI_PATH;
  await runInstallPlugins(agent, fakeDeps());
  assert.deepEqual(agent.execs, []);
});

test("it needs SetupLocally to have installed the CLI", async () => {
  const agent = new FakePluginsAgent();
  delete agent.variables.LOCALLY_CLI_PATH;
  await assert.rejects(runInstallPlugins(agent, fakeDeps()), /SetupLocally must run earlier in the job/);
});

// For a job where SetupLocally ran with start=false, and so never signed in.
test("with a service connection, it requests an OIDC token of its own", async () => {
  const agent = new FakePluginsAgent();
  agent.inputs.authentication = "serviceConnection";
  agent.inputs.serviceConnection = "sc-id";
  const deps = fakeDeps();
  await runInstallPlugins(agent, deps);

  assert.equal(deps.oidcRequests.length, 1);
  assert.equal(agent.execs[0].env?.LOCALLY_OIDC_TOKEN, "the.oidc.token");
  assert.ok(agent.secrets.includes("the.oidc.token"));
});

test("with a service connection, it needs a team or a user from somewhere", async () => {
  const agent = new FakePluginsAgent();
  agent.inputs.authentication = "serviceConnection";
  agent.inputs.serviceConnection = "sc-id";
  delete agent.variables.LOCALLY_TEAM_UUID;
  await assert.rejects(runInstallPlugins(agent, fakeDeps()), /exactly one of teamUUID or userUUID/);

  agent.inputs.userUUID = "user-uuid";
  await runInstallPlugins(agent, fakeDeps());
  assert.equal(agent.execs[0].env?.LOCALLY_USER_UUID, "user-uuid");
});

test("with a CI Key, the key goes to locally and is masked", async () => {
  const agent = new FakePluginsAgent();
  agent.inputs.authentication = "ciKey";
  agent.inputs.ciKey = "locallyci_team_secret";
  delete agent.variables.LOCALLY_TEAM_UUID;
  await runInstallPlugins(agent, fakeDeps());

  assert.equal(agent.execs[0].env?.LOCALLY_CI_KEY, "locallyci_team_secret");
  assert.ok(agent.secrets.includes("locallyci_team_secret"));
});

test("a user given here can't be combined with the team SetupLocally recorded", async () => {
  const agent = new FakePluginsAgent();
  agent.inputs.userUUID = "user-uuid";
  await assert.rejects(runInstallPlugins(agent, fakeDeps()), /mutually exclusive/);
});

test("the SQL Server licence is only set when it's accepted here", async () => {
  const agent = new FakePluginsAgent();
  await runInstallPlugins(agent, fakeDeps());
  // Whatever SetupLocally set (nothing, here) is inherited as it is.
  assert.equal(agent.execs[0].env?.LOCALLY_ACCEPT_SQL_SERVER_LICENCE, process.env.LOCALLY_ACCEPT_SQL_SERVER_LICENCE);

  const accepting = new FakePluginsAgent();
  accepting.inputs.acceptSqlServerLicence = "true";
  await runInstallPlugins(accepting, fakeDeps());
  assert.equal(accepting.execs[0].env?.LOCALLY_ACCEPT_SQL_SERVER_LICENCE, "true");
});
