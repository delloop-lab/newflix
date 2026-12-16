import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { getProjectRoot } from '../config/loadPaths.js';

const START_VERSION = '1.03.00';
/** Each release bumps the middle segment by +0.10 (e.g. 1.04.1 → 1.14.0). */
const BUMP_MINOR = 10;

type AppVersionFile = {
  version: string;
  updatedAt?: string;
};

function versionFilePath(): string {
  return path.join(getProjectRoot(), 'config', 'app-version.json');
}

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

export function formatAppVersion(major: number, minor: number, patch: number): string {
  return `${Math.max(0, Math.floor(major))}.${pad2(minor)}.${pad2(patch)}`;
}

export function parseAppVersion(raw: string): { major: number; minor: number; patch: number } | null {
  const text = String(raw || '')
    .trim()
    .replace(/^v/i, '');
  const match = text.match(/^(\d+)\.(\d{1,2})\.(\d{1,2})$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

function readVersionFile(): AppVersionFile | null {
  const file = versionFilePath();
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as AppVersionFile;
  } catch {
    return null;
  }
}

function writeVersionFile(data: AppVersionFile): void {
  const file = versionFilePath();
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function readPackageVersion(): string | null {
  try {
    const pkgPath = path.join(getProjectRoot(), 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8').replace(/^\uFEFF/, '')) as { version?: string };
    const v = String(pkg.version || '').trim().replace(/^v/i, '');
    return parseAppVersion(v) ? v : null;
  } catch {
    return null;
  }
}

function versionRank(v: string): number {
  const p = parseAppVersion(v);
  if (!p) return -1;
  return p.major * 10000 + p.minor * 100 + p.patch;
}

/** User-facing PicSee version (e.g. 1.03.00). Stored under config/ so zip updates keep it. */
export function readAppVersion(): string {
  const fromFile = String(readVersionFile()?.version || '')
    .trim()
    .replace(/^v/i, '');
  const fileOk = parseAppVersion(fromFile) ? fromFile : null;
  const fromPkg = readPackageVersion();
  if (fileOk && fromPkg) {
    return versionRank(fromPkg) > versionRank(fileOk) ? fromPkg : fileOk;
  }
  if (fileOk) return fileOk;
  if (fromPkg) return fromPkg;
  return START_VERSION;
}

export function ensureAppVersionFile(): string {
  const current = readAppVersion();
  const stored = String(readVersionFile()?.version || '')
    .trim()
    .replace(/^v/i, '');
  if (!parseAppVersion(stored) || versionRank(current) > versionRank(stored)) {
    writeVersionFile({ version: current, updatedAt: new Date().toISOString() });
  }
  return current;
}

/** Bump by +0.10 on the middle segment (1.04.1 → 1.14.0 → 1.24.0 …). */
export function bumpAppVersion(): string {
  const parsed = parseAppVersion(readAppVersion()) || parseAppVersion(START_VERSION)!;
  let { major, minor } = parsed;
  minor += BUMP_MINOR;
  if (minor >= 100) {
    minor -= 100;
    major += 1;
  }
  const next = formatAppVersion(major, minor, 0);
  writeVersionFile({ version: next, updatedAt: new Date().toISOString() });
  return next;
}
