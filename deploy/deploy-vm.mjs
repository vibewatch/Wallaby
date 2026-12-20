import { execFileSync } from "node:child_process";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing deployment setting: ${name}`);
  return value;
}

const commit = required("DEPLOY_COMMIT");
const image = required("DEPLOY_IMAGE");
if (!/^[a-f0-9]{40}$/.test(commit) || !/^ghcr\.io\/vibewatch\/wallaby@sha256:[a-f0-9]{64}$/.test(image)) {
  throw new Error("Deployment requires a full commit SHA and the Wallaby GHCR image digest");
}
/**
 * The AI text provider, from the production environment's WALLABY_AI_* variables and secret. Its
 * service principal lives in the Azure OpenAI resource's tenant, which is not the VM's, so it signs
 * in with a client secret rather than the VM's managed identity.
 */
const ai = {
  WALLABY_AI_PROVIDER: process.env.WALLABY_AI_PROVIDER,
  AZURE_OPENAI_ENDPOINT: process.env.WALLABY_AI_ENDPOINT,
  AZURE_OPENAI_DEPLOYMENT: process.env.WALLABY_AI_DEPLOYMENT,
  AZURE_TENANT_ID: process.env.WALLABY_AI_TENANT_ID,
  AZURE_CLIENT_ID: process.env.WALLABY_AI_CLIENT_ID,
  AZURE_CLIENT_SECRET: process.env.WALLABY_AI_CLIENT_SECRET,
};
const aiLines = Object.entries(ai).filter(([, value]) => value).map(([key, value]) => {
  if (/[\r\n]/.test(value)) throw new Error(`The AI setting ${key} must be a single line`);
  return `${key}=${value}\n`;
});
/**
 * Instance email goes through the vibewatch/sendmail send API on the same VM, reachable on the
 * webstack-apps bridge gateway, with this repository's SENDMAIL_TOKEN secret.
 */
const sendmailToken = process.env.SENDMAIL_TOKEN;
if (sendmailToken && !/^[A-Za-z0-9]{32,128}$/.test(sendmailToken)) throw new Error("SENDMAIL_TOKEN must be a single alphanumeric token");
const sendmailLines = sendmailToken ? ["SENDMAIL_URL=http://172.30.0.1:10025\n", `SENDMAIL_TOKEN=${sendmailToken}\n`] : [];
const applicationEnv = (process.env.APPLICATION_ENV || "").replace(/\n?$/, "\n") + aiLines.join("") + sendmailLines.join("");
const files = {
  "deploy.sh": readFileSync(new URL("deploy-vm.sh", import.meta.url)),
  "compose.yml": readFileSync(new URL("docker-compose.vm.yml", import.meta.url)),
  "backup.py": readFileSync(new URL("wallaby-backup.py", import.meta.url)),
  "backup-public-key.asc": readFileSync(new URL("backup-public-key.asc", import.meta.url)),
  "application.env": Buffer.from(applicationEnv),
  "registry-user": Buffer.from(required("REGISTRY_USER")),
  "registry-token": Buffer.from(required("REGISTRY_TOKEN")),
};
const script = [
  "#!/usr/bin/env bash",
  "set -Eeuo pipefail",
  "umask 077",
  'work=$(mktemp -d /tmp/wallaby-deploy.XXXXXXXX)',
  'trap \'rm -f -- "$work/deploy.sh" "$work/compose.yml" "$work/backup.py" "$work/backup-public-key.asc" "$work/application.env" "$work/registry-user" "$work/registry-token" "$work/staged.env" "$work/previous.caddy" "$work/wallaby.caddy" "$work/docker/config.json"; if [[ -d "$work/docker" ]]; then rmdir -- "$work/docker"; fi; rmdir -- "$work"\' EXIT',
  ...Object.entries(files).map(([name, bytes]) => `printf '%s' '${bytes.toString("base64")}' | base64 --decode > "$work/${name}"`),
  // Its own path, so the deployment can remove the earlier run-command scripts but not this one.
  `bash "$work/deploy.sh" '${image}' '${commit}' "$work" "$(readlink -f -- "$0")"`,
].join("\n");
const filename = join(required("RUNNER_TEMP"), "wallaby-run-command.sh");
writeFileSync(filename, script, { mode: 0o600 });
try {
  const result = execFileSync("az", [
    "vm", "run-command", "invoke",
    "--resource-group", required("AZURE_RESOURCE_GROUP"),
    "--name", required("AZURE_VM_NAME"),
    "--command-id", "RunShellScript",
    "--scripts", `@${filename}`,
    "--only-show-errors", "--output", "json",
  ], { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
  const messages = JSON.parse(result).value.map((item) => item.message || "").join("\n");
  console.log(messages);
  if (!messages.split(/\r?\n/).includes(`WALLABY_DEPLOY_OK ${commit}`)) {
    throw new Error("The VM did not confirm a healthy Wallaby deployment");
  }
} finally {
  unlinkSync(filename);
}
