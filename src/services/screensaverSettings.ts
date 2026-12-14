import { getSetting, setSetting } from '../db/database.js';

const SETTING_KEY = 'screensaver_mode';

export const SCREENSAVER_MODES = ['auto', 'cinema', 'marquee', 'lobbycard', 'ambient', 'off'] as const;
export type ScreensaverMode = (typeof SCREENSAVER_MODES)[number];

const DEFAULT_MODE: ScreensaverMode = 'auto';

export function listScreensaverModeOptions(): Array<{ id: ScreensaverMode; label: string }> {
  return [
    { id: 'auto', label: 'Auto (Cinema → Marquee → Ambient)' },
    { id: 'cinema', label: 'Cinema Drift Only' },
    { id: 'marquee', label: 'Cinema Lobby Marquee' },
    { id: 'lobbycard', label: 'Vintage Lobby Card' },
    { id: 'ambient', label: 'Ambient Black Only' },
    { id: 'off', label: 'Off' },
  ];
}

export function getScreensaverMode(): ScreensaverMode {
  const raw = String(getSetting(SETTING_KEY) || '')
    .trim()
    .toLowerCase();
  return (SCREENSAVER_MODES as readonly string[]).includes(raw)
    ? (raw as ScreensaverMode)
    : DEFAULT_MODE;
}

export function setScreensaverMode(mode: string): ScreensaverMode {
  const next = (SCREENSAVER_MODES as readonly string[]).includes(String(mode || '').trim().toLowerCase())
    ? (String(mode).trim().toLowerCase() as ScreensaverMode)
    : DEFAULT_MODE;
  setSetting(SETTING_KEY, next);
  return next;
}
