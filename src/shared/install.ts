import { execFile } from "node:child_process";
import { chmod, open, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { CLITarget, cliDownloadURL, getLocallyBase, verifyChecksum } from "./cli";
import { checkBinaryMatches } from "./binary";
import { Response, request } from "./http";

const execFileAsync = promisify(execFile);

// installCLI downloads the CLI for version and target into dir, verifies it
// against expectedChecksum (or, without one, the archive checksum published
// beside it), extracts it, and returns the CLI's path.
export async function installCLI(
  version: string,
  target: CLITarget,
  dir: string,
  expectedChecksum?: string,
  base: string = getLocallyBase,
): Promise<string> {
  const url = cliDownloadURL(version, target, base);
  // We verify the downloaded .tar.gz, so the comparison is with the archive's
  // checksum (/archive-sha256), not /sha256, which is the binary's.
  const expected = expectedChecksum ?? (await download(`${url}/archive-sha256`)).toString();
  return installCLIFrom(url, target, dir, expected);
}

// installCLIFrom downloads the CLI archive at url into dir, verifies it
// against expectedChecksum, extracts it, and returns the CLI's path.
async function installCLIFrom(url: string, target: CLITarget, dir: string, expectedChecksum: string): Promise<string> {
  const archive = await download(url);
  verifyChecksum(archive, expectedChecksum);

  // tar works out whether it's a .tar.gz or a .zip from its contents.
  const archivePath = path.join(dir, "locally-archive");
  await writeFile(archivePath, archive);
  // tar ships with every supported agent, Windows 10 and later included, and
  // works out the format itself: a .tar.gz everywhere, and a .zip too where
  // tar is bsdtar (Windows and macOS). No shell is involved: the arguments
  // are passed as they are.
  await execFileAsync("tar", ["-xf", archivePath, "-C", dir]);

  const cli = path.join(dir, target.binary);
  checkBinaryMatches(await readHeader(cli), target, url);
  if (target.os !== "windows") {
    await chmod(cli, 0o755);
  }
  return cli;
}

// readHeader returns the first 4 KiB of the file at file.
async function readHeader(file: string): Promise<Buffer> {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

// download GETs url, following up to five redirects, and returns the body of
// a 200. A redirect may not go from https to http.
async function download(url: string): Promise<Buffer> {
  let current = new URL(url);
  for (let hop = 0; hop <= 5; hop++) {
    let res: Response;
    try {
      res = await request("GET", current.toString(), { timeoutMs: 120_000 });
    } catch (err) {
      throw new Error(`downloading ${current.origin}${current.pathname}: ${(err as Error).message}`);
    }
    if (res.status >= 300 && res.status < 400 && res.location) {
      const next = new URL(res.location, current);
      if (current.protocol === "https:" && next.protocol !== "https:") {
        throw new Error(`downloading ${url}: refusing a redirect from https to ${next.protocol}`);
      }
      current = next;
      continue;
    }
    if (res.status !== 200) {
      throw new Error(`downloading ${current.origin}${current.pathname}: HTTP ${res.status}`);
    }
    return res.body;
  }
  throw new Error(`downloading ${url}: too many redirects`);
}
