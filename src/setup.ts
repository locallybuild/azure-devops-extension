import { lookup } from "node:dns/promises";
import { mkdir, readFile } from "node:fs/promises";

import * as tl from "azure-pipelines-task-lib/task";

import { common, endpointParameter, report, run, startBackground } from "./agent";
import { ciEndpointsURL, runSetup } from "./setup-flow";
import { resolveVersion } from "./shared/cli";
import { request } from "./shared/http";
import { installCLI } from "./shared/install";
import { requestOidcToken } from "./shared/oidc";

report(
  runSetup(
    {
      ...common,
      setVariable: (name, value) => tl.setVariable(name, value, false),
      setSecret: (value) => tl.setSecret(value),
      prependPath: (dir) => tl.prependPath(dir),
      which: (tool) => tl.which(tool, false) || undefined,
      endpointScheme: (id) => tl.getEndpointAuthorizationScheme(id, true),
      endpointParameter,
      exec: (tool, args, options) => run(tool, args, { env: options?.env }),
      startBackground,
    },
    {
      resolveVersion,
      installCLI,
      requestOidcToken,
      probeCI: async (caPath) => {
        const res = await request("GET", ciEndpointsURL, { ca: await readFile(caPath), timeoutMs: 5_000 });
        return res.status === 200;
      },
      resolveHost: async (name) => (await lookup(name, { family: 4 })).address,
      mkdir: async (dir) => {
        await mkdir(dir, { recursive: true });
      },
      readLog: (logPath) => readFile(logPath, "utf8"),
      readyTimeoutMs: 180_000,
      intervalMs: 2_000,
      dnsRetryMs: 1_000,
    },
  ),
);
