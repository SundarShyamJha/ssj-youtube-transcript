# Privacy

SSJ YouTube Transcript collects nothing. It has no accounts, no analytics, no tracking and no servers of its own.

## What the extension does with data

| Data | Where it goes | Where it is kept |
|---|---|---|
| The videos you read | Opened on YouTube in your own Chrome (the tab you are on, or a muted background tab that closes when done) | Transcripts are saved in the extension's storage on this computer (the latest 400), so you can copy or download them again |
| Your YouTube cookies and sign-in | Not read, copied or changed by the extension. Chrome sends them to YouTube with each page, as with any page you open | Untouched in your browser |
| Video thumbnails in the panel | Loaded from YouTube's image server (`i.ytimg.com`) | Not kept |
| Batches and settings | Nowhere | The extension's storage on this computer |
| Downloads | Saved by Chrome into your Downloads folder, under `SSJ YouTube Transcripts` | Your computer |

You can delete any transcript or batch from the Library and Batch views, or clear the library in one click. Removing the extension deletes everything it stored.

## What the connector does with data

The connector runs inside Claude Desktop (or your MCP client) on your computer.

- It asks YouTube for the videos, lists or comments Claude requests, from your computer. No API key and no sign-in are used.
- When YouTube blocks that, it asks the extension on your computer over `127.0.0.1`. It accepts requests only from browser extensions, never from web pages.
- It keeps transcripts in memory while it runs, so Claude can read long ones in parts. It writes files only when you ask it to save transcripts (by default into `Documents/SSJ YouTube Transcripts`).
- The transcripts Claude reads go to Claude as part of your conversation, like any other tool result.

## Third parties

- **YouTube (Google)** receives requests for the videos and pages you read, as when you watch them.
- **Anthropic** (Claude) receives the transcripts and results Claude asks for.
- No one else receives anything.

Questions: [open an issue](https://github.com/SundarShyamJha/ssj-youtube-transcript/issues).
