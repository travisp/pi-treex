# Changelog

## Unreleased

## 0.6.0 - 2026-12-02

### Added

- Added a full-screen compact tree view below 40 terminal rows with a single filter/search header, abbreviated `u:`/`a:` labels, and reduced chrome.
- Added readable details for `system` message entries.

### Changed

- Shortened detail shortcuts to `^r full` and `Esc/^r collapse`.
- Reclaimed unused tree rows in the expanded detail drawer, respected Pi keybindings while scrolling, and cached detail rendering and context usage per entry.

### Fixed

- Kept tree keyboard focus working across compact/desktop resizes and exposed `capturesViewportInput` for Pi 1.7.0 alt-screen `PageUp`/`PageDown` navigation.
- Prevented infinite re-render loops when inspecting bash executions or custom tools, and stripped unmatched OSC 133 markers from detail output.
- Fixed narrow renders (< 20 cols), preserved branch connectors and fold markers in narrow sticky-left view, padded compact label editing to full screen height, and fixed misplaced `◆`/current indicators and empty detail fallbacks.

### Development

- Updated Pi dev dependencies and regression tests to 1.7.0, using public `@earendil-works/pi-coding-agent` component exports.

## 0.5.0 - 2026-09-24

### Added

- Added context-edit details showing omission targets and replacement content, including full replacement text in the expanded drawer.

### Fixed

- Updated context usage estimates for Pi 0.87.1 to account for edits at the selected entry, resolve system-message deltas, and only trust post-compaction usage that survives in model context.

### Development

- Updated Pi development dependencies to 0.87.1 and added context-edit regression tests.
- Added a Devbox environment for development checks.

## 0.4.4 - 2026-09-07

### Fixed

- Fixed startup with standalone Bun-compiled Pi executables by importing native classes through Pi's extension loader instead of resolving the executable's virtual filesystem path.

### Development

- Updated test dependencies to Pi 0.85.1, added a regression test for the public runtime imports, and documented manual release checks for Node and standalone runtimes.

## 0.4.3 - 2026-08-26

### Fixed

- Fixed extension startup on Pi 0.84.3 after its executable moved into `dist/bundle`; TreeX now loads native components from the host bundle's public entry point.

## 0.4.2 - 2026-07-28

### Changed

- Removed the final shared indentation level at phone-sized widths while preserving Pi's new native selected-row panning for exceptionally deep rows.

## 0.4.1 - 2026-07-16

### Changed

- Measured Pi's rendered tree selector chrome so wrapped help text and terminal width changes no longer displace TreeX layout.
- Applied Pi's configured output padding to user and assistant message details.

### Fixed

- Fixed `/tree` crashing on Pi 0.80.8 and newer after Pi replaced its internal model registry with `ModelRuntime`.
- Fixed the sticky-left depth badge overwriting native tree help, search, or border lines on narrow terminals.
- Fixed the expanded detail drawer exceeding the terminal height when native tree help wraps onto multiple lines.

## 0.4.0 - 2026-05-19

### Added

- Added a `Ctrl+R` full-detail drawer for truncated tree detail previews, with scrolling controls and a collapse hint.
- Added expanded rendering for user, assistant, tool result, bash execution, compaction, branch summary, and custom message details.
- Added a truncation hint in the compact detail pane when more content is available in the full-detail drawer.

### Changed

- Refactored TreeX detail rendering into separate wrapper, expanded drawer, and content-renderer helpers.
- Improved ANSI escape handling used by detail compaction, visible-text checks, and current-row marker placement.

### Fixed

- Fixed custom entry string data in the TreeX detail pane rendering escaped newlines instead of human-readable multiline text.
- Fixed expanded detail layout so it calculates the tree/detail split to fit the terminal while keeping up to about a dozen tree rows visible.

## 0.3.0 - 2026-05-07

### Changed

- Updated Pi package scope from `@mariozechner` to `@earendil-works` and tested with pi 0.74.0.

## 0.2.0 - 2026-04-27

### Changed

- Folded Pi's native tree position and filter status into the TreeX detail header to take up less vertical space.
- Rearranged and changed formatting of the detail metadata
- Switched the Pi extension entry and implementation from ESM JavaScript to TypeScript so `/reload` reliably picks up TreeX code changes.

### Fixed

- Fixed `/reload` using stale TreeX code because Node cached native ESM `.js` modules in-process.
