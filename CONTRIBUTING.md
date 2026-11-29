# Contributing to SSJ YouTube Transcript

Thanks for helping. Bug reports, fixes for YouTube page changes and new features are all welcome.

## Reporting a problem

- **YouTube changed something and transcripts, lists or comments stop working:** open a [YouTube change](https://github.com/SundarShyamJha/ssj-youtube-transcript/issues/new?template=youtube_change.yml) issue with the video link and what you see.
- **Anything else broken:** open a [bug report](https://github.com/SundarShyamJha/ssj-youtube-transcript/issues/new?template=bug_report.yml).
- **An idea:** open a [feature request](https://github.com/SundarShyamJha/ssj-youtube-transcript/issues/new?template=feature_request.yml).

## Making a change

1. Fork the repo and create a branch.
2. Edit code in `shared/` when the change affects both parts (links, captions, formats, the page reader, the zip writer). Then run `npm run sync` to copy it into `connector/server/shared/` and `extension/shared/`.
3. Run the tests: `npm test` (installs nothing; the page reader tests need `jsdom`, see below). If you changed the extension or the page reader, also run `npm run test:e2e` (needs Playwright and Chrome for Testing, and runs a pretend YouTube on port 443, so run it as root or in a container).
4. Open a pull request that says what changed and how you tested it.

The page reader tests use jsdom, a test-only tool: `npm install --no-save jsdom`, then `npm test`.

## Releasing

Bump the version, the same number everywhere, in `package.json`, `connector/manifest.json`, `connector/server/index.js` (`SERVER_VERSION`), `extension/manifest.json` and `shared/yt-reader.js` (`VERSION`, then `npm run sync`), add it to `CHANGELOG.md`, update `.github/release-notes.md`, and push to `main`. The Release workflow sees the new version, tests, builds both downloads and publishes the release.

## Ground rules

- **No runtime dependencies.** Both parts are plain JavaScript with no libraries, so they are easy to audit and nothing breaks when a package changes.
- **Never get around YouTube's checks.** If YouTube asks "confirm you're not a bot", the user answers it. Pull requests that try to solve, skip or hide such checks won't be merged.
- **Gentle by default.** At most 4 videos read at the same time, each in a normal tab of the user's own Chrome.
- **Respect privacy.** No analytics, no outside servers, no new data leaving the user's computer.
- **Keep the extension and the connector independent.** Each must work on its own; together they back each other up.

## Code of conduct

Be kind and constructive. Harassment or abuse of any kind isn't tolerated; see [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
