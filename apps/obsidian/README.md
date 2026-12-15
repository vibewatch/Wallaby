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
  article concerned from `GET /api/entries/:id/annotations/export.md`. The
  cursor is saved only once every note is written, so a failed sync is
  repeated whole.
- `src/notes.ts` merges an export into a note: the body goes between
  `%% wallaby:begin %%` and `%% wallaby:end %%`, and the template's properties
  replace those of the same name in the note's front matter.
- `src/main.ts` is the Obsidian side: settings, the command, the 30-minute
  timer, and the vault. Requests go through Obsidian's `requestUrl`, only to the
  instance in the settings.
- `src/token-store.ts` keeps the API token in Obsidian's `SecretStorage`
  (`app.secretStorage`, Obsidian 1.11.4 and newer), under an ID made from the
  vault's name, and saves `data.json` without it. The plugin still runs on
  Obsidian 1.5, so the storage is looked up at run time; without it the token
  stays in `data.json` and the settings tab warns that it is in the vault.

`npm test` at the root runs the plugin's unit tests (`tests/`).
