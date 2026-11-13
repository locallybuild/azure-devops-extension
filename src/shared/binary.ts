// Working out which OS and CPU an executable was built for, from its header,
// so a CLI build for the wrong platform is refused with a clear message.
// Otherwise it only fails when it's run, as "spawn Unknown system error -86"
// on macOS or "Exec format error" on Linux.

import { CLITarget } from "./cli";

export interface BinaryPlatform {
  os: CLITarget["os"];
  // arch is undefined for a CPU this doesn't know.
  arch?: CLITarget["arch"];
}

// binaryPlatform reads a Mach-O, ELF or PE header. It returns undefined for
// anything else, a universal (fat) Mach-O included.
export function binaryPlatform(header: Buffer): BinaryPlatform | undefined {
  if (header.length >= 8) {
    const magic = header.readUInt32LE(0);
    if (magic === 0xfeedfacf || magic === 0xfeedface) {
      switch (header.readUInt32LE(4)) {
        case 0x01000007:
          return { os: "darwin", arch: "amd64" };
        case 0x0100000c:
          return { os: "darwin", arch: "arm64" };
        default:
          return { os: "darwin", arch: undefined };
      }
    }
  }

  if (header.length >= 20 && header.toString("latin1", 0, 4) === "\x7fELF") {
    const machine = header[5] === 2 ? header.readUInt16BE(18) : header.readUInt16LE(18);
    switch (machine) {
      case 62:
        return { os: "linux", arch: "amd64" };
      case 183:
        return { os: "linux", arch: "arm64" };
      default:
        return { os: "linux", arch: undefined };
    }
  }

  if (header.length >= 0x40 && header.toString("latin1", 0, 2) === "MZ") {
    const offset = header.readUInt32LE(0x3c);
    if (header.length >= offset + 6 && header.toString("latin1", offset, offset + 4) === "PE\0\0") {
      switch (header.readUInt16LE(offset + 4)) {
        case 0x8664:
          return { os: "windows", arch: "amd64" };
        case 0xaa64:
          return { os: "windows", arch: "arm64" };
        default:
          return { os: "windows", arch: undefined };
      }
    }
  }

  return undefined;
}

// checkBinaryMatches throws when header says the CLI downloaded from source
// was built for another platform than target. One it can't read is left for
// the OS to judge.
export function checkBinaryMatches(header: Buffer, target: CLITarget, source: string): void {
  const built = binaryPlatform(header);
  if (!built) {
    return;
  }
  const wrongOS = built.os !== target.os;
  const wrongArch = built.arch !== undefined && built.arch !== target.arch;
  if (wrongOS || wrongArch) {
    throw new Error(
      `the CLI from ${source} is built for ${built.os}/${built.arch ?? "an unknown CPU"}, but this agent is ${target.os}/${target.arch}: use the ${target.os}/${target.arch} build`,
    );
  }
}
