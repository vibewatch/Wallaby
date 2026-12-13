import { DefaultAzureCredential, type TokenCredential } from "@azure/identity";

/**
 * Microsoft Entra ID tokens for Azure AI services, for resources that do not use keys: a managed
 * identity on Azure (set AZURE_CLIENT_ID when the host has several), workload identity, a service
 * principal from the environment, or the Azure CLI in development.
 */
let credential: TokenCredential | null = null;

export function setAzureCredential(replacement: TokenCredential | null): void {
  credential = replacement;
}

export async function azureAccessToken(): Promise<string> {
  credential ??= new DefaultAzureCredential({ managedIdentityClientId: process.env.AZURE_CLIENT_ID?.trim() || undefined });
  const token = await credential.getToken("https://cognitiveservices.azure.com/.default");
  if (!token?.token) throw new Error("No Microsoft Entra ID token is available for Azure AI services");
  return token.token;
}
