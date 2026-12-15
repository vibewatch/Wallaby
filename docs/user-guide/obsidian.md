# Using the Obsidian plugin

The plugin keeps your highlights in your Obsidian vault: one note per article
with highlights, brought up to date when you add, edit, or delete a highlight
in Wallaby. It works in Obsidian 1.5 and newer, on the desktop and on phones.
Building and installing it is covered in [its README](../../apps/obsidian/README.md).

## Connect it once

1. In Wallaby on the web, open **Settings → API access** and create a token
   for Obsidian. It is shown only once.
2. In Obsidian, open **Settings → Community plugins**, turn on **Wallaby**, and
   open its settings.
3. Enter your instance's address (such as `https://read.example.com`) and the
   token. The address is saved when you leave the field or press Enter.
   Choose the folder for the notes; it is `Wallaby` unless you change it.
4. Choose **Sync now**.

The plugin syncs when Obsidian starts and every 30 minutes. To sync at any
other time, run **Wallaby: Sync highlights now** from the command palette.

A sync you start yourself always reports how it went. An automatic sync that
fails (while you are offline, say) stays quiet unless it fails three times in
a row; you are then told once, until a sync succeeds again.

If one article's note can't be updated, the others still are: the sync names
the article and why, and every later sync tries that note again until it is
written.

Changing the address to another server clears the token, so it is never sent
to a server it wasn't made for: enter a token from the new instance. The next
sync then starts over, updating the notes it finds by their `wallaby-id`
property and writing the others.

## What a note looks like

Each note uses your template from **Settings → Highlights export** in Wallaby,
the same one the Markdown export uses. Its properties (title, URL, tags, and
the others your template writes) are at the top, and the highlights sit
between two lines Obsidian doesn't show in reading view:

```markdown
---
title: "How tides work"
url: "https://example.com/tides"
---

My own thoughts, kept.

%% wallaby:begin %%
# How tides work

> The moon pulls on the oceans.

[Open in Wallaby](https://read.example.com/entries/…#annotation-…)
%% wallaby:end %%

## More of my notes, also kept
```

- **Write anywhere outside the two lines.** A sync replaces only what is
  between them, and leaves your text and your own properties alone. Properties
  your template writes are updated, so edit those in Wallaby.
- **Move or rename the note** as you like; the plugin keeps updating it.
  Each note has a `wallaby-id` property naming its article; keep it, so the
  plugin finds the note again if its records are lost, rather than writing a
  second note.
- **If you delete the lines,** the next sync adds the highlights at the end of
  the note again. If you delete the note, the next change to that article's
  highlights writes a new one.
- **Deleting an article in Wallaby** leaves its note as it is.
- **Deleted highlights** come out of the note at the next sync, if the
  plugin syncs within 90 days. After a longer break, remove the plugin's data
  (turn it off, delete `.obsidian/plugins/wallaby/data.json`, and turn it on
  again) to rebuild every note.

## What it sends

The plugin talks only to the instance you entered, with your token. It reads
your highlights and their articles' exports, and never changes anything in
Wallaby. The token can read your whole library, so it is kept out of the vault:

- **Obsidian 1.11.4 and newer** keep it in Obsidian's secret storage on your
  device, not in the vault. A token an earlier version saved in the vault moves
  there the first time the plugin starts. Secret storage isn't synced, so enter
  the token again on each device.
- **Older versions of Obsidian** have no secret storage, so the token is saved
  in the vault's `.obsidian/plugins/wallaby/data.json`, and the plugin's
  settings say so. Leave that file out of anything you share or sync, or
  update Obsidian.

Revoke the token in Wallaby if it leaks.
