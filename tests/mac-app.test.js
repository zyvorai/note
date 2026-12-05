// Copyright 2026 Zyvor AI Labs · https://zyvor.dev
// SPDX-License-Identifier: LicenseRef-Zyvor-Production-2.0

// What the page relies on the Mac wrapper to do. WKWebView silently ignores file inputs, and navigates to a download link,
// unless the app implements these delegate methods.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('mac app: file inputs open a panel and download links are saved, not navigated to', () => {
  const swift = read('desktop/App.swift'), app = read('public/app.js');
  assert.match(app, /type="file"/); assert.match(swift, /runOpenPanelWith/); assert.match(swift, /allowsDirectories/);
  assert.match(app, /a\.download = title \+ '\.html'/); assert.match(swift, /shouldPerformDownload \{ decisionHandler\(\.download\)/);
  assert.match(swift, /didBecome download: WKDownload/); assert.match(swift, /decideDestinationUsing/);
  assert.match(swift, /plainnote\.notice/); assert.match(app, /notice\(msg\) \{ say\(/);
});
