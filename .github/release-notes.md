**SSJ YouTube Transcript 1.0.2** gives the extension, the connector and the page reader one shared version number. It includes the 1.0.1 fix for the connector not starting in Claude Desktop ("didn't respond within 2 minutes"): if you installed 1.0.0, install the new `.mcpb` over it. SSJ YouTube Transcript gives full YouTube transcripts of any length, from one video or two hundred, as a Chrome extension and a Claude connector that work alone or together. See the [changelog](https://github.com/SundarShyamJha/ssj-youtube-transcript/blob/main/CHANGELOG.md).

## Downloads

| File | What it is | How to install |
|---|---|---|
| `ssj-youtube-transcript-extension.zip` | The Chrome extension | Unzip, open `chrome://extensions`, switch on Developer mode, click **Load unpacked**, pick the folder. Updating: replace the folder's contents and click the reload arrow on the extension's card |
| `ssj-youtube-transcript.mcpb` | The Claude Desktop connector | Double-click it, then click **Install** in Claude Desktop |

Install either one, or both: together, Claude reads videos through your Chrome whenever YouTube blocks direct reading.

## What it does

- Every word of any video, 1.5-hour webinars included, in readable paragraphs with chapters
- Batches of links and playlists, each video read end to end
- Copy with timestamp links, quotes with a link to the exact second, Markdown, text and SRT downloads, a .zip for batches
- Search, chapters, click-to-play and follow-along in a side panel beside YouTube
- For Claude: transcripts, quotes, YouTube search for any country, playlists, channels and comments
- YouTube's bot checks are left to you, never bypassed

See the [README](https://github.com/SundarShyamJha/ssj-youtube-transcript#readme) for the full guide.
