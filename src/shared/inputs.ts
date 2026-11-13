// Inputs to the SetupLocally and InstallLocallyPlugins tasks, as read from the
// pipeline, and the rules they must meet. These mirror the setup-locally
// GitHub Actions', plus the choice of how `locally` authenticates.

export interface RawSetupInputs {
  version: string;
  authentication: string;
  serviceConnection: string;
  ciKey: string;
  teamUUID: string;
  userUUID: string;
  plugins: string;
  pluginsList: string;
  start: string;
  configureDNS: string;
  acceptSqlServerLicence: string;
  containerRuntime: string;
  expectedChecksum: string;
}

export type Authentication =
  // An OIDC token requested for an Azure Resource Manager service connection
  // that uses Workload Identity Federation.
  | { kind: "serviceConnection"; serviceConnection: string }
  // A CI Key from the Locally Account, for when OIDC isn't available.
  | { kind: "ciKey"; ciKey: string };

export type PluginSet = "none" | "recommended" | "all" | "custom";

// Which container runtime `locally ci` launches containers on. "auto" leaves
// the choice to the task (see containerRuntime in setup-flow.ts).
export type ContainerRuntime = "auto" | "docker" | "podman";

export interface SetupInputs {
  version: string;
  auth: Authentication;
  // Who the OIDC trust belongs to. Empty with a CI Key, which says itself.
  owner: { teamUUID?: string; userUUID?: string };
  plugins: PluginSet;
  pluginsList: string[];
  start: boolean;
  configureDNS: boolean;
  acceptSqlServerLicence: boolean;
  containerRuntime: ContainerRuntime;
  expectedChecksum?: string;
}

export interface RawInstallPluginsInputs {
  plugins: string;
  pluginsList: string;
  authentication: string;
  serviceConnection: string;
  ciKey: string;
  teamUUID: string;
  userUUID: string;
  acceptSqlServerLicence: string;
}

export interface InstallPluginsInputs {
  plugins: PluginSet;
  pluginsList: string[];
  // "inherit" reuses the sign-in SetupLocally made earlier in the job.
  auth: Authentication | { kind: "inherit" };
  // Overrides for the team or user SetupLocally recorded. Usually empty.
  owner: { teamUUID?: string; userUUID?: string };
  acceptSqlServerLicence: boolean;
}

export function parseSetupInputs(raw: RawSetupInputs): SetupInputs {
  const auth = parseAuthentication(raw);

  const teamUUID = raw.teamUUID.trim();
  const userUUID = raw.userUUID.trim();
  if (teamUUID && userUUID) {
    throw new Error("teamUUID and userUUID are mutually exclusive (set only one)");
  }
  if (auth.kind === "serviceConnection" && !teamUUID && !userUUID) {
    throw new Error("exactly one of teamUUID or userUUID is required when authenticating with a service connection");
  }
  const owner: SetupInputs["owner"] = {};
  if (teamUUID) owner.teamUUID = teamUUID;
  if (userUUID) owner.userUUID = userUUID;

  const { plugins, pluginsList } = parsePlugins(raw.plugins, raw.pluginsList, "recommended");

  const containerRuntime = raw.containerRuntime.trim() || "auto";
  if (containerRuntime !== "auto" && containerRuntime !== "docker" && containerRuntime !== "podman") {
    throw new Error(`containerRuntime must be one of: auto, docker, podman (got '${raw.containerRuntime}')`);
  }

  const expectedChecksum = raw.expectedChecksum.trim().toLowerCase();
  if (expectedChecksum && !/^[0-9a-f]{64}$/.test(expectedChecksum)) {
    throw new Error("expectedChecksum must be a SHA-256 hex digest (64 hex characters)");
  }

  return {
    version: raw.version.trim() || "latest",
    auth,
    owner,
    plugins,
    pluginsList,
    start: parseBoolean("start", raw.start, true),
    configureDNS: parseBoolean("configureDNS", raw.configureDNS, true),
    acceptSqlServerLicence: parseBoolean("acceptSqlServerLicence", raw.acceptSqlServerLicence, false),
    containerRuntime,
    expectedChecksum: expectedChecksum || undefined,
  };
}

