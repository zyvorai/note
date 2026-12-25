<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/social/plainnote-banner-dark.png">
  <img src="docs/social/plainnote-banner-light.png" width="840" alt="Plainnote: Notes that feel instant. Files you own.">
</picture>

[![Release](https://img.shields.io/github/v/release/zyvorai/note?label=release&color=0071e3)](https://github.com/zyvorai/note/releases/latest)
[![License: Zyvor Production Licence v2.0](https://img.shields.io/badge/license-Zyvor_Production_Licence_v2.0-0071e3)](LICENSE)

[Quickstart](#quickstart) &nbsp;·&nbsp; [Documentation](#documentation) &nbsp;·&nbsp; [Website](https://zyvorai.github.io/note/) &nbsp;·&nbsp; [Download](https://github.com/zyvorai/note/releases/latest) &nbsp;·&nbsp; [Privacy](https://zyvorai.github.io/note/privacy.html)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/graph-dark.png">
  <img alt="Plainnote graph view: linked sample notes drawn as a network, with the note list and tags in the sidebar." src="docs/assets/graph-light.png">
</picture>

A lightweight, local-first notes app. Your notes are plain Markdown files in a folder you choose. No accounts, no telemetry.

This repository is the public home of Plainnote: downloads, the website, issues and licensing. The application source is not published here.

<a id="install"></a>

## Quickstart

On macOS (Apple Silicon and Intel):

1. Install [Node.js](https://nodejs.org) 20 or later: `brew install node`.
2. Download `Plainnote-<version>-universal.dmg` from the [latest release](https://github.com/zyvorai/note/releases/latest).
3. Open the DMG and drag **Plainnote** to Applications.

Notes go in `~/Notes` unless you pick another folder with **File → Choose Notes Folder…**. You can point it at an existing Obsidian vault or any folder of `.md` files.

Windows (x64) and Linux (x64) executables are on the [0.14.2 release](https://github.com/zyvorai/note/releases/tag/v0.14.2), not on the latest one. See [Install](docs/INSTALL.md).

<a id="features"></a>

## What you get

| Feature | What it does |
|---|---|
| **Plain files** | Every note is a Markdown file in your folder, with subfolders. Anything that reads Markdown can open it. |
| **Links and graph** | `[[Wikilinks]]`, backlinks, `#tags` and a graph view you can drag, pan and zoom. Renaming a note updates links to it. [Reference](docs/REFERENCE.md#features) |
| **Writing** | Live syntax highlighting, a slash menu, a command palette, templates, diagrams, math and charts. [Guide](docs/GUIDE.md#attachments-diagrams-math-and-charts) |
| **Safety net** | Autosave, a `.trash/` folder, version history, conflict copies and zip backups. [Guide](docs/GUIDE.md#version-history) |
| **Encrypted notes** | Encrypt single notes with a passphrase (AES-256-GCM). There is no recovery if you forget it. [Guide](docs/GUIDE.md#encrypted-notes) |
| **Import** | Bring in notes from Obsidian, Notion, Evernote, Bear and others without overwriting. [Guide](docs/GUIDE.md#importing-your-notes) |
| **Sync** | Git sync, manual or every 2 minutes, or keep the folder in iCloud Drive, Dropbox or Syncthing. [Reference](docs/REFERENCE.md#sync) |

<a id="shortcuts"></a>

## Documentation

| Topic | Pages |
|---|---|
| Install | [Platforms, iPhone and iPad, uninstall](docs/INSTALL.md) |
| Use | [Guide](docs/GUIDE.md) · [Shortcuts](docs/REFERENCE.md#shortcuts) |
| Reference | [All features](docs/REFERENCE.md#features) · [Sync](docs/REFERENCE.md#sync) |
| Privacy and security | [Details](docs/REFERENCE.md#privacy-and-security) · [Privacy policy](https://zyvorai.github.io/note/privacy.html) · [Report a problem](SECURITY.md) |

## Limits

The editor is a plain textarea, not a full code editor. The graph layout is O(n²): fine for a few hundred notes. The Windows/Linux builds are from an older release (0.14.2) and have not been tested by hand on those systems; the macOS app needs Node installed.

## Contributing

Please contact sales@zyvor.dev before sending a contribution; contributions are accepted only under the terms of the Zyvor Production Licence v2.0. See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).

## Support

Under the [Free Use Addendum](FREE-USE-ADDENDUM.md), evaluation is free for 60 days on any number of nodes (no production use), and use on up to 3 nodes for your own internal operations, production included, is free; beyond that a paid Order is needed. If it helps you, you can give any amount you like, from INR 1 up: by UPI, card or netbanking at <https://rzp.io/rzp/utwdYh3> (Razorpay; international cards work too). Suggested: INR 999 (about US$10), INR 2,999 (about US$30) or INR 9,999 (about US$100). A donation is voluntary and supports development and maintenance. It is not a purchase: it buys no support, SLA, features, priority or licence, and it is not tax-deductible (Zyvor AI Labs Private Limited is a company, not a charity).

## Licence

**Free, with no order** ([Note Free Use Addendum](FREE-USE-ADDENDUM.md)): evaluate on any number of nodes for 60 days (no production use), or run up to 3 nodes, production included. This applies where other text here says a paid order is needed.

Plainnote is licensed under the **[Zyvor Production Licence v2.0](LICENSE)** (SPDX `LicenseRef-Zyvor-Production-2.0`, also in [LICENSES/](LICENSES/LicenseRef-Zyvor-Production-2.0.txt); see [NOTICE](NOTICE)).

- Under the [Free Use Addendum](FREE-USE-ADDENDUM.md), evaluation is free for 60 days on any number of nodes (no production use), and use on up to 3 nodes for your own internal operations, production included, is free; beyond that a paid Order is needed.
- **Production use beyond 3 nodes (see the [Free Use Addendum](FREE-USE-ADDENDUM.md)) needs a paid Order** from Zyvor AI Labs. Buy / get a quote: [zyvor.dev/buy](https://zyvor.dev/buy) · [sales@zyvor.dev](mailto:sales@zyvor.dev).
