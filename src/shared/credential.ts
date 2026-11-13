// How `locally` signs in from an Azure Pipelines job: with an OIDC token
// requested for a service connection, or with a CI Key.

import { Authentication } from "./inputs";
import { OidcTokenRequest } from "./oidc";

// CredentialAgent is what requesting a credential needs from the agent.
export interface CredentialAgent {
  variable(name: string): string | undefined;
  // setSecret masks value in the logs.
  setSecret(value: string): void;
  endpointScheme(id: string): string | undefined;
  endpointParameter(id: string, key: string): string | undefined;
}

export interface CredentialDeps {
  requestOidcToken(req: OidcTokenRequest): Promise<string>;
}

// credential returns the environment `locally` signs in with: an OIDC token
// for the service connection, or the CI Key. It only ever goes to the CLI
// processes that sign in - never into a pipeline variable.
export async function credential(agent: CredentialAgent, deps: CredentialDeps, auth: Authentication): Promise<Record<string, string>> {
  if (auth.kind === "ciKey") {
    return { LOCALLY_CI_KEY: auth.ciKey };
  }

  const id = auth.serviceConnection;
  const scheme = agent.endpointScheme(id);
  if (scheme !== "WorkloadIdentityFederation") {
    throw new Error(
      `service connection ${id} uses ${scheme ?? "an unknown"} authentication: Locally needs an Azure Resource Manager service connection that uses Workload Identity Federation, or a CI Key`,
    );
  }
  const requestUri = agent.variable("System.OidcRequestUri");
  if (!requestUri) {
    throw new Error("System.OidcRequestUri isn't set: OIDC tokens need Azure DevOps Services (Azure DevOps Server doesn't issue them; use a CI Key there)");
  }
  const accessToken = agent.endpointParameter("SystemVssConnection", "AccessToken");
  if (!accessToken) {
    throw new Error("the job's access token isn't available, so no OIDC token can be requested");
  }
  agent.setSecret(accessToken);

  const token = await deps.requestOidcToken({ requestUri, serviceConnectionId: id, accessToken });
  agent.setSecret(token);
  return { LOCALLY_OIDC_TOKEN: token };
}
