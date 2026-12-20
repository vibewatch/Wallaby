# Wallaby for Obsidian

Syncs your Wallaby highlights into an Obsidian vault, one note per article,
keeping what you write around them. Using it is covered in the
[user guide](../../docs/user-guide/obsidian.md).

## Build and install

From the repository root, with the project's Node version and dependencies installed:

```sh
npm ci
npm run obsidian:build
```

This writes `apps/obsidian/dist/main.js` and `manifest.json`. Copy both into
your vault's `.obsidian/plugins/wallaby/`, then turn on **Wallaby** under
**Settings → Community plugins** (Obsidian asks you to turn off restricted mode
first). The plugin is not in Obsidian's community directory.

## How it works

- `src/sync.ts` asks `GET /api/annotations?since=` for the highlights changed
  and deleted since the last sync, page by page, and rewrites the note of each
  article concerned from `GET /api/entries/:id/annotations/export.md`. An
  article whose note fails is reported and kept in the state's `retry` list,
  tried again at every sync, so the cursor moves on without losing it. Each
  note's path is saved as soon as it is written, and each note carries a
  `wallaby-id` property, so a note is found again rather than written twice.
  If a remembered path disappears after a folder rename, the note is
  rediscovered by `wallaby-id` and its recovered path is saved.
  The state records the instance it was synced with; another instance starts
  over.
- `src/notes.ts` merges an export into a note: the body goes between
  `%% wallaby:begin %%` and `%% wallaby:end %%`, and the template's properties
  replace those of the same name in the note's front matter.
- `src/main.ts` is the Obsidian side: settings, the command, the 30-minute
  timer, and the vault. Requests go through Obsidian's `requestUrl`, only to the
  instance in the settings.
- `src/token-store.ts` keeps the API token in Obsidian's `SecretStorage`
  (`app.secretStorage`, Obsidian 1.11.4 and newer), under an ID made from the
  vault's name, and saves `data.json` without it. It is written only when the
  token changes.

`npm test` at the root runs the plugin's unit tests (`tests/`).
