# PinPad

A tiny always-on-top notepad for taking notes while troubleshooting. Notepad simplicity, PureRef-style pinning.

## Install
Download `PinPad-Setup-x.y.z.exe` from [Releases](../../releases) and run it once. After that PinPad updates itself:
it downloads new versions in the background, and an **⬆ Update** button appears in the title bar. Click it (or just close PinPad) to install.
Notes live in `%APPDATA%\PinPad\notes.json` and are kept across updates.

## Shortcuts
| Keys | Action |
|---|---|
| Ctrl+Alt+N | Show / hide PinPad from anywhere in Windows |
| Ctrl+T | Pin / unpin on top (gold border = pinned) |
| Ctrl+Shift+↑ / ↓ | More / less transparent |
| Hold Shift, mouse over PinPad | Click through PinPad to the app behind it. At 70%+ opacity it turns see-through while held |
| Hold Shift, then C, mouse over PinPad | Screenshot (Esc cancels). A quick Shift+C still types C |
| Ctrl+D | New line with a timestamp |
| Ctrl+Shift+8 / 7 | Bullet list • / numbered list 1. |
| Ctrl+K | Checklist ☐ (click to tick) |
| Ctrl+Shift+D / A | Dash list – / arrow steps → |
| Tab / Shift+Tab | Indent / outdent a list item |
| `- ` or `[] ` at line start | Starts bullets / checklist |
| Ctrl+N / W / Tab | New / close / next note (Ctrl+Shift+Tab: previous) |
| Ctrl+Z / Ctrl+Y | Undo / redo, for text and images |
| Ctrl+S | Save now (notes also save by themselves) |
| Ctrl+M | Compact mode (or double-click the title bar) |
| Ctrl+ + / − / 0 | Text size (or Ctrl+mouse wheel) |
| Ctrl+Shift+S / Screenshot button | Screenshot: PinPad gets out of the way, drag a box, and the picture is copied. Click where you want it, then Ctrl+V |
| Ctrl+Alt+S | Same, from any app |
| F7 | Spell check on / off (right-click a red word for suggestions) |
| Ctrl+E | Export .txt / .html |
| F1 | All shortcuts, version and updates (or hover over **Shortcuts** in the bottom bar) |

## Images
Paste an image with Ctrl+V:
- **Under a line of text:** click the line first. The image goes under it and the text below moves down to make room.
- **Anywhere else:** click in the empty area below the text first. The image lands exactly there.

Images float above the text: moving or resizing one doesn't shift the text. Each one stays with the line it was placed at.

| Do this | To |
|---|---|
| Click | Select |
| Drag | Move |
| Drag a corner | Resize (hold Ctrl to change the proportions) |
| Delete, or the ✕ on the image | Delete, and close up the room made for it |
| Ctrl+C / Ctrl+X | Copy / cut the selected image |
| Double-click | View full size |

When an update changes how older notes are stored, PinPad first keeps a copy as `notes-before-1.6.0.json` next to `notes.json`.

## Releasing an update
```
npm version patch --no-git-tag-version   # e.g. 1.2.0 -> 1.2.1
git commit -am "v1.2.1"
git push                                  # GitHub Actions builds and publishes the release
```
Everyone's installed PinPad picks it up within a few hours (or via F1 → Check for updates).

## Develop
```
npm install
npm start
```
