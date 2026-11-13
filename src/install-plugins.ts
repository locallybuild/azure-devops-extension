import * as tl from "azure-pipelines-task-lib/task";

import { common, endpointParameter, report, run } from "./agent";
import { runInstallPlugins } from "./install-plugins-flow";
import { requestOidcToken } from "./shared/oidc";

report(
  runInstallPlugins(
    {
      ...common,
      setSecret: (value) => tl.setSecret(value),
      endpointScheme: (id) => tl.getEndpointAuthorizationScheme(id, true),
      endpointParameter,
      exec: (tool, args, options) => run(tool, args, { env: options?.env }),
    },
    { requestOidcToken },
  ),
);
