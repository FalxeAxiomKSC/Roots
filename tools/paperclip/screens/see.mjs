#!/usr/bin/env node
// Takes a picture of a page this container serves, using the browser service, and tells what went wrong on it.
// usage: node see.mjs <http://localhost:PORT/path> <picture.png> [width] [height]
import { createRequire } from 'node:module';

const { chromium } = createRequire('/usr/local/lib/node_modules/')('playwright-core');
const [url, picture, width = 1280, height = 900] = process.argv.slice(2);
if (!url || !picture) { console.error('usage: see.mjs <url> <picture.png> [width] [height]'); process.exit(2); }

// The browser has no network of its own; it reaches only what runs on this container's localhost.
const browser = await chromium.connect(process.env.ROOTS_BROWSER || 'ws://browser:3000/', { exposeNetwork: '<loopback>', timeout: 20_000 });
try {
  const page = await browser.newPage({ viewport: { width: Number(width), height: Number(height) } });
  const faults = [];
  page.on('pageerror', (error) => faults.push(`script error: ${error.message}`));
  page.on('console', (line) => line.type() === 'error' && faults.push(`console: ${line.text()}`));
  page.on('requestfailed', (request) => faults.push(`did not load: ${request.url()}`));
  const answer = await page.goto(url, { waitUntil: 'load', timeout: 30_000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: picture, fullPage: true });
  console.log(`${answer.status()} "${await page.title()}" saved to ${picture}`);
  for (const fault of new Set(faults)) console.log(fault);
} finally { await browser.close(); }
