<div align="center">

<img src="docs/assets/hero.svg" width="100%" alt="Smriti: Notes that feel instant. Files you own.">

<p align="center"><b>A folder of Markdown files that behaves like a connected notebook.</b></p>

[![Release](https://img.shields.io/github/v/release/zyvorai/note?label=release&color=0071e3)](https://github.com/zyvorai/note/releases/latest)
[![License: Zyvor Production Licence v2.0](https://img.shields.io/badge/license-Zyvor_Production_Licence_v2.0-0071e3)](LICENSE)

[Quickstart](#quickstart) &nbsp;·&nbsp; [Documentation](#documentation) &nbsp;·&nbsp; [Website](https://zyvorai.github.io/note/) &nbsp;·&nbsp; [Download](https://github.com/zyvorai/note/releases/latest) &nbsp;·&nbsp; [Privacy](https://zyvorai.github.io/note/privacy.html)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/graph-dark.png">
  <img alt="Smriti graph view: linked sample notes drawn as a network, with the note list and tags in the sidebar." src="docs/assets/graph-light.png">
</picture>

A lightweight, local-first notes app. Your notes are plain Markdown files in a folder you choose. No accounts, no telemetry.

This repository is the public home of Smriti: downloads, the website, issues and licensing. The application source is not published here.

<a id="install"></a>

> Smriti was called Plainnote. Your notes and settings carry over; delete the old Plainnote app after installing 0.17.0 or later.

> **Mac App Store:** *Zyvor Smriti* has been submitted to Apple and is awaiting review, so it is not available there yet. The store edition has its own [privacy policy](https://zyvorai.github.io/note/privacy.html).

## Quickstart

On macOS (Apple Silicon and Intel):

1. Install [Node.js](https://nodejs.org) 20 or later: `brew install node`.
2. Download `Smriti-<version>-universal.dmg` from the [latest release](https://github.com/zyvorai/note/releases/latest).
3. Open the DMG and drag **Smriti** to Applications.

Notes go in `~/Notes` unless you pick another folder with **File → Choose Notes Folder…**. You can point it at an existing Obsidian vault or any folder of `.md` files.

Windows (x64) and Linux (x64, arm64) executables are on the [latest release](https://github.com/zyvorai/note/releases/latest) and need no Node.js. See [Install](docs/INSTALL.md).

## Coming in the next version

These are not in the current download or in the version waiting for Mac App Store review.

- **Filter and sort the note list**: pinned, with open tasks, changed today or in the last 7 days; newest first, oldest first or by name.
- **Copy a whole note** as Markdown, plain text or formatted text. Encrypted notes are not copied this way.
- **More in the Mac menu bar**: pinned and recent notes, and how many tasks are due.

<a id="features"></a>

## What you get

<table>
<tr>
<td width="50%" valign="top">

**Plain files**<br>
Every note is a Markdown file in your folder, with subfolders. Anything that reads Markdown can open it.

</td>
<td width="50%" valign="top">

**Links and graph**<br>
`[[Wikilinks]]`, backlinks, `#tags` and a graph view you can drag, pan and zoom. Renaming a note updates links to it. [Reference](docs/REFERENCE.md#features)

</td>
</tr>
<tr>
<td width="50%" valign="top">

**Writing**<br>
Live syntax highlighting, a slash menu, a command palette, templates, diagrams, math and charts. [Guide](docs/GUIDE.md#attachments-diagrams-math-and-charts)

</td>
<td width="50%" valign="top">

**Safety net**<br>
Autosave, a `.trash/` folder, version history, conflict copies and zip backups. [Guide](docs/GUIDE.md#version-history)

</td>
</tr>
<tr>
<td width="50%" valign="top">

**Encrypted notes**<br>
Encrypt single notes with a passphrase (AES-256-GCM). There is no recovery if you forget it. [Guide](docs/GUIDE.md#encrypted-notes)

</td>
<td width="50%" valign="top">

**Import**<br>
Bring in notes from Obsidian, Notion, Evernote, Bear and others without overwriting. [Guide](docs/GUIDE.md#importing-your-notes)

</td>
</tr>
<tr>
<td colspan="2" valign="top">

**Sync**<br>
Git sync, manual or every 2 minutes, or keep the folder in iCloud Drive, Dropbox or Syncthing. [Reference](docs/REFERENCE.md#sync)

</td>
</tr>
</table>

<a id="shortcuts"></a>

## Documentation

| Topic | Pages |
|---|---|
| Install | [Platforms, iPhone and iPad, uninstall](docs/INSTALL.md) |
| Use | [Guide](docs/GUIDE.md) · [Shortcuts](docs/REFERENCE.md#shortcuts) |
| Reference | [All features](docs/REFERENCE.md#features) · [Sync](docs/REFERENCE.md#sync) |
| Privacy and security | [Details](docs/REFERENCE.md#privacy-and-security) · [Privacy policy](https://zyvorai.github.io/note/privacy.html) · [Report a problem](SECURITY.md) |

## Limits

The editor is a plain textarea, not a full code editor. The graph layout is O(n²): fine for a few hundred notes. The Windows/Linux builds have had only a start-and-save smoke test (Windows under Wine, not on real Windows); the macOS app needs Node installed.

## Contributing

Please contact sales@zyvor.dev before sending a contribution; contributions are accepted only under the terms of the Zyvor Production Licence v2.0. See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).

## Licence

**Free to evaluate** for 30 days. After that the app is read-only until you enter a licence.\
**Licence:** ₹499, one-time, one device, with a year of updates: [buy](https://zyvor.dev/buy#smriti) · sales@zyvor.dev

Covered by the [Zyvor Production Licence v2.0](LICENSE) with the
[Evaluation Addendum](FREE-USE-ADDENDUM.md). Those files are the terms; this is a summary.
Earlier releases keep the licence they shipped with.
