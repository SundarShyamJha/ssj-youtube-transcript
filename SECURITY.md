# Security policy

## Reporting a vulnerability

Please report security problems privately through GitHub's [private vulnerability reporting](https://github.com/SundarShyamJha/ssj-youtube-transcript/security/advisories/new), not in a public issue. You'll get a reply within a few days.

## What is in scope

- The local bridge between the connector and the extension (`127.0.0.1`, ports 47625 to 47629)
- How the extension opens and reads YouTube tabs in your browser
- The message SSJ Serp Checker sends to this extension
- Anything that could let a web page, another extension or another program misuse either part

## How the local bridge is protected

- It listens on `127.0.0.1` only, never on the network.
- It accepts requests only from browser extensions; requests from web pages are refused.
- It checks the `Host` header, which blocks DNS rebinding.
- Every request must carry an `X-SSJ` header, which forces the browser's permission check for anything web-based.
- The extension only opens `www.youtube.com` addresses it receives from the connector, and only reads YouTube videos, playlists, channels and search pages.

## Messages from other extensions

The extension accepts one message from other extensions: a list of YouTube links to read as a batch (this is how SSJ Serp Checker's Transcripts button works). Anything that is not a YouTube video or playlist link is skipped, a batch holds at most 200 videos, and the batch always opens visibly in a new tab.
