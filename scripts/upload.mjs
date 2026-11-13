// Uploads the tasks straight to one Azure DevOps organization, without a
// Marketplace publisher, so pipelines there can use SetupLocally@1,
// InstallLocallyPlugins@1 and TeardownLocally@1. Run `npm run upload`, which builds them first.
//
//   LOCALLY_ADO_ORG_URL  the organization, e.g. https://dev.azure.com/<organization>
//   LOCALLY_ADO_PAT      a personal access token with the Agent Pools (Read &
//                        manage) scope
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { tasks } from "./tasks.mjs";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

const orgURL = process.env.LOCALLY_ADO_ORG_URL;
const pat = process.env.LOCALLY_ADO_PAT;
if (!orgURL || !pat) {
  console.error("Set LOCALLY_ADO_ORG_URL (e.g. https://dev.azure.com/<organization>) and LOCALLY_ADO_PAT (a personal access token with the Agent Pools (Read & manage) scope).");
  process.exit(1);
}

// The token goes in tfx's arguments, so a failure is reported without them:
// Node's error for a failed child process includes its whole command line.
const auth = ["--service-url", orgURL, "--auth-type", "pat", "--token", pat, "--no-prompt"];

for (const task of Object.keys(tasks)) {
  const { id, name, version } = JSON.parse(readFileSync(`tasks/${task}/task.json`, "utf8"));
  const v = `${version.Major}.${version.Minor}.${version.Patch}`;

  // An organization refuses a second upload of the same version of a task,
  // --overwrite or not, so a task whose version is already there is skipped.
  if ((await uploadedVersions(id)).includes(v)) {
    console.log(`${name} ${v} is already uploaded: skipping it. If you've changed it, bump Patch in tasks/${task}/task.json.`);
    continue;
  }

  // The task's code is bundled into index.js; the task lib it needs at runtime
  // is installed beside it, as the task's package-lock.json pins it.
  run(npm, ["ci", "--omit=dev", "--ignore-scripts", "--no-fund", "--no-audit"], { cwd: `tasks/${task}` }, `installing ${name}'s dependencies`);
  console.log(`Uploading ${name} ${v} to ${orgURL}`);
  run(npx, ["tfx", "build", "tasks", "upload", "--task-path", `tasks/${task}`, ...auth], {}, `uploading ${name} ${v}`);
}

// uploadedVersions returns the versions of the task with id that are in the
// organization, as "major.minor.patch".
async function uploadedVersions(id) {
  const url = `${orgURL.replace(/\/+$/, "")}/_apis/distributedtask/tasks/${id}?api-version=7.1`;
  const res = await fetch(url, {
    headers: { Authorization: `Basic ${Buffer.from(`:${pat}`).toString("base64")}`, Accept: "application/json" },
    redirect: "manual",
  });
  if (res.status === 404) {
    return [];
  }
  if (res.status !== 200 || !(res.headers.get("content-type") ?? "").includes("json")) {
    // A sign-in page instead of JSON means the token wasn't accepted.
    console.error(`checking which versions of task ${id} are uploaded: HTTP ${res.status}. Check LOCALLY_ADO_ORG_URL, and that LOCALLY_ADO_PAT is valid with the Agent Pools (Read & manage) scope.`);
    process.exit(1);
  }
  const body = await res.json();
  return (body.value ?? []).map((t) => `${t.version.major}.${t.version.minor}.${t.version.patch}`);
}

function run(tool, args, options, what) {
  try {
    execFileSync(tool, args, { stdio: "inherit", ...options });
  } catch (err) {
    console.error(`${what} failed (${err.status !== null && err.status !== undefined ? `exit code ${err.status}` : err.code ?? "unknown error"}): see the output above.`);
    process.exit(1);
  }
}
