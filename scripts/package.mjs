#!/usr/bin/env node
/**
 * Builds a zip a person can install without a toolchain.
 *
 * The whole point: "clone the repo, npm install, npm run build, enable
 * developer mode, load unpacked" is five steps and four places to give up.
 * "Download, unzip, load unpacked" is three, and only the last one is unusual.
 *
 * Source maps are stripped — they are 2.6MB of debugging aid that nobody
 * installing a release needs, and they are still in the repo for anyone who
 * builds it themselves.
 */
import { execFileSync } from 'node:child_process';
import { readdir, rm, readFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const out = join(root, 'release');

async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

const manifest = JSON.parse(await readFile(join(root, 'src/manifest.json'), 'utf8'));
const zipName = `feed-organizer-${manifest.version}.zip`;

let stripped = 0;
for await (const file of walk(dist)) {
  if (file.endsWith('.map')) {
    await rm(file);
    stripped++;
  }
}

await mkdir(out, { recursive: true });
await rm(join(out, zipName), { force: true });
execFileSync('zip', ['-qr', join(out, zipName), '.'], { cwd: dist });

const bytes = execFileSync('stat', ['-f%z', join(out, zipName)], { encoding: 'utf8' }).trim();
console.log(`stripped ${stripped} source maps`);
console.log(`release/${zipName} — ${(Number(bytes) / 1024 / 1024).toFixed(1)} MB`);
console.log('\nInstall instructions for the release notes:');
console.log('  1. Download and unzip');
console.log('  2. chrome://extensions → turn on Developer mode');
console.log('  3. "Load unpacked" → pick the unzipped folder');
