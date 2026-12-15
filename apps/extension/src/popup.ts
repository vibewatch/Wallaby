import { articleUrl, tagLabels, type SavedEntry } from "./api";
import { api } from "./browser";
import { send } from "./messages";
import { youtubeVideoId } from "./youtube";
import { element, icon, messageOf, showStatus, waitingText } from "./ui";

const form = element("form", HTMLFormElement);
const title = element("#title", HTMLTextAreaElement);
const tagInput = element("#tags", HTMLInputElement);
const chips = element("#chips", HTMLUListElement);
const starred = element("#starred", HTMLInputElement);
const archive = element("#archive", HTMLInputElement);
const capture = element("#capture", HTMLInputElement);
const captureRow = element("#capture-row", HTMLElement);
const submit = element("#save", HTMLButtonElement);
const submitLabel = element("#save-label", HTMLElement);
const reader = element("#reader", HTMLButtonElement);
const remove = element("#remove", HTMLButtonElement);
const confirmRemove = element("#confirm-remove", HTMLButtonElement);
const removal = element("#removal", HTMLElement);
const retry = element("#retry", HTMLButtonElement);
const host = element("#host", HTMLElement);
const favicon = element("#favicon", HTMLElement);
const savedBadge = element("#saved-badge", HTMLElement);
const skeleton = element("#skeleton", HTMLElement);
const onboarding = element("#onboarding", HTMLElement);
const instanceChip = element("#instance-chip", HTMLElement);
const pendingNote = element("#pending", HTMLElement);
let entry: SavedEntry | null = null;
let tab: chrome.tabs.Tab | undefined;
let url = "";
let ready = false;
let tags: string[] = [];

function busy(value: boolean) {
  for (const input of form.querySelectorAll("input, button, textarea")) {
    if (input instanceof HTMLInputElement || input instanceof HTMLButtonElement || input instanceof HTMLTextAreaElement) input.disabled = value;
  }
  for (const button of [remove, confirmRemove, reader, retry]) button.disabled = value;
  form.setAttribute("aria-busy", String(value));
  submit.classList.toggle("loading", value);
}

// ---- Tags as chips ---------------------------------------------------------

function renderTags() {
  chips.replaceChildren(...tags.map((label) => {
    const item = document.createElement("li");
    item.className = "chip";
    const text = document.createElement("span");
    text.textContent = label;
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "chip-remove";
    dismiss.setAttribute("aria-label", `Remove ${label}`);
    dismiss.append(icon("close"));
    dismiss.addEventListener("click", () => {
      tags = tags.filter((tag) => tag !== label);
      renderTags();
      tagInput.focus();
    });
    item.append(text, dismiss);
    return item;
  }));
}

/** Moves typed text into chips; case-insensitive duplicates are skipped. */
function commitTags() {
  const added = tagLabels(tagInput.value);
  tagInput.value = "";
  for (const label of added) {
    if (!tags.some((tag) => tag.toLowerCase() === label.toLowerCase())) tags.push(label);
  }
  if (added.length) renderTags();
}

tagInput.addEventListener("keydown", (event) => {
  if ((event.key === "Enter" || event.key === ",") && tagInput.value.trim()) {
    event.preventDefault();
    commitTags();
  } else if (event.key === "Backspace" && !tagInput.value && tags.length) {
    tags = tags.slice(0, -1);
    renderTags();
  }
});
tagInput.addEventListener("input", (event) => {
  // Picking a suggestion from the datalist replaces the text in one step.
  if (tagInput.value.includes(",") || (event instanceof InputEvent && event.inputType === "insertReplacementText")) commitTags();
});
tagInput.addEventListener("blur", commitTags);
element("#tag-box", HTMLElement).addEventListener("click", (event) => { if (event.target === event.currentTarget) tagInput.focus(); });

// Titles are a single line; Enter saves rather than adding a newline.
title.addEventListener("keydown", (event) => {
  if (event.key === "Enter") { event.preventDefault(); form.requestSubmit(); }
});

// ---- Saves waiting for the instance ------------------------------------------

function showWaiting(pending?: number, failed?: { title: string; message: string }[]) {
  pendingNote.textContent = waitingText(pending, failed);
  pendingNote.hidden = !pendingNote.textContent;
}

// ---- Page preview ------------------------------------------------------------

function showPage(address: string) {
  const hostname = new URL(address).hostname.replace(/^www\./, "");
  host.textContent = hostname;
  // Only an inline favicon is shown: fetching a remote one would contact the site from the extension.
  const icon = tab?.favIconUrl;
  if (icon && icon.startsWith("data:image/")) {
    const image = document.createElement("img");
    image.src = icon;
    image.alt = "";
    favicon.replaceChildren(image);
  } else {
    let hash = 0;
    for (const character of hostname) hash = (hash * 31 + character.charCodeAt(0)) % 360;
    favicon.textContent = (hostname[0] ?? "w").toUpperCase();
    favicon.style.setProperty("--hue", String(hash));
  }
}

