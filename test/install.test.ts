import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import http from "node:http";
import { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { installCLI } from "../src/shared/install";
import { CLITarget } from "../src/shared/cli";

const linux: CLITarget = { os: "linux", arch: "amd64", binary: "locally" };

// fakeArchive builds a .tar.gz holding a `locally` file, as releases do.
function fakeArchive(): Buffer {
  const dir = mkdtempSync(path.join(os.tmpdir(), "locally-archive-"));
  mkdirSync(path.join(dir, "content"));
  writeFileSync(path.join(dir, "content", "locally"), "#!/bin/sh\necho fake\n");
  writeFileSync(path.join(dir, "content", "LICENSE"), "licence");
  execFileSync("tar", ["-czf", path.join(dir, "locally.tar.gz"), "-C", path.join(dir, "content"), "locally", "LICENSE"]);
  return readFileSync(path.join(dir, "locally.tar.gz"));
}

// serveRelease serves archive at /v1/cli/<v>/linux/amd64 - via a redirect, as
// a CDN might - and its checksum at .../archive-sha256.
async function serveRelease(t: { after: (fn: () => void) => void }, archive: Buffer, checksum: string) {
  const server = http.createServer((req, res) => {
    switch (req.url) {
      case "/v1/cli/v2026.11/linux/amd64":
        res.statusCode = 302;
        res.setHeader("Location", "/cdn/locally.tar.gz");
        res.end();
        return;
      case "/cdn/locally.tar.gz":
        res.end(archive);
        return;
      case "/v1/cli/v2026.11/linux/amd64/archive-sha256":
        res.end(`${checksum}  locally.tar.gz\n`);
        return;
      default:
        res.statusCode = 404;
        res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("the CLI is downloaded, verified against the archive's checksum, and extracted executable", async (t) => {
  const archive = fakeArchive();
  const base = await serveRelease(t, archive, createHash("sha256").update(archive).digest("hex"));
  const dir = mkdtempSync(path.join(os.tmpdir(), "locally-cli-"));

  const cli = await installCLI("v2026.11", linux, dir, undefined, base);

  assert.equal(cli, path.join(dir, "locally"));
  assert.equal(readFileSync(cli, "utf8"), "#!/bin/sh\necho fake\n");
  if (process.platform !== "win32") {
    assert.ok(statSync(cli).mode & 0o100, "the CLI isn't executable");
  }
});

test("a download that doesn't match the published checksum is refused", async (t) => {
  const base = await serveRelease(t, fakeArchive(), "0".repeat(64));
  const dir = mkdtempSync(path.join(os.tmpdir(), "locally-cli-"));
  await assert.rejects(installCLI("v2026.11", linux, dir, undefined, base), /checksum mismatch/);
});

// An expected checksum is verified out-of-band, so it's used instead of the
// one published next to the archive.
test("an expected checksum takes precedence over the published one", async (t) => {
  const archive = fakeArchive();
  const base = await serveRelease(t, archive, createHash("sha256").update(archive).digest("hex"));
  const dir = mkdtempSync(path.join(os.tmpdir(), "locally-cli-"));
  await assert.rejects(installCLI("v2026.11", linux, dir, "f".repeat(64), base), /checksum mismatch/);
});

test("a version that doesn't exist fails clearly", async (t) => {
  const base = await serveRelease(t, fakeArchive(), "0".repeat(64));
  const dir = mkdtempSync(path.join(os.tmpdir(), "locally-cli-"));
  await assert.rejects(installCLI("v1999.01", linux, dir, undefined, base), /HTTP 404/);
});

// Windows builds also ship as a .zip. bsdtar (Windows' and macOS' tar) reads
// those as well as a .tar.gz, so either extracts on those agents.
test("a .zip archive is extracted where tar is bsdtar", { skip: process.platform === "linux" ? "GNU tar doesn't read .zip" : false }, async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "locally-zip-"));
  mkdirSync(path.join(dir, "content"));
  writeFileSync(path.join(dir, "content", "locally"), "#!/bin/sh\necho zipped\n");
  execFileSync("tar", ["-a", "-cf", path.join(dir, "locally.zip"), "-C", path.join(dir, "content"), "locally"]);
  const zip = readFileSync(path.join(dir, "locally.zip"));
  assert.equal(zip.subarray(0, 2).toString(), "PK", "the test archive isn't a zip");

  const base = await serveRelease(t, zip, createHash("sha256").update(zip).digest("hex"));

  const cli = await installCLI("v2026.11", linux, mkdtempSync(path.join(os.tmpdir(), "locally-cli-")), undefined, base);
  assert.equal(readFileSync(cli, "utf8"), "#!/bin/sh\necho zipped\n");
});
