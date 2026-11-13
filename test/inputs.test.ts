import { test } from "node:test";
import assert from "node:assert/strict";

import { parseInstallPluginsInputs, parseSetupInputs, RawInstallPluginsInputs, RawSetupInputs, parsePluginsList } from "../src/shared/inputs";

function raw(overrides: Partial<RawSetupInputs> = {}): RawSetupInputs {
  return {
    version: "latest",
    authentication: "serviceConnection",
    serviceConnection: "sc-id",
    ciKey: "",
    teamUUID: "team-uuid",
    userUUID: "",
    plugins: "recommended",
    pluginsList: "",
    start: "true",
    configureDNS: "true",
    acceptSqlServerLicence: "false",
    containerRuntime: "auto",
    expectedChecksum: "",
    ...overrides,
  };
}

test("a service connection with a team is accepted", () => {
  const got = parseSetupInputs(raw());
  assert.deepEqual(got.auth, { kind: "serviceConnection", serviceConnection: "sc-id" });
  assert.deepEqual(got.owner, { teamUUID: "team-uuid" });
});

test("a service connection needs the service connection itself", () => {
  assert.throws(() => parseSetupInputs(raw({ serviceConnection: "" })), /service connection/i);
});

// An OIDC token doesn't say whose trust it's for, so the team or user is needed.
test("a service connection needs exactly one of a team or a user", () => {
  assert.throws(() => parseSetupInputs(raw({ teamUUID: "", userUUID: "" })), /exactly one of teamUUID or userUUID/);
  assert.throws(() => parseSetupInputs(raw({ teamUUID: "t", userUUID: "u" })), /mutually exclusive/);
});

// A CI Key already says which team or user it belongs to.
test("a CI Key needs neither a team nor a user", () => {
  const got = parseSetupInputs(raw({ authentication: "ciKey", ciKey: "locallyci_team_x", serviceConnection: "", teamUUID: "" }));
  assert.deepEqual(got.auth, { kind: "ciKey", ciKey: "locallyci_team_x" });
  assert.deepEqual(got.owner, {});
});

test("a CI Key needs the key itself", () => {
  assert.throws(() => parseSetupInputs(raw({ authentication: "ciKey", ciKey: " " })), /ciKey/);
});

test("an unknown authentication method is refused", () => {
  assert.throws(() => parseSetupInputs(raw({ authentication: "password" })), /authentication must be/);
});

test("the plugin set must be a known one", () => {
  assert.throws(() => parseSetupInputs(raw({ plugins: "some" })), /plugins must be one of/);
});

test("a custom plugin set needs a list with at least one name in it", () => {
  assert.throws(() => parseSetupInputs(raw({ plugins: "custom", pluginsList: "" })), /pluginsList is required/);
  assert.throws(() => parseSetupInputs(raw({ plugins: "custom", pluginsList: " ,\n, " })), /no plugin names/);
});

test("a plugin list is only allowed with a custom plugin set", () => {
  assert.throws(() => parseSetupInputs(raw({ plugins: "all", pluginsList: "Microsoft.Storage" })), /must be empty unless plugins=custom/);
});

test("plugin lists may be split by commas or newlines", () => {
  assert.deepEqual(parsePluginsList(" Microsoft.ServiceBus,Microsoft.Storage\n\n Microsoft.KeyVault ,"), [
    "Microsoft.ServiceBus",
    "Microsoft.Storage",
    "Microsoft.KeyVault",
  ]);
});

test("the SQL Server licence is only accepted when it's explicitly true", () => {
  assert.equal(parseSetupInputs(raw()).acceptSqlServerLicence, false);
  assert.equal(parseSetupInputs(raw({ acceptSqlServerLicence: "true" })).acceptSqlServerLicence, true);
  assert.throws(() => parseSetupInputs(raw({ acceptSqlServerLicence: "yes" })), /acceptSqlServerLicence must be/);
});

test("an expected checksum must be a SHA-256 hex digest", () => {
  const digest = "a".repeat(64);
  assert.equal(parseSetupInputs(raw({ expectedChecksum: digest.toUpperCase() })).expectedChecksum, digest);
  assert.throws(() => parseSetupInputs(raw({ expectedChecksum: "abc" })), /expectedChecksum/);
});

test("a blank version means the latest", () => {
  assert.equal(parseSetupInputs(raw({ version: " " })).version, "latest");
  assert.equal(parseSetupInputs(raw({ version: "v2026.11" })).version, "v2026.11");
});

test("the container runtime is auto unless it's docker or podman", () => {
  assert.equal(parseSetupInputs(raw({ containerRuntime: "" })).containerRuntime, "auto");
  assert.equal(parseSetupInputs(raw({ containerRuntime: "podman" })).containerRuntime, "podman");
  assert.throws(() => parseSetupInputs(raw({ containerRuntime: "containerd" })), /containerRuntime must be one of/);
});

function rawPlugins(overrides: Partial<RawInstallPluginsInputs> = {}): RawInstallPluginsInputs {
  return {
    plugins: "",
    pluginsList: "",
    authentication: "",
    serviceConnection: "",
    ciKey: "",
    teamUUID: "",
    userUUID: "",
    acceptSqlServerLicence: "",
    ...overrides,
  };
}

// As the GitHub Action's install-plugins does: nothing unless asked.
test("InstallLocallyPlugins installs nothing and reuses SetupLocally's sign-in by default", () => {
  const got = parseInstallPluginsInputs(rawPlugins());
  assert.equal(got.plugins, "none");
  assert.deepEqual(got.auth, { kind: "inherit" });
  assert.deepEqual(got.owner, {});
  assert.equal(got.acceptSqlServerLicence, false);
});

test("InstallLocallyPlugins applies the same plugin list rules as SetupLocally", () => {
  assert.throws(() => parseInstallPluginsInputs(rawPlugins({ plugins: "custom" })), /pluginsList is required/);
  assert.throws(() => parseInstallPluginsInputs(rawPlugins({ plugins: "all", pluginsList: "Microsoft.Storage" })), /must be empty unless plugins=custom/);
  assert.deepEqual(parseInstallPluginsInputs(rawPlugins({ plugins: "custom", pluginsList: "Microsoft.Storage\nMicrosoft.KeyVault" })).pluginsList, [
    "Microsoft.Storage",
    "Microsoft.KeyVault",
  ]);
});

test("InstallLocallyPlugins can sign in itself, with a service connection or a CI Key", () => {
  assert.deepEqual(parseInstallPluginsInputs(rawPlugins({ authentication: "serviceConnection", serviceConnection: "sc-id" })).auth, {
    kind: "serviceConnection",
    serviceConnection: "sc-id",
  });
  assert.throws(() => parseInstallPluginsInputs(rawPlugins({ authentication: "ciKey" })), /ciKey is required/);
  assert.throws(() => parseInstallPluginsInputs(rawPlugins({ authentication: "password" })), /authentication must be inherit/);
  assert.throws(() => parseInstallPluginsInputs(rawPlugins({ teamUUID: "t", userUUID: "u" })), /mutually exclusive/);
});
