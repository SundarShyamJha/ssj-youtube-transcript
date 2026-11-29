// Copies the shared code into the connector and the extension, so each one is a
// complete, self-contained package. Run after editing anything in shared/:
//   node scripts/sync-shared.js
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const files = fs.readdirSync(path.join(root, 'shared')).filter((f) => f.endsWith('.js'));
for (const dest of ['connector/server/shared', 'extension/shared']) {
  const dir = path.join(root, dest);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of files) fs.copyFileSync(path.join(root, 'shared', f), path.join(dir, f));
  console.log(`synced ${files.length} files -> ${dest}`);
}
