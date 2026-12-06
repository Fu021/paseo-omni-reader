# Omni Reader

Read LaTeX as replies stream and open workspace documents inside Paseo.

## Chat and Markdown

Read inline fractions, centered equations, and Chinese text in formulas. Click or tap a formula to see and copy its LaTeX. Markdown offers syntax highlighting, whole-file search, and a split view with synchronized, numbered source.

Use the button below an enhanced reply to switch between Paseo’s original view and enhanced rendering. Under **Reader → Reply view toggle**, choose **Icon and label** (the default), **Icon only**, or **Hidden** to keep replies enhanced.

Open Codex file citations in your configured Paseo viewer. HTML visualization links use Paseo’s built-in viewer. ChatGPT-only references show a readable label with a prompt to view them in ChatGPT.

## File previews

- **PDF, Word, and PowerPoint** offer continuous pages, zoom, page jumps, and search and selection where there’s a text layer. PowerPoint includes slide thumbnails.
- **Excel** offers wrapped cells, sheet tabs, cell address search, and separate row and column freezing.

The Paseo host reads supported workspace files and sends locally rendered previews over the Paseo connection. Word and PowerPoint can use fonts installed on that host, with a bundled Simplified Chinese fallback. The plugin uses no external rendering service.

In Paseo Desktop, **Open externally** opens the original file in the system’s default app for local workspaces. Browsers and remote desktop workspaces offer **Download**. On iOS and Android, **Open externally** uses the system share sheet when available.

## Keyboard shortcuts

On desktop, hold **Space** and drag over text to pan, or use **Ctrl / ⌘ + wheel** to zoom around the pointer. Change, disable, or restore bindings under **Reader → Keyboard shortcuts**.

Requires Paseo 0.17.5 or later on the client and daemon. Markdown, PDF, and Office previews work on desktop, web, iOS, and Android. File size limits are 192 MiB for PDF, 64 MiB for Excel, and 48 MiB for formatted Word and PowerPoint.
