import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { getProjectRoot } from '../config/loadPaths.js';
import { getSetting, logActivity, setSetting } from '../db/database.js';

const execFileAsync = promisify(execFile);

const DEVICES_SETTING_KEY = 'firetv_devices';
const SERVER_URL_SETTING_KEY = 'firetv_server_url';

export type FireTvDevice = {
  id: string;
  name: string;
  host: string;
  port: number;
  lastStatus?: 'connected' | 'unauthorized' | 'offline' | 'unknown';
  lastModel?: string | null;
  lastMessage?: string | null;
  lastCheckedAt?: string | null;
  lastInstalledAt?: string | null;
};

export type AdbInfo = {
  available: boolean;
  path: string | null;
  version: string | null;
};

export type ApkInfo = {
  available: boolean;
  path: string | null;
  sizeBytes: number | null;
  modifiedAt: string | null;
};

export function getLanServerUrls(port: number): {
  primaryUrl: string;
  candidates: Array<{ name: string; address: string; url: string }>;
} {
  const ifaces = os.networkInterfaces();
  const candidates: Array<{ name: string; address: string; url: string; score: number }> = [];

  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    const lowerName = name.toLowerCase();
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      if (entry.address.startsWith('169.254.')) continue;

      let score = 50;
      if (
        lowerName.includes('virtual') ||
        lowerName.includes('vethernet') ||
        lowerName.includes('wsl') ||
        lowerName.includes('docker') ||
        lowerName.includes('vmware') ||
        lowerName.includes('tailscale')
      ) {
        score -= 40;
      }
      if (lowerName.includes('wi-fi') || lowerName.includes('wifi') || lowerName.includes('ethernet')) {
        score += 30;
      }
      if (entry.address.startsWith('192.168.') || entry.address.startsWith('10.')) {
        score += 20;
      }

      candidates.push({
        name,
        address: entry.address,
        url: `http://${entry.address}:${port}`,
        score,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const clean = candidates.map(({ name, address, url }) => ({ name, address, url }));
  const primaryUrl = clean[0]?.url ?? `http://127.0.0.1:${port}`;
  return { primaryUrl, candidates: clean };
}

export function getConfiguredServerUrl(port: number): string {
  const saved = getSetting(SERVER_URL_SETTING_KEY)?.trim();
  if (saved && (saved.startsWith('http://') || saved.startsWith('https://'))) {
    return saved.replace(/\/+$/, '');
  }
  return getLanServerUrls(port).primaryUrl;
}

export function saveConfiguredServerUrl(url: string): string {
  const cleaned = url.trim().replace(/\/+$/, '');
  if (!cleaned.startsWith('http://') && !cleaned.startsWith('https://')) {
    throw new Error('Server URL must start with http:// or https://');
  }
  setSetting(SERVER_URL_SETTING_KEY, cleaned);
  return cleaned;
}

export function resolveAdbPath(): string | null {
  const root = getProjectRoot();
  const candidates = [
    process.env.NEWFLIX_ADB_PATH,
    path.join(root, 'tools', 'platform-tools', 'adb.exe'),
    path.join(root, 'tools', 'platform-tools', 'adb'),
    'D:\\Android\\Sdk\\platform-tools\\adb.exe',
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', 'adb.exe')
      : null,
    process.env.ANDROID_HOME
      ? path.join(process.env.ANDROID_HOME, 'platform-tools', 'adb.exe')
      : null,
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

const ADB_INFO_TTL_MS = 5 * 60 * 1000;
let adbInfoCache: { at: number; info: AdbInfo } | null = null;

export async function getAdbInfo(): Promise<AdbInfo> {
  if (adbInfoCache && Date.now() - adbInfoCache.at < ADB_INFO_TTL_MS) {
    return adbInfoCache.info;
  }
  const resolved = resolveAdbPath() ?? 'adb';
  let info: AdbInfo;
  try {
    const { stdout } = await execFileAsync(resolved, ['version'], { timeout: 6000 });
    const firstLine = stdout.split(/\r?\n/)[0]?.trim() || 'adb available';
    info = { available: true, path: resolved, version: firstLine };
  } catch {
    info = { available: false, path: resolveAdbPath(), version: null };
  }
  adbInfoCache = { at: Date.now(), info };
  return info;
}

export function resolveApkPath(): string | null {
  const root = getProjectRoot();
  const candidates = [
    process.env.NEWFLIX_APK_PATH,
    path.join(root, 'dist', 'newflix-tv.apk'),
    path.join(root, 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk'),
    path.join(root, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk'),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function getApkInfo(): ApkInfo {
  const apkPath = resolveApkPath();
  if (!apkPath) {
    return { available: false, path: null, sizeBytes: null, modifiedAt: null };
  }
  try {
    const stats = statSync(apkPath);
    return {
      available: true,
      path: apkPath,
      sizeBytes: stats.size,
      modifiedAt: stats.mtime.toISOString(),
    };
  } catch {
    return { available: false, path: apkPath, sizeBytes: null, modifiedAt: null };
  }
}

export function listFireTvDevices(): FireTvDevice[] {
  const raw = getSetting(DEVICES_SETTING_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is FireTvDevice => Boolean(item && typeof item === 'object' && 'host' in item))
      .map((item) => ({
        id: String(item.id || `${item.host}:${item.port || 5555}`),
        name: String(item.name || item.host),
        host: String(item.host).trim(),
        port: Number(item.port) || 5555,
        lastStatus: item.lastStatus ?? 'unknown',
        lastModel: item.lastModel ?? null,
        lastMessage: item.lastMessage ?? null,
        lastCheckedAt: item.lastCheckedAt ?? null,
        lastInstalledAt: item.lastInstalledAt ?? null,
      }));
  } catch {
    return [];
  }
}

export function saveFireTvDevices(devices: FireTvDevice[]): void {
  setSetting(DEVICES_SETTING_KEY, JSON.stringify(devices));
}

export function upsertFireTvDevice(input: {
  id?: string;
  name: string;
  host: string;
  port?: number;
}): FireTvDevice {
  const host = input.host.trim().replace(/^https?:\/\//i, '').split('/')[0] ?? '';
  if (!host || !/^[a-zA-Z0-9._-]+$/.test(host)) {
    throw new Error('Enter a valid Fire Stick IP address or hostname (e.g. 192.168.1.45)');
  }
  const port = Number(input.port) || 5555;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Port must be between 1 and 65535 (default 5555)');
  }
  const name = input.name.trim() || `Fire Stick (${host})`;
  const devices = listFireTvDevices();
  const id = input.id?.trim() || `${host}:${port}`;
  const existingIdx = devices.findIndex((d) => d.id === id || (d.host === host && d.port === port));

  const next: FireTvDevice = {
    ...(existingIdx >= 0 ? devices[existingIdx] : {}),
    id,
    name,
    host,
    port,
  };

  if (existingIdx >= 0) {
    devices[existingIdx] = next;
  } else {
    devices.push(next);
  }
  saveFireTvDevices(devices);
  return next;
}

export function deleteFireTvDevice(id: string): boolean {
  const devices = listFireTvDevices();
  const filtered = devices.filter((d) => d.id !== id);
  if (filtered.length === devices.length) return false;
  saveFireTvDevices(filtered);
  return true;
}

async function runAdb(args: string[], timeoutMs = 20_000): Promise<{ stdout: string; stderr: string }> {
  const adb = resolveAdbPath() ?? 'adb';
  try {
    const result = await execFileAsync(adb, args, { timeout: timeoutMs });
    return { stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  } catch (error: unknown) {
    const err = error as { stdout?: string; stderr?: string; message?: string };
    const detail = [err.stderr, err.stdout, err.message].filter(Boolean).join('\n').trim();
    throw new Error(detail || 'ADB command failed');
  }
}

function updateDeviceStatus(id: string, patch: Partial<FireTvDevice>): FireTvDevice | null {
  const devices = listFireTvDevices();
  const idx = devices.findIndex((d) => d.id === id);
  if (idx < 0) return null;
  devices[idx] = { ...devices[idx], ...patch };
  saveFireTvDevices(devices);
  return devices[idx];
}

export async function probeFireTvDevice(device: FireTvDevice): Promise<{
  status: 'connected' | 'unauthorized' | 'offline';
  model: string | null;
  message: string;
}> {
  const target = `${device.host}:${device.port}`;
  const now = new Date().toISOString();

  let connectOut = '';
  try {
    const res = await runAdb(['connect', target], 12_000);
    connectOut = `${res.stdout}\n${res.stderr}`.trim();
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    updateDeviceStatus(device.id, {
      lastStatus: 'offline',
      lastMessage: msg,
      lastCheckedAt: now,
    });
    return { status: 'offline', model: null, message: msg };
  }

  const list = await runAdb(['devices', '-l'], 10_000);
  const line = list.stdout
    .split(/\r?\n/)
    .find((l) => l.trim().startsWith(target));

  if (!line || line.includes('offline')) {
    const message =
      connectOut ||
      `Could not reach ${target}. Check Fire Stick IP and make sure ADB debugging is ON in Developer Options.`;
    updateDeviceStatus(device.id, {
      lastStatus: 'offline',
      lastMessage: message,
      lastCheckedAt: now,
    });
    return { status: 'offline', model: null, message };
  }

  if (line.includes('unauthorized')) {
    const message =
      'Connected, waiting for approval — look at your TV screen and click "Always allow from this computer" → Allow, then retry.';
    updateDeviceStatus(device.id, {
      lastStatus: 'unauthorized',
      lastMessage: message,
      lastCheckedAt: now,
    });
    return { status: 'unauthorized', model: null, message };
  }

  let model: string | null = null;
  try {
    const res = await runAdb(['-s', target, 'shell', 'getprop', 'ro.product.model'], 8000);
    model = res.stdout.trim() || null;
  } catch {
    // ignore model lookup errors
  }

  const message = model ? `Connected (${model})` : 'Connected and authorized';
  updateDeviceStatus(device.id, {
    lastStatus: 'connected',
    lastModel: model,
    lastMessage: message,
    lastCheckedAt: now,
  });
  return { status: 'connected', model, message };
}

export async function installToFireTvDevice(
  device: FireTvDevice,
  serverUrl: string,
): Promise<{ ok: boolean; message: string; serverUrl: string }> {
  const apkPath = resolveApkPath();
  if (!apkPath) {
    throw new Error('Newflix TV APK not found (expected dist/newflix-tv.apk or android/app/build/outputs/apk/debug/app-debug.apk)');
  }

  const probe = await probeFireTvDevice(device);
  if (probe.status !== 'connected') {
    throw new Error(probe.message);
  }

  const target = `${device.host}:${device.port}`;
  // Always use -r (in-place upgrade), NEVER uninstall, so Fire TV keeps the app pinned in the Home bar.
  const installRes = await runAdb(['-s', target, 'install', '-r', apkPath], 120_000);
  const installOut = `${installRes.stdout}\n${installRes.stderr}`.trim();
  if (!/Success/i.test(installOut)) {
    throw new Error(`APK install failed: ${installOut}`);
  }

  // Launch Newflix and pass the server URL so the Stick immediately connects to this PC (zero remote typing!).
  await runAdb(
    [
      '-s',
      target,
      'shell',
      'am',
      'start',
      '-n',
      'com.newflix.tv/.MainActivity',
      '--es',
      'server_url',
      serverUrl,
    ],
    15_000,
  );

  const now = new Date().toISOString();
  const message = `Installed PicSee APK and pointed Stick at ${serverUrl}`;
  updateDeviceStatus(device.id, {
    lastStatus: 'connected',
    lastMessage: message,
    lastCheckedAt: now,
    lastInstalledAt: now,
  });
  logActivity('info', 'firetv', message, { device: device.name, target, apkPath, serverUrl });
  return { ok: true, message, serverUrl };
}

export async function launchOnFireTvDevice(
  device: FireTvDevice,
  serverUrl: string,
): Promise<{ ok: boolean; message: string }> {
  const probe = await probeFireTvDevice(device);
  if (probe.status !== 'connected') {
    throw new Error(probe.message);
  }
  const target = `${device.host}:${device.port}`;
  await runAdb(
    [
      '-s',
      target,
      'shell',
      'am',
      'start',
      '-n',
      'com.newflix.tv/.MainActivity',
      '--es',
      'server_url',
      serverUrl,
    ],
    15_000,
  );
  return { ok: true, message: `Launched PicSee on ${device.name} (${serverUrl})` };
}

/**
 * Opens a native Windows folder picker dialog on the host PC so the Admin UI
 * can let the user visually select Incoming, Completed, Movies, or TV folders.
 */
export async function browseWindowsFolder(initialDir?: string): Promise<string | null> {
  if (process.platform !== 'win32') {
    throw new Error('Native folder picker is only supported on Windows hosts');
  }
  const safeInitial = initialDir && existsSync(initialDir) ? initialDir.replace(/'/g, "''") : '';
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
    "$dlg.Description = 'Select folder for PicSee'",
    '$dlg.ShowNewFolderButton = $true',
    safeInitial ? `$dlg.SelectedPath = '${safeInitial}'` : '',
    '$top = New-Object System.Windows.Forms.Form',
    '$top.TopMost = $true',
    '$result = $dlg.ShowDialog($top)',
    '$top.Dispose()',
    "if ($result -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }",
  ]
    .filter(Boolean)
    .join('; ');

  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-STA', '-Command', script],
    { timeout: 120_000 },
  );
  const picked = stdout.trim();
  return picked || null;
}
