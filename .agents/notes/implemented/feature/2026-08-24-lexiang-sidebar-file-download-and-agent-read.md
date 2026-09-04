# Agent Note: Lexiang sidebar file/HTML open and agent-read

Status: implemented

## Problem

The Lexiang knowledge-base sidebar drawer treated file/HTML entries as
link-less leaves: the "open link" action was disabled and "ask agent to read"
reported "cannot build document link". The drawer renders live-review business
cards (复盘卡) that live as **file** entries (`entry_type: "file"`, `target_id` =
file id, any `extension`), which have no `/pages/<id>` URL, so neither action
worked for them.

## Decision

The `download` Remote method resolves a file entry to a temporary HTTPS download
URL: `entry_describe_entry` → `target_id` (the real file id, which differs from
the entry id and is never used as a fallback) → `file_download_file` → the signed
`url` on the confirmed asset host (`*.lexiang-asset.com`, HTTPS-only). Only
`entry_type === "file"` resolves a download; pages, folders, and spaces fail
explicitly.

In the browser half, "open link" on a file entry opens the download URL directly
(`window.open(url, "noopener,noreferrer")`) — a one-click download. "Ask agent to
read" no longer requires a page link: it sends the entry id to the agent, which
reads the file over the LeXiang MCP (`entry_describe_entry` →
`file_download_file` → parse) and summarizes it. Page entries keep their
`/pages/<id>` link and open in a new tab. `noreferrer` strips this app's origin
from the Referer on both actions, which the asset CDN's EdgeOne hotlink rules
otherwise reject (HTTP 567). The drawer also surfaces download loading/error and a
retry path, and guards against repeat clicks while a URL resolves.

## Alternatives considered

- **Render a user-clicked download link after resolving the URL** — avoids the
  popup-block risk of `window.open` after an await, but adds a second click; the
  user chose the one-click direct download instead.
- **Synchronous placeholder window then assign `location`** — popup-safe, but the
  placeholder navigation's Referer is harder to guarantee empty, which the asset
  host's hotlink rule requires.

## Consequences

File/HTML entries now download on one click and are agent-readable. Cost: the
async gap before `window.open` can be popup-blocked in some browsers, surfaced as
a retryable error rather than silent failure; and file entries no longer open an
in-LeXiang `/teams/…/docs/…` page from the drawer (they download instead), which
is now consistent across search and browse. The service stays read-only — no write
to the knowledge base is added.
