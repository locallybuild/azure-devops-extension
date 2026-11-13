import { request } from "./http";

export interface OidcTokenRequest {
  // requestUri is System.OidcRequestUri.
  requestUri: string;
  // serviceConnectionId is the Azure Resource Manager service connection the
  // token is for. It must use Workload Identity Federation, and be referenced
  // by this task's input so Azure DevOps lets the job use it.
  serviceConnectionId: string;
  // accessToken is the job's access token (the SystemVssConnection's).
  accessToken: string;
}

// requestOidcToken asks Azure DevOps for an OIDC token for the service
// connection, as azure-identity's AzurePipelinesCredential does.
export async function requestOidcToken(req: OidcTokenRequest): Promise<string> {
  const url = new URL(req.requestUri);
  url.searchParams.set("api-version", "7.1");
  url.searchParams.set("serviceConnectionId", req.serviceConnectionId);

  const res = await request("POST", url.toString(), {
    headers: {
      Authorization: `Bearer ${req.accessToken}`,
      "Content-Type": "application/json",
      "X-TFS-FedAuthRedirect": "Suppress",
    },
  });
  const text = res.body.toString();
  if (res.status !== 200) {
    throw new Error(`requesting an OIDC token for service connection ${req.serviceConnectionId}: HTTP ${res.status}: ${azureDevOpsMessage(text)}`);
  }
  let token: unknown;
  try {
    token = (JSON.parse(text) as { oidcToken?: unknown }).oidcToken;
  } catch {
    token = undefined;
  }
  if (typeof token !== "string" || token === "") {
    throw new Error(`requesting an OIDC token for service connection ${req.serviceConnectionId}: the response had no oidcToken`);
  }
  return token;
}

// azureDevOpsMessage returns the message from an Azure DevOps error body,
// or the body itself.
function azureDevOpsMessage(body: string): string {
  try {
    const message = (JSON.parse(body) as { message?: unknown }).message;
    if (typeof message === "string" && message !== "") {
      return message;
    }
  } catch {
    // Not JSON: fall through.
  }
  return body.trim() || "(no body)";
}
