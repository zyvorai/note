# Install Smriti

Downloads, per-platform notes and how to uninstall.

[Back to the README](../README.md)

Download from the [releases page](https://github.com/zyvorai/note/releases). The [latest release](https://github.com/zyvorai/note/releases/latest) has the macOS files. The Windows and Linux executables are on the [0.14.2 release](https://github.com/zyvorai/note/releases/tag/v0.14.2), which is older than the macOS app and lacks changes made since.

| Platform | Asset |
|---|---|
| **macOS** (universal, Apple Silicon and Intel) | `Smriti-<version>-universal.dmg` |
| **Windows** (x64) | `plainnote-win32-x64.exe` |
| **Linux** (x64) | `plainnote-linux-x64` |
| **macOS** (Apple Silicon, single file) | `plainnote-darwin-arm64` |
| **iPhone and iPad** | native app, not a download on the releases page (see below) |

> Smriti was called Plainnote. Your notes and settings carry over; delete the old Plainnote app after installing 0.17.0 or later.

## macOS

Install [Node.js](https://nodejs.org) 20 or later (`brew install node`), open the DMG and drag **Smriti** to Applications. To upgrade, quit Smriti and replace the app; notes and settings stay.

The app starts its notes server on a free local port, shows it in a native window and stops it on quit. **File → Choose Notes Folder…** switches folders (default `~/Notes`).

Integrations:

- **Quick capture**: press **Ctrl+Option+N** anywhere to jot a line into today's daily note without leaving what you're doing (⌘↩ saves, esc cancels).
- **`plainnote://` links**: `plainnote://open/<note>`, `plainnote://today`, `plainnote://new?title=…&text=…`.
- **Open files and folders**: open a `.md` file from Finder, or drop a folder on the Dock icon to use it as your notes folder.
- **Services**: select text in any app, then *Services ▸ New Smriti from Selection*.
- **Share** the open note from the File menu, and sync notifications when the app is in the background.

## Windows and Linux

A single downloadable executable, no Node install needed. Download it, make it executable on Linux (`chmod +x plainnote-linux-x64`) and run it. It starts the notes server on `127.0.0.1` and opens it in a standalone app window using an installed Chrome, Edge, Chromium or Brave (Edge ships with Windows), falling back to your default browser. Closing the window quits the app. Launching it again opens another window on the running instance.

```sh
plainnote                      # notes in ~/Notes
plainnote --notes D:\Notes     # or set PLAINNOTE_DIR
plainnote --no-window          # server only, open the printed URL yourself
```

`PLAINNOTE_BROWSER` points at a specific browser. The executable is unsigned, so Windows SmartScreen may warn on first run. On Windows a console window stays open while the app runs.

## iPhone and iPad

A native app that bundles the same interface and needs no server and no network. It opens notes in a reading view (tap the text to edit), has a tab bar, bottom-sheet panels, note previews, haptics and a formatting bar above the keyboard, and follows light/dark mode. Notes live in the app's own *Files → On My iPhone → Smriti* folder, or any folder you pick in **Settings → Notes folder** (iCloud Drive keeps it in sync with your Mac). Git sync is a desktop feature; on iOS use iCloud Drive or another Files provider.

## Uninstall (macOS)

Quit Smriti and move it from Applications to the Trash. Your notes folder (`~/Notes` unless you chose another) is not touched. To remove the app's settings and window data as well, delete `~/Library/Preferences/dev.plainnote.app.plist`, `~/Library/WebKit/dev.plainnote.app`, `~/Library/Caches/dev.plainnote.app` and `~/Library/HTTPStorages/dev.plainnote.app`.

On Windows and Linux, delete the executable; your notes folder is not touched.
