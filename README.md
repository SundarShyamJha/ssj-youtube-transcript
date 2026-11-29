# SSJ YouTube Transcript

![SSJ YouTube Transcript: every word of any video](docs/banner.png)

Full YouTube transcripts of any length, from one video or two hundred. Search them, copy quotes with a link to the exact second, and save them as Markdown, text or subtitles.

It comes in two parts that work alone or together:

- **A Chrome extension** with a side panel beside YouTube, batches of links and playlists, and a library of everything you have read.
- **A Claude connector** so Claude can read videos, find quotes and research YouTube for you.

Free and open source. No API key, no sign-in, no paid services. By [Sundar Shyam Jha](https://github.com/SundarShyamJha).

## Contents

1. [What you can do with it](#what-you-can-do-with-it)
2. [Install](#install)
3. [The side panel](#the-side-panel)
4. [Batches of links and playlists](#batches-of-links-and-playlists)
5. [Quotes for your writing](#quotes-for-your-writing)
6. [Library, full page and settings](#library-full-page-and-settings)
7. [Using it with Claude](#using-it-with-claude)
8. [Using it with SSJ Serp Checker](#using-it-with-ssj-serp-checker)
9. [How the two parts work together](#how-the-two-parts-work-together)
10. [When something does not work](#when-something-does-not-work)
11. [Permissions and privacy](#permissions-the-extension-asks-for)
12. [For developers](#for-developers)

## What you can do with it

- **Every word of any video.** 1.5-hour webinars and 3-hour podcasts come through complete, in readable paragraphs with chapter headings.
- **Batches.** Paste 5, 20 or 200 links, or a playlist. Each video is read end to end, a few at a time, in muted background tabs that close when done.
- **Copy that pastes well.** Copy puts the transcript on your clipboard with clickable timestamp links, so it lands cleanly in Google Docs, Word or Notion.
- **Downloads.** Markdown (`.md`), plain text (`.txt`) or subtitles (`.srt`) for any transcript. A batch downloads as one `.zip` or one long Markdown file.
- **Quotes with proof.** Select any words and copy them with the channel, the video title and a link to that exact second.
- **Find things fast.** Search inside a transcript, jump by chapter, click a time to play from there, and let the panel follow the video as it plays.
- **Languages.** Pick any caption language a video has, or YouTube's own machine translation.
- **Research with Claude.** Ask Claude to search YouTube for a topic, read the top videos, and pull out what each one says, with quotes you can cite.

## Install

Get both files from the [latest release](https://github.com/SundarShyamJha/ssj-youtube-transcript/releases/latest).

### The Chrome extension

1. Download `ssj-youtube-transcript-extension.zip` and unzip it. You get a folder called `ssj-youtube-transcript-extension`. Keep it somewhere permanent, such as your Documents folder (Chrome loads the extension from this folder every time).
2. Open `chrome://extensions` in Chrome.
3. Switch on **Developer mode** (top right).
4. Click **Load unpacked** and pick the folder.
5. Pin it: click the puzzle icon in Chrome's toolbar, then the pin next to **SSJ YouTube Transcript**.

To update later: replace the folder's contents with the new version and click the reload arrow on the extension's card in `chrome://extensions`. Your library and settings stay.

Works in Chrome 116 or newer, and in other Chromium browsers that support extension side panels, such as Microsoft Edge.

### The Claude connector

**Claude Desktop (recommended):**

1. Download `ssj-youtube-transcript.mcpb`.
2. Double-click it. Claude Desktop opens its install screen. Click **Install**.
3. If double-clicking does nothing, open Claude Desktop, go to **Settings > Extensions > Advanced settings**, click **Install Extension...** and pick the file.

Claude Desktop warns that the connector isn't from its official directory. That is normal for a connector you install yourself. To check it worked, ask Claude: "Is the SSJ YouTube Transcript extension connected?"

**Other MCP clients (Claude Code, Cursor and others):** download the source, then point your client at the connector's server file. It needs Node.js 18 or newer. For Claude Code:

```bash
claude mcp add ssj-youtube-transcript -- node /path/to/ssj-youtube-transcript/connector/server/index.js
```

For clients that use a JSON config:

```json
{
  "mcpServers": {
    "ssj-youtube-transcript": {
      "command": "node",
      "args": ["/path/to/ssj-youtube-transcript/connector/server/index.js"]
    }
  }
}
```

If you used the older "Sundar YouTube Transcript", "YouTube Transcript Tool" or "youtube-transcript" connectors, remove them in Claude Desktop under **Settings > Extensions**. This one replaces them.

## The side panel

![The side panel beside a YouTube video](docs/side-panel.png)

Open any YouTube video and click the extension's icon (or press **Alt+Shift+T**, or click the **Transcript** button next to the video's title). The panel opens beside the video, reads the transcript, and keeps up as you move from video to video.

What is in the panel:

- **Language:** the caption languages the video has, and **Translate with YouTube into** any language YouTube offers.
- **Copy:** the whole transcript, with timestamps. Pasted into a document, every timestamp is a link.
- **Download:** Markdown, text or SRT. Files go to your Downloads folder, in `SSJ YouTube Transcripts`.
- **Expand** (the arrows): opens the transcript in the full-page reader.
- **Read again** (the circle arrow): reads it fresh from YouTube.
- **Timestamps:** show or hide the times, in the panel and in what you copy.
- **Follow the video:** highlights the paragraph that is playing and keeps it in view.
- **Search:** type a word or phrase; use the arrows or Enter to step through matches. Several terms at once: `pricing|free plan`.
- **Chapters:** click one to jump there.
- **Times:** click any time to play the video from that moment.
- Hover a paragraph for **Copy as a quote** and **Copy the link to this moment**.

No video open? Paste a link into the panel and it reads the video in a muted background tab.

## Batches of links and playlists

![A finished batch in the side panel](docs/batch.png)

1. Open the **Batch** tab (in the panel, or the full page).
2. Paste links: one per line, or a whole block of text with links in it. Videos, Shorts, live streams and playlists all work. Up to 200 videos at a time.
3. Optional: pick a caption language or a translation.
4. Click **Get transcripts**.

Each video opens in a muted background tab inside a collapsed tab group called **SSJ Transcript**, is read in full, and the tab closes. Three videos are read at a time (change it in Settings). You can keep browsing while it works, close the panel, or even close the batch page; it carries on, and Chrome shows a notice when it is done.

When a batch is done:

- **Copy all:** every transcript on your clipboard, one after another.
- **.zip:** one file per video in a single zip (in the format set in Settings).
- **One .md:** everything in one Markdown file, with an index at the top.
- **Retry failed:** reads only the videos that did not work.
- Each video has its own **Copy**, **Download** and **Read it here** buttons.

Videos you have read before come straight from your library, without opening YouTube again.

A note on translations in batches: YouTube only hands over translations while a video can play, and background tabs often do not play. So in a batch you may get the original language, with a note saying so. For a translation, open the video and pick the language in the panel.

## Quotes for your writing

Select any words in a transcript (in the panel or the full page) and click **Copy quote**. You get:

> "we cut it down to three plans and named each one after the customer it serves" (Growth Lab, "Pricing Webinar: How We Doubled Revenue", 0:42) https://youtu.be/VIDEO_ID?t=42

The time is the second the first selected word is said, and the link opens the video right there. Pasted into a document, the title and time are a link.

Captions, especially auto-generated ones, can mishear words. Play the moment (one click) and check a quote before you publish it.

## Library, full page and settings

![The full-page reader](docs/reader.png)

- **Library:** every transcript you read is kept on this computer (the latest 400). Search by title or channel, copy, download, open, delete one, download all as a zip, or clear the library.
- **Full page:** click the expand arrows in the panel. A wide reading view with chapters beside it, plus Batch, Library and Settings. Clicking a time plays it in a YouTube tab that already has the video, or opens one.
- **Settings:**
  - Videos read at the same time in a batch (1 to 4)
  - Download format for the one-click buttons (Markdown, text, SRT)
  - Language and translation for new videos
  - Timestamps in copies and downloads
  - Read the transcript as soon as a video opens
  - Show the reading tabs instead of tucking them into a group

## Using it with Claude

Once the connector is installed, just ask. Some examples:

- "Get the transcript of https://youtu.be/... and summarise the main arguments."
- "Here are 12 webinar links. Read all of them and list the pricing advice each speaker gives, with quotes and timestamps."
- "Find where this video talks about churn, and give me two quotes I can use."
- "Search YouTube for 'rank tracking tools' in the US, read the top 10 videos, and tell me what they all agree on and where they differ."
- "What has @channel posted in the last few months? Read their three most popular videos."
- "What do viewers say in the comments of this video?"
- "Save these transcripts as Markdown files."

The connector's tools:

| Tool | What it does |
|---|---|
| `get_transcript` | One video, any length. Long transcripts come in parts so nothing is cut; `from` and `to` read just a section |
| `get_transcripts` | Up to 50 videos or playlists at once, with a summary line per video |
| `get_job_results` | The rest of a batch the extension is still reading |
| `find_in_transcripts` | Where words are said, with ready quotes and links to the second |
| `get_video_info` | Title, channel, length, views, date, tags, chapters, description |
| `list_transcript_languages` | Caption languages and YouTube translations |
| `search_youtube` | YouTube search results in ranking order, for any country |
| `get_playlist_videos` | Every video in a playlist |
| `get_channel_videos` | A channel's latest, most popular or oldest videos, Shorts or streams |
| `get_comments` | Top or newest comments |
| `extension_status` | Whether the Chrome extension is linked |
| `get_reader_script` | Last resort: a page reader for Claude's own browser |

Ask Claude to **save** transcripts and they are written to `Documents/SSJ YouTube Transcripts` (or a folder you name) as `.md`, `.txt` or `.srt`.

The connector works without the extension. It reads YouTube directly from your computer, which is fast. YouTube sometimes blocks direct requests from a computer for a while; with the extension installed and Chrome open, Claude then reads the same videos through your own Chrome, so you still get your answer.

## Using it with SSJ Serp Checker

If you also use [SSJ Serp Checker](https://github.com/SundarShyamJha/ssj-serp-checker), its **Videos** section has a **Transcripts** button (from Serp Checker 1.4.0). One click sends every ranking YouTube video for that keyword here as a batch, and the batch page opens.

With Claude, you can chain them in one request: "Check which videos rank on Google for 'best rank checker' in the US, then read each video and summarise what it recommends."

Each tool still works on its own. Without SSJ YouTube Transcript installed, the Transcripts button just opens this page.

## How the two parts work together

![How the two parts work together](docs/how-it-works.png)

- **Extension alone:** everything on this page except asking Claude.
- **Connector alone:** Claude reads YouTube directly. If YouTube blocks that for a while, Claude tells you and can use its own browser tools as a last resort.
- **Both:** the connector reads directly, and hands anything YouTube blocks to the extension, which reads it in your Chrome. The extension, in turn, asks the connector to try a video when it will not load in the browser. Claude also uses the extension first for lists, search and comments, because your Chrome sees YouTube the way you do.

The link between them runs on your computer only (`127.0.0.1`, ports 47625 to 47629) and accepts nothing from web pages. The status pill in the extension says **Linked to Claude** when the connector is running.

## When something does not work

| You see | What to do |
|---|---|
| **No captions on this video** | The video has none, not even auto-generated ones. Common for music, very new uploads and live streams still running. Nothing can be read |
| **YouTube wants a quick check** | YouTube is asking "confirm you're not a bot". Open the video in Chrome, answer it yourself, then click Try again. The extension never answers it for you |
| **YouTube is asking about cookies** | Open youtube.com in Chrome, make a choice on the cookie screen, then try again |
| **This video needs a sign-in** | Age-restricted or private videos need you signed in to YouTube in Chrome |
| **YouTube did not hand over the captions** | Click Try again. If it keeps happening, play the video for a second and try again |
| **The page did not load in time** | Usually a slow connection. Try again, or set fewer videos at a time in Settings |
| **The panel does not open from the Transcript button** | Click the extension's icon in the toolbar instead (Chrome sometimes asks for that) |
| **Claude says the extension is not connected** | Keep Chrome open with the extension on. The link appears within a few seconds of Claude Desktop starting |
| **Claude says the extension is out of date** | Update the extension from the latest release |

Still stuck? [Open an issue](https://github.com/SundarShyamJha/ssj-youtube-transcript/issues/new/choose) with the video link and the message you see.

## Permissions the extension asks for

| Permission | Why it is needed |
|---|---|
| Read and change data on `www.youtube.com` | Read transcripts, lists and comments, and add the Transcript button |
| Read and change data on `127.0.0.1` | Talk to the Claude connector on your own computer |
| `sidePanel` | Show the transcript beside the video |
| `scripting` | Run the reader in the YouTube tab |
| `tabGroups` | Tuck batch reading tabs into one collapsed group |
| `storage`, `unlimitedStorage` | Keep your library (long transcripts add up) and settings on this computer |
| `downloads` | Save `.md`, `.txt`, `.srt` and `.zip` files |
| `clipboardWrite` | Copy transcripts and quotes |
| `offscreen`, `alarms` | Keep the link to the connector alive in the background |
| `notifications` | Tell you when a batch is done |

## Privacy

SSJ YouTube Transcript collects nothing: no accounts, no analytics, no servers of its own. Transcripts stay on your computer. YouTube sees the videos you read, as when you watch them, and Claude sees what you ask Claude to read. Details in [PRIVACY.md](PRIVACY.md).

## For developers

```
shared/             code used by both parts (edit here, then npm run sync)
  links.js          every kind of YouTube link
  captions.js       caption tracks and caption files
  format.js         paragraphs, Markdown, text, SRT, quotes, search
  yt-reader.js      the reader that runs inside a YouTube page
  zip.js            the .zip writer for downloads
extension/          the Chrome extension (Manifest V3, no dependencies)
connector/          the Claude connector (MCP over stdio, no dependencies)
test/e2e/           real Chrome against a pretend YouTube
docs/               pictures for this page
```

- `npm test` runs the offline tests (links, captions, formats, zip, the local link, the connector's protocol and a full batch through a pretend extension) and the page reader tests (install `jsdom` first: `npm install --no-save jsdom`).
- `npm run test:e2e` runs the extension in a real Chrome against a pretend YouTube, with the connector, a long webinar, batches, playlists, translations, the transcript-panel fallback, comments and search. It needs Playwright and Chrome for Testing and listens on port 443.
- `npm run pack` builds both downloads into `dist/`.

How it reads a transcript: YouTube protects its caption files with a token only its own player creates. The reader, running inside the YouTube page, asks YouTube's player to load the captions (what the CC button does), notes the address the player used, and downloads the whole caption file from it in one go, in any language or translation. If the player has not started (common in background tabs), it opens YouTube's own **Show transcript** panel and reads that. It never signs in, and never solves or skips YouTube's checks.

See [CONTRIBUTING.md](CONTRIBUTING.md) to help, and [SECURITY.md](SECURITY.md) to report a security problem privately.

## License

[MIT](LICENSE). Made by [Sundar Shyam Jha](https://github.com/SundarShyamJha).
