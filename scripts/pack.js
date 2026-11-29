// Builds both downloads into dist/:
//   dist/ssj-youtube-transcript.mcpb            the Claude Desktop connector
//   dist/ssj-youtube-transcript-extension.zip   the Chrome extension (unzip, then Load unpacked)
// Needs the mcpb CLI (npm i -g @anthropic-ai/mcpb) and the zip command.
'use strict';
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const run = (cmd, cwd) => execSync(cmd, { cwd: cwd || root, stdio: 'inherit' });

run('node scripts/sync-shared.js');
fs.mkdirSync(dist, { recursive: true });
for (const f of ['ssj-youtube-transcript.mcpb', 'ssj-youtube-transcript-extension.zip']) fs.rmSync(path.join(dist, f), { force: true });
run('mcpb validate manifest.json', path.join(root, 'connector'));
run(`mcpb pack . ${path.join(dist, 'ssj-youtube-transcript.mcpb')}`, path.join(root, 'connector'));
// The zip holds one folder, ssj-youtube-transcript-extension/, ready for "Load unpacked".
const stage = path.join(dist, 'ssj-youtube-transcript-extension');
fs.rmSync(stage, { recursive: true, force: true });
fs.cpSync(path.join(root, 'extension'), stage, { recursive: true });
run('zip -qr ssj-youtube-transcript-extension.zip ssj-youtube-transcript-extension', dist);
fs.rmSync(stage, { recursive: true, force: true });
console.log('Built dist/ssj-youtube-transcript.mcpb and dist/ssj-youtube-transcript-extension.zip');