function display(value: SavedEntry | null) {
  entry = value;
  title.value = value?.title ?? tab?.title ?? "";
  tags = [...(value?.tags ?? [])];
  tagInput.value = "";
  renderTags();
  starred.checked = value?.starred ?? false;
  archive.checked = value?.archived ?? false;
  submitLabel.textContent = value ? "Update article" : "Save article";
  savedBadge.hidden = !value;
  reader.hidden = !value;
  remove.hidden = !value;
  captureRow.hidden = Boolean(value);
  capture.checked = false;
  removal.hidden = true;
  document.body.dataset.state = value ? "saved" : "new";
}

async function initialize() {
  ready = false;
  retry.hidden = true;
  form.hidden = true;
  onboarding.hidden = true;
  skeleton.hidden = false;
  busy(true);
  showStatus("Finding your place…", "loading");
  try {
    const connection = await send({ type: "connection" });
    if (!connection.baseUrl) {
      showStatus("");
      onboarding.hidden = false;
      document.body.dataset.state = "disconnected";
      return;
    }
    element("#instance-host", HTMLElement).textContent = new URL(connection.baseUrl).host;
    instanceChip.title = `Connected to ${connection.baseUrl}`;
    instanceChip.hidden = false;
    showWaiting(connection.pending, connection.failed);
    [tab] = await api.tabs.query({ active: true, currentWindow: true });
    url = articleUrl(tab?.url ?? "");
    showPage(url);
    const result = await send({ type: "lookup", url });
    const suggestions = element("#tag-suggestions", HTMLDataListElement);
    suggestions.replaceChildren(...(result.tags ?? []).map((label) => {
      const option = document.createElement("option");
      option.value = label;
      return option;
    }));
    display(result.entry ?? null);
    form.hidden = false;
    ready = true;
    if (result.warning) showStatus(result.warning, "warning");
    else if (entry?.incomplete) showStatus("Saved, but extraction was incomplete. Open the reader to retry.", "warning");
    else if (entry) showStatus("Already in your library. Make it easier to find again.", "saved");
    else showStatus("Save a little attention for later.", "info");
    if (connection.notice) element("#recent", HTMLElement).textContent = `Last context-menu save: ${connection.notice}`;
  } catch (error) {
    showStatus(messageOf(error), "error");
    retry.hidden = false;
  } finally {
    skeleton.hidden = true;
    busy(false);
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!ready) return;
  commitTags();
  const changes = { title: title.value.replace(/\s+/g, " "), tags: [...tags], archived: archive.checked, starred: starred.checked };
  busy(true);
  showStatus(entry ? "Updating your article…" : capture.checked ? "Capturing and saving this page…" : youtubeVideoId(url) ? "Saving the video and its transcript…" : "Saving your article…", "loading");
  void send(entry
    ? { type: "update", id: entry.id, changes }
    : { type: "save", url, changes, ...(capture.checked && tab?.id !== undefined ? { captureTabId: tab.id } : {}), ...(tab?.id !== undefined && youtubeVideoId(url) ? { videoTabId: tab.id } : {}) })
    .then((result) => {
      if (result.queued) {
        showWaiting(result.pending);
        showStatus("Your instance could not be reached. This page will be saved when it is back.", "warning");
        return;
      }
      if (!result.entry) throw new Error("Your instance did not return the saved article.");
      display(result.entry);
      if (result.entry.incomplete) showStatus("Saved, but the full text could not be extracted. Open the reader to retry.", "warning");
      else showStatus("On your shelf. Ready when you are.", "success");
    })
    .catch((error: unknown) => showStatus(messageOf(error), "error"))
    .finally(() => busy(false));
});

remove.addEventListener("click", () => {
  removal.hidden = false;
  confirmRemove.focus();
});
element("#keep", HTMLButtonElement).addEventListener("click", () => { removal.hidden = true; remove.focus(); });
confirmRemove.addEventListener("click", () => {
  if (!entry || !ready) return;
  busy(true);
  void send({ type: "delete", id: entry.id }).then(() => {
    display(null);
    showStatus("Removed from your library.", "info");
  }).catch((error: unknown) => showStatus(messageOf(error), "error")).finally(() => busy(false));
});

reader.addEventListener("click", () => {
  if (entry) void send({ type: "open", id: entry.id }).catch((error: unknown) => showStatus(messageOf(error), "error"));
});
element("#library", HTMLButtonElement).addEventListener("click", () => {
  void send({ type: "open" }).catch((error: unknown) => showStatus(messageOf(error), "error"));
});
for (const button of [element("#settings", HTMLButtonElement), element("#setup", HTMLButtonElement)]) {
  button.addEventListener("click", () => { void api.runtime.openOptionsPage().catch((error: unknown) => showStatus(messageOf(error), "error")); });
}
retry.addEventListener("click", () => { void initialize(); });
void initialize();
