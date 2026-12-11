import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { getProjectRoot } from './loadPaths.js';

export function getEnvFilePath(): string {
  return path.join(getProjectRoot(), '.env');
}

/** Load key=value pairs from `.env` into process.env (does not override existing values). */
export function loadEnv(): void {
  const envPath = getEnvFilePath();
  if (!existsSync(envPath)) return;

  const text = readFileSync(envPath, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

const EDITABLE_ENV_KEYS = [
  'TMDB_API_KEY',
  'OPENSUBTITLES_API_KEY',
  'OPENSUBTITLES_USERNAME',
  'OPENSUBTITLES_PASSWORD',
  'GITHUB_TOKEN',
] as const;

export type EditableEnvKey = (typeof EDITABLE_ENV_KEYS)[number];

export function getEnvSummary(): Record<
  EditableEnvKey,
  { configured: boolean; preview: string; value?: string }
> {
  const mask = (v: string) =>
    v.length <= 6 ? '••••' : `${v.slice(0, 3)}••••${v.slice(-3)}`;

  const result = {} as Record<EditableEnvKey, { configured: boolean; preview: string; value?: string }>;
  for (const key of EDITABLE_ENV_KEYS) {
    const raw = (process.env[key] ?? '').trim();
    result[key] = {
      configured: raw.length > 0,
      preview: raw ? (key === 'OPENSUBTITLES_USERNAME' ? raw : mask(raw)) : '',
      ...(key === 'OPENSUBTITLES_USERNAME' ? { value: raw } : {}),
    };
  }
  return result;
}

export function saveEnvKeys(updates: Partial<Record<EditableEnvKey, string>>): void {
  const envPath = getEnvFilePath();
  const lines = existsSync(envPath) ? readFileSync(envPath, 'utf8').split(/\r?\n/) : [];
  const remaining = new Map<string, string>();

  for (const key of EDITABLE_ENV_KEYS) {
    const incoming = updates[key];
    if (incoming === undefined) continue;
    const trimmed = incoming.trim();
    remaining.set(key, trimmed);
    process.env[key] = trimmed;
  }

  const nextLines = lines.map((line) => {
    const eq = line.indexOf('=');
    if (eq <= 0 || line.trim().startsWith('#')) return line;
    const key = line.slice(0, eq).trim();
    if (!remaining.has(key)) return line;
    const val = remaining.get(key) ?? '';
    remaining.delete(key);
    return `${key}=${val}`;
  });

  for (const [key, val] of remaining.entries()) {
    nextLines.push(`${key}=${val}`);
  }

  const normalized = `${nextLines.join('\n').replace(/\n+$/, '')}\n`;
  writeFileSync(envPath, normalized, 'utf8');
}

export function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}
