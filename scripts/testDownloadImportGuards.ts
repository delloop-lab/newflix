/**
 * End-to-end guards for premature download import + library upgrade.
 * Run: npx tsx scripts/testDownloadImportGuards.ts
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  LOCAL_MIN_QUIET_MS,
  LOCAL_STABLE_CHECKS,
  REMOTE_MIN_QUIET_MS,
  REMOTE_STABLE_CHECKS,
  hasIncompleteDownloadSuffix,
  minQuietAgeMs,
  neededStableChecks,
  shouldUpgradeLibraryCopy,
} from '../src/services/downloadImportGuards.js';
import { replaceMediaFileWithLarger, relocateMediaFile } from '../src/services/fileOrganize.js';
import { isEffectivelyComplete } from '../src/services/sparseFile.js';

let passed = 0;
function check(name: string, fn: () => void | Promise<void>) {
  return (async () => {
    try {
      await fn();
      passed += 1;
      console.log(`PASS  ${name}`);
    } catch (error) {
      console.error(`FAIL  ${name}`);
      console.error(error);
      process.exitCode = 1;
    }
  })();
}

await check('neededStableChecks: remote requires longer window than local', () => {
  assert.equal(neededStableChecks(false), LOCAL_STABLE_CHECKS);
  assert.equal(neededStableChecks(true), REMOTE_STABLE_CHECKS);
  assert.ok(REMOTE_STABLE_CHECKS > LOCAL_STABLE_CHECKS);
});

await check('minQuietAgeMs: remote quiet window is at least 3 minutes', () => {
  assert.equal(minQuietAgeMs(false), LOCAL_MIN_QUIET_MS);
  assert.equal(minQuietAgeMs(true), REMOTE_MIN_QUIET_MS);
  assert.ok(REMOTE_MIN_QUIET_MS >= 180_000);
});

await check('shouldUpgradeLibraryCopy: upgrades only when meaningfully larger', () => {
  assert.equal(shouldUpgradeLibraryCopy(1_100_000_000, 939_000_000), true);
  assert.equal(shouldUpgradeLibraryCopy(939_000_000, 939_000_000), false);
  assert.equal(shouldUpgradeLibraryCopy(950_000_000, 939_000_000), false); // <5%
  assert.equal(shouldUpgradeLibraryCopy(1_000_000, 0), true);
  assert.equal(shouldUpgradeLibraryCopy(0, 100), false);
});

await check('isEffectivelyComplete: rejects partial allocation locally', () => {
  assert.equal(isEffectivelyComplete(500, 1000), false);
  assert.equal(isEffectivelyComplete(990, 1000), true);
});

await check('Paper Tiger scenario: premature 939MB must upgrade when 1100MB finishes', () => {
  const libraryPremature = 939_524_096;
  const finishedDownload = 1_100_477_689;
  assert.equal(
    shouldUpgradeLibraryCopy(finishedDownload, libraryPremature),
    true,
    'finished incoming must replace premature library copy',
  );
});

await check('hasIncompleteDownloadSuffix: detects client incomplete names', () => {
  assert.equal(hasIncompleteDownloadSuffix('movie.mkv.!qB'), true);
  assert.equal(hasIncompleteDownloadSuffix('movie.mp4.picsee-part'), true);
  assert.equal(hasIncompleteDownloadSuffix('movie.mkv'), false);
  assert.equal(hasIncompleteDownloadSuffix(String.raw`Z:\downloads\incoming\foo.mkv`), false);
});

await check('replaceMediaFileWithLarger: swaps in larger file and removes source', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'picsee-upgrade-'));
  try {
    const destDir = path.join(root, 'Paper Tiger (2026)');
    mkdirSync(destDir, { recursive: true });
    const dest = path.join(destDir, 'Paper Tiger (2026).mp4');
    const src = path.join(root, 'incoming', 'Paper.Tiger.finished.mp4');
    mkdirSync(path.dirname(src), { recursive: true });
    writeFileSync(dest, Buffer.alloc(1000, 1));
    writeFileSync(src, Buffer.alloc(2000, 2));
    const result = await replaceMediaFileWithLarger(src, dest);
    assert.equal(result, dest);
    assert.equal(statSync(dest).size, 2000);
    assert.equal(readFileSync(dest)[0], 2);
    assert.equal(existsSync(src), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await check('replaceMediaFileWithLarger: keepSource leaves qBit path intact', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'picsee-upgrade-keep-'));
  try {
    const dest = path.join(root, 'library', 'movie.mp4');
    const src = path.join(root, 'incoming', 'movie.mp4');
    mkdirSync(path.dirname(dest), { recursive: true });
    mkdirSync(path.dirname(src), { recursive: true });
    writeFileSync(dest, Buffer.alloc(1000, 1));
    writeFileSync(src, Buffer.alloc(2000, 2));
    const result = await replaceMediaFileWithLarger(src, dest, { keepSource: true });
    assert.equal(result, dest);
    assert.equal(statSync(dest).size, 2000);
    assert.equal(existsSync(src), true, 'external client path must remain');
    assert.equal(statSync(src).size, 2000);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await check('replaceMediaFileWithLarger: refuses to replace with smaller/equal file', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'picsee-upgrade-small-'));
  try {
    const dest = path.join(root, 'movie.mp4');
    const src = path.join(root, 'incoming.mp4');
    writeFileSync(dest, Buffer.alloc(2000, 1));
    writeFileSync(src, Buffer.alloc(1000, 2));
    await assert.rejects(() => replaceMediaFileWithLarger(src, dest), /not larger/i);
    assert.equal(statSync(dest).size, 2000);
    assert.equal(existsSync(src), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await check('relocateMediaFile: still refuses silent overwrite without replace helper', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'picsee-relocate-'));
  try {
    const dest = path.join(root, 'movie.mp4');
    const src = path.join(root, 'incoming.mp4');
    writeFileSync(dest, Buffer.alloc(1000, 1));
    writeFileSync(src, Buffer.alloc(2000, 2));
    await assert.rejects(() => relocateMediaFile(src, dest), /will not overwrite/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await check('remote premature-import window: 45s quiet is NOT enough on NAS', () => {
  // Simulate the old buggy threshold vs new guard.
  const ageMs = 45_000;
  assert.ok(ageMs < minQuietAgeMs(true), '45s must fail remote quiet gate');
  assert.ok(ageMs >= minQuietAgeMs(false), '45s is still enough locally');
});

if (process.exitCode && process.exitCode !== 0) {
  console.error(`\n${passed} checks passed before failure.`);
  process.exit(process.exitCode);
}

console.log(`\nAll ${passed} download-import guard checks passed.`);
