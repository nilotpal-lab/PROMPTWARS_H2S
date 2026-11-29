/**
 * @fileoverview Zero-dependency script to mirror isomorphic domain modules from lib/ into public/lib/
 * and verify byte-identical parity when invoked with --check.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(ROOT_DIR, 'lib');
const DEST_DIR = path.join(ROOT_DIR, 'public', 'lib');
const FILES = ['aqi.js', 'impact.js', 'recommender.js', 'validation.js'];

/**
 * Read a file buffer or return null when the file does not exist.
 * @param {string} filePath
 * @returns {Promise<Buffer | null>}
 */
async function readBufferOrNull(filePath) {
  try {
    return await fs.readFile(filePath);
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

/**
 * Verify that every module in lib/ matches public/lib/ byte-for-byte.
 * Sets process.exitCode = 1 if any file is missing or out of sync.
 * @returns {Promise<boolean>}
 */
async function checkSync() {
  let allMatch = true;
  for (const file of FILES) {
    const [srcBuf, destBuf] = await Promise.all([
      fs.readFile(path.join(SRC_DIR, file)),
      readBufferOrNull(path.join(DEST_DIR, file))
    ]);
    if (!destBuf || Buffer.compare(srcBuf, destBuf) !== 0) {
      console.error(`Out of sync: public/lib/${file} differs from lib/${file}. Run: node scripts/sync-lib.mjs`);
      allMatch = false;
    }
  }
  if (!allMatch) {
    process.exitCode = 1;
  }
  return allMatch;
}

/**
 * Copy all isomorphic domain modules from lib/ into public/lib/.
 * @returns {Promise<void>}
 */
async function syncLib() {
  await fs.mkdir(DEST_DIR, { recursive: true });
  for (const file of FILES) {
    const srcPath = path.join(SRC_DIR, file);
    const destPath = path.join(DEST_DIR, file);
    await fs.copyFile(srcPath, destPath);
  }
}

/**
 * CLI entry point supporting default sync mode and --check verification mode.
 * @param {readonly string[]} argv
 * @returns {Promise<void>}
 */
async function main(argv) {
  if (argv.includes('--check')) {
    await checkSync();
    return;
  }
  await syncLib();
}

await main(process.argv.slice(2));
