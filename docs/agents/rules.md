# Rules and regression checks

| Rule | Checked by `bun run check` |
| --- | --- |
| Reserve space for upload status and thumbnails so the transcript stays still when a file finishes uploading or fails. | The [mounted editor](../../test/helpers/editor.ts) checks the status line, the reserved thumbnail height and the scrollable file tray in the [chat files and failed upload scenarios](../../test/server/editor.test.ts). |
