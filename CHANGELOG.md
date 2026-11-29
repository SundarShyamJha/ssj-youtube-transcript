# Changelog

## 1.0.2 (30 November 2026)

**Changed**

- The extension, the connector and the page reader now share one version number (1.0.2), so the release, the repo and what Chrome and Claude Desktop show all match. A test now fails if they ever drift apart. No change in behaviour: if 1.0.1 works for you, updating is optional.

## 1.0.1 (30 November 2026)

**Fixed**

- Claude Desktop could not start the connector ("didn't respond within 2 minutes"). The connector only listened when run directly as `node index.js`, and Claude Desktop starts it through its own launcher. It now listens however it is started. The Chrome extension is unchanged (still 1.0.0); only the connector needs reinstalling.

## 1.0.0 (30 November 2026)

First release of SSJ YouTube Transcript, which replaces the earlier "Sundar YouTube Transcript" connector.

### Chrome extension
- Side panel that follows the tab you are on: the full transcript of the video, in paragraphs with chapter headings, whatever its length.
- Copy (pastes into Google Docs, Word and Notion with clickable timestamp links), and Download as Markdown, plain text or SRT subtitles.
- Search with match count, chapter chips, click a time to play from there, and the panel follows the video as it plays.
- Select any words to copy them as a quote with the channel, the title and a link to that second.
- Caption languages and YouTube's machine translation from a menu.
- Batch: up to 200 links or playlists at once, read in muted background tabs (1 to 4 at a time) that close when done; Copy all, one `.zip`, or one Markdown file; Retry failed.
- Library of every transcript read, on this computer only.
- Full page with a reading view, Batch, Library and Settings.
- A Transcript button on YouTube watch pages.
- Works with the SSJ YouTube Transcript connector for Claude and with SSJ Serp Checker's Transcripts button.

### Claude connector
- 12 tools: one transcript (in parts when long), up to 50 at once, quotes with timestamp links, video details and chapters, caption languages, YouTube search for any country, playlists, channel videos, comments, saving files, extension status and a last-resort page reader.
- Reads YouTube directly; when YouTube blocks that, the extension reads it inside the user's Chrome. The extension can ask the connector for help in turn.
