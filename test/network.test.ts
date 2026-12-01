import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";

import { request, userAgent } from "../src/shared/http";
import { cliTarget, cliDownloadURL, resolveVersion, verifyChecksum } from "../src/shared/cli";
import { requestOidcToken } from "../src/shared/oidc";
import { waitUntilReady } from "../src/shared/ready";

interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

// serve starts a local HTTP server answering with handle, and records what it
// was sent.
async function serve(t: { after: (fn: () => void) => void }, handle: (req: Seen, res: http.ServerResponse) => void) {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const s = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body };
      seen.push(s);
      handle(s, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, seen };
}

test("cliTarget maps the agent's platform to a CLI build", () => {
  assert.deepEqual(cliTarget("linux", "x64"), { os: "linux", arch: "amd64", binary: "locally" });
  assert.deepEqual(cliTarget("darwin", "arm64"), { os: "darwin", arch: "arm64", binary: "locally" });
  assert.deepEqual(cliTarget("win32", "x64"), { os: "windows", arch: "amd64", binary: "locally.exe" });
  assert.throws(() => cliTarget("freebsd", "x64"), /Linux, macOS and Windows/);
  assert.throws(() => cliTarget("linux", "ia32"), /architecture/);
});

test("cliDownloadURL is get.locally.build's archive for the version and target", () => {
  assert.equal(
    cliDownloadURL("v2026.11", { os: "linux", arch: "amd64", binary: "locally" }),
    "https://get.locally.build/v1/cli/v2026.11/linux/amd64",
  );
});

test("a pinned version is used as given, without asking", async (t) => {
  const { base, seen } = await serve(t, (_req, res) => res.end("v9"));
  assert.equal(await resolveVersion("v2026.11", base), "v2026.11");
  assert.equal(seen.length, 0);
});

test("latest is resolved from get.locally.build", async (t) => {
  const { base, seen } = await serve(t, (_req, res) => res.end(" v2026.11\n"));
  assert.equal(await resolveVersion("latest", base), "v2026.11");
  assert.equal(seen[0].url, "/v1/cli/latest/version");
});

test("resolving latest fails clearly when the answer is unusable", async (t) => {
  const { base } = await serve(t, (_req, res) => {
    res.statusCode = 503;
    res.end("down");
  });
  await assert.rejects(resolveVersion("latest", base), /HTTP 503.*pinned version/s);
});

test("verifyChecksum accepts the archive's SHA-256 and refuses anything else", () => {
  const archive = Buffer.from("archive bytes");
  const digest = createHash("sha256").update(archive).digest("hex");
  verifyChecksum(archive, digest);
  verifyChecksum(archive, `${digest.toUpperCase()}  locally.tar.gz\n`);
  assert.throws(() => verifyChecksum(archive, "0".repeat(64)), /checksum mismatch/);
});

// As azure-identity's AzurePipelinesCredential does.
test("the OIDC token is requested for the service connection with the job's access token", async (t) => {
  const { base, seen } = await serve(t, (_req, res) => res.end(JSON.stringify({ oidcToken: "the.oidc.token" })));

  const token = await requestOidcToken({
    requestUri: `${base}/project/_apis/distributedtask/hubs/build/plans/p/jobs/j/oidctoken`,
    serviceConnectionId: "sc-id",
    accessToken: "job-token",
  });

  assert.equal(token, "the.oidc.token");
  const req = seen[0];
  assert.equal(req.method, "POST");
  const url = new URL(req.url, base);
  assert.equal(url.searchParams.get("api-version"), "7.1");
  assert.equal(url.searchParams.get("serviceConnectionId"), "sc-id");
  assert.equal(req.headers.authorization, "Bearer job-token");
  assert.equal(req.headers["x-tfs-fedauthredirect"], "Suppress");
});

// The common mistake: the service connection isn't referenced by the job, or
// doesn't use Workload Identity Federation. Azure DevOps says which.
test("a refused OIDC token request passes on Azure DevOps' reason", async (t) => {
  const { base } = await serve(t, (_req, res) => {
    res.statusCode = 400;
    res.end(JSON.stringify({ message: "There is no explicit reference to service connection sc-id from current stage" }));
  });

  await assert.rejects(
    requestOidcToken({ requestUri: `${base}/oidctoken`, serviceConnectionId: "sc-id", accessToken: "job-token" }),
    /HTTP 400.*There is no explicit reference to service connection/s,
  );
});

test("an OIDC token response without a token is refused", async (t) => {
  const { base } = await serve(t, (_req, res) => res.end("{}"));
  await assert.rejects(
    requestOidcToken({ requestUri: `${base}/oidctoken`, serviceConnectionId: "sc-id", accessToken: "job-token" }),
    /no oidcToken/,
  );
});

test("request returns the status and body, following nothing", async (t) => {
  const { base } = await serve(t, (_req, res) => {
    res.statusCode = 418;
    res.end("teapot");
  });
  const got = await request("GET", `${base}/x`);
  assert.equal(got.status, 418);
  assert.equal(got.body.toString(), "teapot");
});

test("waitUntilReady returns once the probe succeeds", async () => {
  let calls = 0;
  await waitUntilReady({
    probe: async () => ++calls >= 3,
    exited: () => undefined,
    timeoutMs: 5000,
    intervalMs: 1,
  });
  assert.equal(calls, 3);
});

// `locally ci` exiting (it couldn't sign in, say) is reported straight away,
// rather than after waiting out the timeout.
test("waitUntilReady stops as soon as locally ci exits", async () => {
  await assert.rejects(
    waitUntilReady({ probe: async () => false, exited: () => 1, timeoutMs: 60_000, intervalMs: 1 }),
    /exited with code 1/,
  );
});

test("waitUntilReady gives up after the timeout", async () => {
  await assert.rejects(
    waitUntilReady({ probe: async () => false, exited: () => undefined, timeoutMs: 20, intervalMs: 5 }),
    /did not become ready/,
  );
});

// A running child process's exitCode is null, not undefined.
test("waitUntilReady treats a null exit code as still running", async () => {
  let calls = 0;
  await waitUntilReady({ probe: async () => ++calls >= 2, exited: () => null, timeoutMs: 5000, intervalMs: 1 });
  assert.equal(calls, 2);
});

test("the user agent carries the extension's version", () => {
  // npm test runs from the repository root.
  const { version } = JSON.parse(readFileSync("vss-extension.json", "utf8"));
  assert.equal(userAgent, `locally-azure-devops/${version}`);
});

test("each task's version is the extension's", () => {
  const { version } = JSON.parse(readFileSync("vss-extension.json", "utf8"));
  for (const task of ["SetupLocallyV1", "InstallLocallyPluginsV1", "TeardownLocallyV1", "SaveLocallySnapshotV1", "LoadLocallySnapshotV1"]) {
    const { version: v } = JSON.parse(readFileSync(`tasks/${task}/task.json`, "utf8"));
    assert.equal(`${v.Major}.${v.Minor}.${v.Patch}`, version, `tasks/${task}/task.json`);
  }
});
