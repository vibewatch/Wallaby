import { hostPermission, instanceUrl } from "./api";
import { api } from "./browser";
import { send } from "./messages";
import { element, messageOf, showStatus } from "./ui";

const form = element("form", HTMLFormElement);
const address = element("#instance", HTMLInputElement);
const token = element("#token", HTMLInputElement);
const reveal = element("#reveal", HTMLButtonElement);
const connect = element("#connect", HTMLButtonElement);
const disconnect = element("#disconnect", HTMLButtonElement);
const account = element("#account", HTMLElement);
const label = element("#connection-label", HTMLElement);
const connectLabel = element("#connect-label", HTMLElement);
const tokenHelp = element("#token-help", HTMLAnchorElement);

function connectionState(baseUrl?: string) {
  account.textContent = baseUrl ? `Connected to ${baseUrl}` : "Your library, wherever you browse.";
  label.textContent = baseUrl ? "Connected" : "Not connected";
  connectLabel.textContent = baseUrl ? "Update connection" : "Connect your library";
  document.body.dataset.connected = String(Boolean(baseUrl));
  disconnect.hidden = !baseUrl;
  if (baseUrl) {
    address.value = baseUrl;
    tokenHelp.href = `${baseUrl}/entries/settings`;
    tokenHelp.hidden = false;
  } else {
    tokenHelp.hidden = true;
    tokenHelp.removeAttribute("href");
  }
}

function setBusy(value: boolean) {
  connect.disabled = value;
  disconnect.disabled = value;
  connect.classList.toggle("loading", value);
}

reveal.addEventListener("click", () => {
  const show = token.type === "password";
  token.type = show ? "text" : "password";
  reveal.setAttribute("aria-pressed", String(show));
  reveal.setAttribute("aria-label", show ? "Hide token" : "Show token");
  reveal.title = show ? "Hide token" : "Show token";
});

address.addEventListener("input", () => {
  try {
    tokenHelp.href = `${instanceUrl(address.value)}/entries/settings`;
    tokenHelp.hidden = false;
  } catch {
    tokenHelp.hidden = true;
    tokenHelp.removeAttribute("href");
  }
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void (async () => {
    setBusy(true);
    try {
      const baseUrl = instanceUrl(address.value);
      const granted = await api.permissions.request({ origins: [hostPermission(baseUrl)] });
      if (!granted) throw new Error("Site access was not granted. Allow your Wallaby instance to connect.");
      showStatus("Checking your instance and API token…", "loading");
      const result = await send({ type: "connect", baseUrl, token: token.value });
      token.value = "";
      token.type = "password";
      connectionState(result.baseUrl);
      if (result.warning) showStatus(`Connected. ${result.warning}`, "warning");
      else showStatus("Connected. Open an article, then click the Wallaby toolbar icon.", "success");
    } catch (error) { showStatus(messageOf(error), "error"); }
    finally { setBusy(false); }
  })();
});

disconnect.addEventListener("click", () => {
  setBusy(true);
  void send({ type: "disconnect" }).then((result) => {
    token.value = "";
    connectionState();
    if (result.warning) showStatus(`Disconnected. The saved token was removed. ${result.warning}`, "warning");
    else showStatus("Disconnected. The saved token and instance permission have been removed. You can also revoke the token in Wallaby Settings.", "info");
  }).catch((error: unknown) => showStatus(messageOf(error), "error"))
    .finally(() => setBusy(false));
});

void send({ type: "connection" }).then(({ baseUrl }) => connectionState(baseUrl))
  .catch((error: unknown) => showStatus(messageOf(error), "error"));
