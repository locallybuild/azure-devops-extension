// Sets the extension's version everywhere it's recorded, for a release:
// vss-extension.json, each task's task.json, the User-Agent in
// src/shared/http.ts, and CHANGELOG.md's "Unreleased" heading.
//
//   node scripts/set-version.mjs 1.0.1
//
// A task's major version is in its folder's name (SetupLocallyV1), so a new
// major version means new task folders, not this script.
import { readFileSync, writeFileSync } from "node:fs";

import { tasks } from "./tasks.mjs";

const version = process.argv[2] ?? "";
const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
if (!match) {
  fail(`usage: node scripts/set-version.mjs <major.minor.patch>, got "${version}"`);
}
const [major, minor, patch] = match.slice(1).map(Number);

const manifest = readJSON("vss-extension.json");
if (compare([major, minor, patch], manifest.version.split(".").map(Number)) <= 0) {
  fail(`${version} isn't newer than vss-extension.json's ${manifest.version}: the Marketplace takes each version once, and only a newer one.`);
}

// Agents cache a task by its version, so each task's version moves with the
// extension's: otherwise an agent that has run the old one keeps running it.
const taskFiles = Object.keys(tasks).map((task) => {
  const path = `tasks/${task}/task.json`;
  const json = readJSON(path);
  if (json.version.Major !== major) {
    fail(`${path} is major version ${json.version.Major}, not ${major}. A new major version needs new task folders (V${major}).`);
  }
  return { path, json };
});

const httpPath = "src/shared/http.ts";
const http = readFileSync(httpPath, "utf8");
const userAgent = /(export const userAgent = "locally-azure-devops\/)[^"]*(";)/;
if (!userAgent.test(http)) {
  fail(`couldn't find the userAgent in ${httpPath}`);
}

// Everything's checked, so nothing is left half-changed.
manifest.version = version;
writeJSON("vss-extension.json", manifest);
for (const { path, json } of taskFiles) {
  json.version = { Major: major, Minor: minor, Patch: patch };
  writeJSON(path, json);
}
writeFileSync(httpPath, http.replace(userAgent, `$1${version}$2`));

const changelog = readFileSync("CHANGELOG.md", "utf8");
if (/^## Unreleased$/m.test(changelog)) {
  writeFileSync("CHANGELOG.md", changelog.replace(/^## Unreleased$/m, `## ${version}`));
} else {
  console.warn(`CHANGELOG.md has no "## Unreleased" section, so it has no entry for ${version}.`);
}

console.log(`set the version to ${version}`);

function readJSON(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJSON(path, value) {
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
}

function compare(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
