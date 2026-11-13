// The InstallLocallyPlugins task: installs Resource Provider plugins with
// `locally plugin install`, later in a job than SetupLocally - the same job
// as the setup-locally GitHub Action's install-plugins.
//
// By default it reuses SetupLocally's sign-in: `locally ci` exchanges its
// credential once and caches the result in the working directory, so a later
// `locally plugin install` needs no credential of its own. It only needs one
// when SetupLocally ran with `start: false`, and so never signed in.

import { credential, CredentialAgent, CredentialDeps } from "./shared/credential";
import { parseInstallPluginsInputs } from "./shared/inputs";
import { installPlugins, PluginsAgent, stringEnv } from "./shared/plugins";

export interface InstallPluginsAgent extends CredentialAgent, PluginsAgent {
  input(name: string): string;
}

export async function runInstallPlugins(agent: InstallPluginsAgent, deps: CredentialDeps): Promise<void> {
  const inputs = parseInstallPluginsInputs({
    plugins: agent.input("plugins"),
    pluginsList: agent.input("pluginsList"),
    authentication: agent.input("authentication"),
    serviceConnection: agent.input("serviceConnection"),
    ciKey: agent.input("ciKey"),
    teamUUID: agent.input("teamUUID"),
    userUUID: agent.input("userUUID"),
    acceptSqlServerLicence: agent.input("acceptSqlServerLicence"),
  });
  if (inputs.auth.kind === "ciKey") {
    agent.setSecret(inputs.auth.ciKey);
  }

  if (inputs.plugins === "none") {
    agent.info("plugins=none: skipping plugin install");
    return;
  }

  const cli = agent.variable("LOCALLY_CLI_PATH");
  if (!cli) {
    throw new Error("LOCALLY_CLI_PATH isn't set: SetupLocally must run earlier in the job, to install the Locally CLI");
  }

  // SetupLocally's settings reach this task as environment variables; the
  // inputs override the team or user it recorded.
  const env = stringEnv(process.env);
  let teamUUID = agent.variable("LOCALLY_TEAM_UUID");
  let userUUID = agent.variable("LOCALLY_USER_UUID");
  if (inputs.owner.teamUUID) teamUUID = inputs.owner.teamUUID;
  if (inputs.owner.userUUID) userUUID = inputs.owner.userUUID;
  if (teamUUID && userUUID) {
    throw new Error("LOCALLY_TEAM_UUID and LOCALLY_USER_UUID are mutually exclusive (set only one)");
  }
  // An OIDC token doesn't say whose trust it's for. (A CI Key does, and with
  // SetupLocally's sign-in the CLI already knows.)
  if (inputs.auth.kind === "serviceConnection" && !teamUUID && !userUUID) {
    throw new Error("exactly one of teamUUID or userUUID (input, or as recorded by SetupLocally) is required when authenticating with a service connection");
  }
  if (teamUUID) env.LOCALLY_TEAM_UUID = teamUUID;
  if (userUUID) env.LOCALLY_USER_UUID = userUUID;
  // Only ever set when explicitly accepted: otherwise SetupLocally's is
  // inherited as it is.
  if (inputs.acceptSqlServerLicence) env.LOCALLY_ACCEPT_SQL_SERVER_LICENCE = "true";

  if (inputs.auth.kind !== "inherit") {
    Object.assign(env, await credential(agent, deps, inputs.auth));
  }

  await installPlugins(agent, cli, inputs, env);
}
