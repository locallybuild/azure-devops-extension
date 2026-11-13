// Installing Resource Provider plugins with `locally plugin install`, shared
// by SetupLocally (before `locally ci` starts) and InstallLocallyPlugins.

import { PluginSet } from "./inputs";

export interface PluginsAgent {
  // exec runs tool with args (no shell) and fails on a non-zero exit code.
  exec(tool: string, args: string[], options?: { env?: Record<string, string> }): Promise<unknown>;
  info(message: string): void;
}

export async function installPlugins(
  agent: PluginsAgent,
  cli: string,
  inputs: { plugins: PluginSet; pluginsList: string[] },
  env: Record<string, string>,
): Promise<void> {
  switch (inputs.plugins) {
    case "none":
      agent.info("plugins=none: skipping plugin install");
      return;
    case "recommended":
      agent.info("Installing the recommended plugins");
      await agent.exec(cli, ["plugin", "install", "--recommended"], { env });
      return;
    case "all":
      agent.info("Installing all plugins");
      await agent.exec(cli, ["plugin", "install", "--all"], { env });
      return;
    case "custom":
      for (const name of inputs.pluginsList) {
        agent.info(`Installing plugin ${name}`);
        await agent.exec(cli, ["plugin", "install", "--name", name], { env });
      }
      return;
  }
}

export function stringEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}
