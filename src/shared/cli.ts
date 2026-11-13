import { createHash } from "node:crypto";

import { request } from "./http";

export const getLocallyBase = "https://get.locally.build";

export interface CLITarget {
  os: "linux" | "darwin" | "windows";
  arch: "amd64" | "arm64";
  binary: "locally" | "locally.exe";
}

// cliTarget is the CLI build for an agent's platform and architecture (as
// process.platform and process.arch give them).
export function cliTarget(platform: string, arch: string): CLITarget {
  let os: CLITarget["os"];
  switch (platform) {
    case "linux":
      os = "linux";
      break;
    case "darwin":
      os = "darwin";
      break;
    case "win32":
      os = "windows";
      break;
    default:
      throw new Error(`Locally runs on Linux, macOS and Windows agents (this one is ${platform})`);
  }
  let cliArch: CLITarget["arch"];
  switch (arch) {
    case "x64":
      cliArch = "amd64";
      break;
    case "arm64":
      cliArch = "arm64";
      break;
    default:
      throw new Error(`Locally doesn't support this agent's architecture (${arch}): use an x64 or arm64 agent`);
  }
  return { os, arch: cliArch, binary: os === "windows" ? "locally.exe" : "locally" };
}

export function cliDownloadURL(version: string, target: CLITarget, base = getLocallyBase): string {
  return `${base}/v1/cli/${version}/${target.os}/${target.arch}`;
}

// resolveVersion returns version, or for "latest" the version
// get.locally.build currently serves.
export async function resolveVersion(version: string, base = getLocallyBase): Promise<string> {
  if (version !== "latest") {
    return version;
  }
  const url = `${base}/v1/cli/latest/version`;
  let res;
  try {
    res = await request("GET", url);
  } catch (err) {
    throw new Error(`resolving the latest version from ${url}: ${(err as Error).message}. Set a pinned version as a workaround.`);
  }
  const resolved = res.body.toString().trim();
  if (res.status !== 200) {
    throw new Error(`${url} returned HTTP ${res.status}. Set a pinned version as a workaround.`);
  }
  if (!resolved) {
    throw new Error(`${url} returned an empty version. Set a pinned version as a workaround.`);
  }
  return resolved;
}

// verifyChecksum checks archive against expected: a SHA-256 hex digest,
// optionally followed by a filename, as sha256sum prints it.
export function verifyChecksum(archive: Buffer, expected: string): void {
  const want = expected.trim().split(/\s+/)[0].toLowerCase();
  const got = createHash("sha256").update(archive).digest("hex");
  if (want !== got) {
    throw new Error(`CLI checksum mismatch (expected ${want}, got ${got})`);
  }
}