export function parseInstallPluginsInputs(raw: RawInstallPluginsInputs): InstallPluginsInputs {
  const authentication = raw.authentication.trim() || "inherit";
  if (authentication !== "inherit" && authentication !== "serviceConnection" && authentication !== "ciKey") {
    throw new Error(`authentication must be inherit, serviceConnection or ciKey (got '${raw.authentication}')`);
  }
  const auth: InstallPluginsInputs["auth"] = authentication === "inherit" ? { kind: "inherit" } : parseAuthentication(raw);

  const teamUUID = raw.teamUUID.trim();
  const userUUID = raw.userUUID.trim();
  if (teamUUID && userUUID) {
    throw new Error("teamUUID and userUUID are mutually exclusive (set only one)");
  }
  const owner: InstallPluginsInputs["owner"] = {};
  if (teamUUID) owner.teamUUID = teamUUID;
  if (userUUID) owner.userUUID = userUUID;

  return {
    ...parsePlugins(raw.plugins, raw.pluginsList, "none"),
    auth,
    owner,
    acceptSqlServerLicence: parseBoolean("acceptSqlServerLicence", raw.acceptSqlServerLicence, false),
  };
}

// parsePlugins checks a plugin set and its list against each other.
function parsePlugins(rawPlugins: string, rawList: string, fallback: PluginSet): { plugins: PluginSet; pluginsList: string[] } {
  const plugins = rawPlugins.trim() || fallback;
  if (!isPluginSet(plugins)) {
    throw new Error(`plugins must be one of: none, recommended, all, custom (got '${rawPlugins}')`);
  }
  const listGiven = rawList.trim() !== "";
  if (plugins === "custom" && !listGiven) {
    throw new Error("pluginsList is required when plugins=custom");
  }
  if (plugins !== "custom" && listGiven) {
    throw new Error(`pluginsList must be empty unless plugins=custom (got plugins='${plugins}')`);
  }
  const pluginsList = plugins === "custom" ? parsePluginsList(rawList) : [];
  if (plugins === "custom" && pluginsList.length === 0) {
    throw new Error(`pluginsList contains no plugin names (got '${rawList}')`);
  }
  return { plugins, pluginsList };
}

function parseAuthentication(raw: { authentication: string; serviceConnection: string; ciKey: string }): Authentication {
  switch (raw.authentication.trim() || "serviceConnection") {
    case "serviceConnection": {
      const serviceConnection = raw.serviceConnection.trim();
      if (!serviceConnection) {
        throw new Error("serviceConnection is required: choose an Azure Resource Manager service connection that uses Workload Identity Federation");
      }
      return { kind: "serviceConnection", serviceConnection };
    }
    case "ciKey": {
      const ciKey = raw.ciKey.trim();
      if (!ciKey) {
        throw new Error("ciKey is required when authentication is ciKey: set it from a secret variable, e.g. $(LOCALLY_CI_KEY)");
      }
      return { kind: "ciKey", ciKey };
    }
    default:
      throw new Error(`authentication must be serviceConnection or ciKey (got '${raw.authentication}')`);
  }
}

// parsePluginsList splits a comma- or newline-separated list of plugin
// namespaces, dropping blanks.
export function parsePluginsList(list: string): string[] {
  return list
    .split(/[,\n]/)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

function isPluginSet(s: string): s is PluginSet {
  return s === "none" || s === "recommended" || s === "all" || s === "custom";
}

function parseBoolean(name: string, value: string, fallback: boolean): boolean {
  switch (value.trim().toLowerCase()) {
    case "":
      return fallback;
    case "true":
      return true;
    case "false":
      return false;
    default:
      throw new Error(`${name} must be 'true' or 'false' (got '${value}')`);
  }
}
