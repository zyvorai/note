# Using Plainnote

First run, attachments, history, import, encryption, backup and everyday use.

[Back to the README](../README.md)

You can point Plainnote at an existing Obsidian vault or any folder of `.md` files.

**First run**: open Plainnote on an empty notes folder and a 60-second tour starts by itself, offering to add a small set of sample notes (a welcome page, Markdown basics, links and the graph, diagrams, your files). Existing notes are never touched and never overwritten, and the tour never starts for a folder that already has notes. Retake it any time from the command palette (*Take the Plainnote tour*, *Add the sample notes*).

## Attachments, diagrams, math and charts

- **Images and PDFs**: paste or drop a `.png`, `.jpg`, `.gif`, `.webp`, `.svg` or `.pdf` into the editor. It is saved under `attachments/` and linked as `![name](attachments/…)`. In the reading view, PDFs show in an inline viewer and images open full size when clicked (Esc closes).
- **Diagrams**: a fenced block named `diagram` draws a flow or sequence diagram as SVG (follows light/dark, prints cleanly). Hover one in the reading view to **copy it as SVG, copy it as an image, or save a PNG**.

  ````
  ```diagram
  title: Signup
  (Start) -> Enter email #blue -> {Valid?}: yes
  {Valid?} --> Show error #red: no
  Enter email -> [(Users DB)] #green
  ```
  ````
  One chain per line, with `: label` on the last arrow. `->` is an arrow, `-->` a dashed arrow, `---` a plain line. Shapes: `Name` rounded box, `(Name)` pill, `{Name}` diamond, `[(Name)]` database, `((Name))` circle. Add a colour with `#blue #green #orange #pink #teal #gold #red #gray` or `#rrggbb`. Header lines: `down` for top-to-bottom, `title: …`. For a sequence diagram start with `sequence`, then `Browser -> Server: POST /login` and `Server --> Browser: 200` (dashed is a reply).
- **Math**: `$e^{i\pi}+1=0$` inline and `$$ … $$` blocks (one line or several). A LaTeX subset (fractions, roots, sub/superscripts, sums and integrals with limits, Greek letters, common symbols, matrices and `cases`) is drawn as MathML, which browsers render natively, so there is nothing to download. Prices like "$5 and $10" and anything inside code are left alone; an unknown command shows in red instead of breaking the note.
- **Charts**: a `chart` fence draws a bar, line or pie chart as SVG:

  ````
  ```chart
  bar
  title: Sales
  series: 2025, 2026
  Jan: 12, 15
  Feb: 18, 21
  ```
  ````
  The first line is `bar`, `line` or `pie` (default `bar`); `title:` and `series:` are optional, and each row is `label: value` (or several values for several series).
- **Web clipper**: run *Web clipper: get the Clip bookmark…* from the command palette and drag the link to your bookmarks bar. On any page, select some text (or nothing, to take the main article) and click it: a small window opens on your own server showing the page as Markdown (headings, links, lists, tables, code and images kept; menus, ads and scripts dropped) to edit and save into `Clippings/`, with the source link and a `#clipping` tag. Nothing is sent anywhere else, and it never overwrites an existing note. The bookmark points at the address Plainnote is running on, and the Mac app picks a new port each launch, so the bookmark works only while that address is unchanged.

## Version history

- **Version history**: Plainnote keeps earlier versions of each note in `.plainnote/history/` (at most one every 2 minutes, newest 60 kept; plain files, no git needed). Run *Version history of this note…* from the command palette to preview a version and restore it. Restoring is an ordinary edit, so you can undo it from history too. Not in the iPhone app yet.

## Importing your notes

Run *Import notes from another app…* from the command palette. Pick what you exported and Plainnote turns it into plain Markdown files, keeping folders, links, images, tags and dates:

| From | Export | Choose |
|---|---|---|
| **Obsidian** | nothing to export | the vault folder (or a .zip of it) |
| **Notion** | Settings → Export → *Markdown & CSV* (or *HTML*) | the .zip |
| **Evernote** | File → Export Notes… → `.enex` | the file (images and attachments come along; checklists become tasks) |
| **Bear** and others | Export as Markdown or TextBundle | the folder or .zip |

Notion's long id suffixes are removed from names, links between pages become `[[wikilinks]]`, database CSVs become tables, and images are saved into `attachments/`. Imported notes go into an `Imported` folder by default (leave the name empty to merge into your notes). **Nothing is ever overwritten**: a name that is taken gets a number, and the preview tells you what was found and what was skipped (for example `.docx` or audio files, which Plainnote does not keep). Zips are checked before they are read: unsafe paths, hidden files, password-protected and oversized archives are refused or skipped.

