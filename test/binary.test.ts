import { test } from "node:test";
import assert from "node:assert/strict";

import { binaryPlatform, checkBinaryMatches } from "../src/shared/binary";
import { CLITarget } from "../src/shared/cli";

// Headers as each format starts, padded: just enough for binaryPlatform.
function machO(cpuType: number): Buffer {
  const b = Buffer.alloc(64);
  b.writeUInt32LE(0xfeedfacf, 0); // MH_MAGIC_64, little-endian
  b.writeUInt32LE(cpuType, 4);
  return b;
}

function elf(machine: number): Buffer {
  const b = Buffer.alloc(64);
  b.write("\x7fELF", 0, "latin1");
  b[5] = 1; // little-endian
  b.writeUInt16LE(machine, 18);
  return b;
}

function pe(machine: number): Buffer {
  const b = Buffer.alloc(256);
  b.write("MZ", 0, "latin1");
  b.writeUInt32LE(0x80, 0x3c); // offset of the PE header
  b.write("PE\0\0", 0x80, "latin1");
  b.writeUInt16LE(machine, 0x84);
  return b;
}

test("binaryPlatform reads Mach-O, ELF and PE headers", () => {
  assert.deepEqual(binaryPlatform(machO(0x01000007)), { os: "darwin", arch: "amd64" });
  assert.deepEqual(binaryPlatform(machO(0x0100000c)), { os: "darwin", arch: "arm64" });
  assert.deepEqual(binaryPlatform(elf(62)), { os: "linux", arch: "amd64" });
  assert.deepEqual(binaryPlatform(elf(183)), { os: "linux", arch: "arm64" });
  assert.deepEqual(binaryPlatform(pe(0x8664)), { os: "windows", arch: "amd64" });
  assert.deepEqual(binaryPlatform(pe(0xaa64)), { os: "windows", arch: "arm64" });
});

test("binaryPlatform doesn't guess at something it doesn't recognise", () => {
  assert.equal(binaryPlatform(Buffer.from("#!/bin/sh\necho hi\n")), undefined);
  assert.deepEqual(binaryPlatform(machO(0x12)), { os: "darwin", arch: undefined });
});

const intelMac: CLITarget = { os: "darwin", arch: "amd64", binary: "locally" };

test("a binary built for the agent passes", () => {
  checkBinaryMatches(machO(0x01000007), intelMac, "https://example.test/locally.tar.gz");
});

// macOS reports this as "spawn Unknown system error -86", Linux as "Exec
// format error": neither says what's wrong.
test("a binary built for another CPU is refused, naming both", () => {
  assert.throws(
    () => checkBinaryMatches(machO(0x0100000c), intelMac, "https://example.test/locally_darwin_arm64.tar.gz"),
    /https:\/\/example\.test\/locally_darwin_arm64\.tar\.gz is built for darwin\/arm64, but this agent is darwin\/amd64/,
  );
});

test("a binary built for another OS is refused", () => {
  assert.throws(() => checkBinaryMatches(elf(62), intelMac, "u"), /built for linux\/amd64, but this agent is darwin\/amd64/);
});

// A universal binary, or a format this doesn't know, is left for the OS to
// judge.
test("a binary it can't read is let through", () => {
  checkBinaryMatches(Buffer.from("#!/bin/sh\n"), intelMac, "u");
  const fat = Buffer.alloc(64);
  fat.writeUInt32BE(0xcafebabe, 0);
  checkBinaryMatches(fat, intelMac, "u");
});