## Encrypted notes

Run *Encrypt this note…* from the command palette and choose a passphrase. The note is then stored as encrypted text (AES-256-GCM, key from your passphrase with PBKDF2-SHA256, 600,000 rounds, done by the browser's own crypto, nothing to install). It is still an ordinary file in your folder, so git sync and backups keep working. Opening it asks for the passphrase; it stays unlocked in memory only, and locks again after 10 minutes of inactivity or with *Lock this note now* / *Lock all encrypted notes*. *Change this note's passphrase…* and *Remove encryption from this note…* are in the palette too.

While a note is locked, Plainnote sees none of its text: search, the graph, backlinks, find-and-replace and embeds in other notes skip it, and nothing can save over it. **There is no recovery**: forget the passphrase and the note is gone. What is *not* protected: the note's name, size and dates; earlier plain-text copies that already exist (version history, git history, backups, the trash, Spotlight); and anything on a machine that has malware or a keylogger. Quick capture and the URL scheme refuse to append to an encrypted note and PDF export refuses them. Version history shows and restores the plain text of an encrypted note's older versions while it is unlocked. Encryption needs a secure connection (localhost or https), so over plain `http` on a LAN it is unavailable. The iPhone app shows the same lock screen but its quick-capture route does not yet refuse to append.

You never depend on Plainnote to read your notes. The file is:

```
-----BEGIN PLAINNOTE ENCRYPTED NOTE-----
Version: 1
KDF: PBKDF2-SHA256
Iterations: 600000
Cipher: AES-256-GCM
Salt: <base64, 16 bytes>
IV: <base64, 12 bytes>

<base64 of ciphertext followed by the 16-byte GCM tag>
-----END PLAINNOTE ENCRYPTED NOTE-----
```

`key = PBKDF2-HMAC-SHA256(NFKC(passphrase) as UTF-8, Salt, Iterations, 32 bytes)`, decrypt with AES-256-GCM using `IV`, with the additional authenticated data `plainnote-enc-v1`; the plaintext is the note's UTF-8 text.

## Backup and restore

Run *Back up all notes (.zip)…* from the command palette to download one `.zip` of everything Plainnote stores: your notes, attachments (images and PDFs), custom CSS snippets and version history. It leaves out the trash, git data, the remote-access token and any other files. In the Mac app, where a window cannot download files, the backup is written to your Downloads folder instead. The iPhone app has no server; its notes are plain files in Files / iCloud Drive and back up with your phone.

*Restore notes from a backup…* shows what a restore would do before it does anything, then **only adds**: a file you already have is never overwritten. A note that differs from the backup's version is kept as a separate `Note (restored 2026-11-22).md` next to it, and restoring again does not pile up copies. Files in a backup are checked (paths, types, sizes and checksums), so a damaged or hostile zip cannot write outside your folder, and a damaged file is skipped without stopping the rest. Encrypted notes are backed up as the encrypted text they already are.

Backups are plain zip files that any unzip tool opens. One zip holds up to 4 GB and 65,535 files; beyond that, use git sync.

## Everyday use

- **Find anything**: ⌘/Ctrl+K jumps to (or creates) a note and matches by initials (`mn` finds *Meeting Notes*), folder and alias; ⌘/Ctrl+Enter opens it in a new tab. ⌘/Ctrl+Shift+P is the command palette, grouped, with your recent commands first. **⌘/Ctrl+/** shows every shortcut, including your own and the editor's (**bold** ⌘B, *italic* ⌘I, ~~strike~~ ⌘⇧X, ==highlight== ⌘⌥M, `code` ⌘⌥C, heading level ⌘⌥H, tick a task ⌘Enter).
- **Nothing is lost, and mistakes are undoable**: deleting a note, a replace across all notes and a history restore each offer **Undo** instead of asking first. If a save fails, the status reads *Not saved* with a Retry button, the text stays in the window, other notes' edits are not forgotten when you switch, and Plainnote retries by itself. Closing the page makes a last-chance save.
- **Reading view**: nested lists, tasks you can tick in place (they rewrite the line in the note), a hover button on each heading that copies a `[[Note#Heading]]` link, and a Copy button on code blocks.
- **Settings**: list order and a text preview line, editor line spacing, and how long to wait before saving.
- **Accessibility and touch**: the note list, tags, tabs, palette and dialogs work from the keyboard and with a screen reader (arrow keys, Enter, Shift+F10 for the context menu); focus is trapped in dialogs and returned; colours meet WCAG AA in both themes; every touch target is at least 44 × 44, and the on-screen keyboard no longer covers the caret on an iPad.
