import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { getProjectRoot } from '../config/loadPaths.js';

type LifecycleLevel = 'info' | 'warn' | 'error';

const LOG_DIR = path.join(getProjectRoot(), 'logs');
const LOG_FILE = path.join(LOG_DIR, 'server-lifecycle.log');
const RUN_FLAG = path.join(LOG_DIR, 'server-running.json');

let bootLogged = false;
let exitLogged = false;
const startedAt = Date.now();

function ensureLogDir(): void {
  try {
    mkdirSync(LOG_DIR, { recursive: true });
  } catch {
    /* ignore */
  }
}

function formatLine(level: LifecycleLevel, event: string, details?: Record<string, unknown>): string {
  const payload = {
    ts: new Date().toISOString(),
    level,
    event,
    pid: process.pid,
    uptimeSec: Math.round(process.uptime()),
    ...details,
  };
  return `${JSON.stringify(payload)}\n`;
}

/** Append one durable lifecycle line (sync flush — safe right before process.exit). */
export function logServerLifecycle(
  level: LifecycleLevel,
  event: string,
  details?: Record<string, unknown>,
): void {
  const line = formatLine(level, event, details);
  try {
    ensureLogDir();
    appendFileSync(LOG_FILE, line, 'utf8');
  } catch (error) {
    console.error('[lifecycle-log] failed to write', error);
  }
  // Always mirror to console so START-NEWFLIX.bat windows show it too.
  const prefix = `[lifecycle] ${event}`;
  if (level === 'error') console.error(prefix, details ?? '');
  else if (level === 'warn') console.warn(prefix, details ?? '');
  else console.log(prefix, details ?? '');
}

export function getServerLifecycleLogPath(): string {
  return LOG_FILE;
}

export type LifecycleLogEntry = {
  ts?: string;
  level?: string;
  event?: string;
  pid?: number;
  uptimeSec?: number;
  [key: string]: unknown;
};

/** Newest-first entries for Admin. Safe if the log does not exist yet. */
export function readServerLifecycleLog(limit = 120): {
  path: string;
  exists: boolean;
  entries: LifecycleLogEntry[];
  rawLineCount: number;
} {
  const capped = Math.min(Math.max(1, Number(limit) || 120), 500);
  if (!existsSync(LOG_FILE)) {
    return { path: LOG_FILE, exists: false, entries: [], rawLineCount: 0 };
  }
  try {
    const raw = readFileSync(LOG_FILE, 'utf8');
    const lines = raw.split(/\r?\n/).filter((line) => line.trim());
    const entries: LifecycleLogEntry[] = [];
    for (let i = lines.length - 1; i >= 0 && entries.length < capped; i -= 1) {
      try {
        entries.push(JSON.parse(lines[i]) as LifecycleLogEntry);
      } catch {
        entries.push({ event: 'parse-error', level: 'warn', raw: lines[i] });
      }
    }
    return { path: LOG_FILE, exists: true, entries, rawLineCount: lines.length };
  } catch (error) {
    return {
      path: LOG_FILE,
      exists: true,
      entries: [
        {
          event: 'read-error',
          level: 'error',
          message: error instanceof Error ? error.message : String(error),
        },
      ],
      rawLineCount: 0,
    };
  }
}

/** Call once when the process intends to stay up. Detects prior unclean exits. */
export function markServerBoot(extra?: Record<string, unknown>): void {
  if (bootLogged) return;
  bootLogged = true;
  ensureLogDir();

  let previousUnclean: Record<string, unknown> | null = null;
  try {
    if (existsSync(RUN_FLAG)) {
      previousUnclean = JSON.parse(readFileSync(RUN_FLAG, 'utf8')) as Record<string, unknown>;
    }
  } catch {
    previousUnclean = { note: 'run flag present but unreadable' };
  }

  if (previousUnclean) {
    logServerLifecycle('warn', 'previous-run-unclean-exit', {
      previous: previousUnclean,
      hint: 'Last process left a run flag — likely crash, kill, or power loss (not a clean shutdown).',
    });
  }

  const marker = {
    pid: process.pid,
    startedAt: new Date(startedAt).toISOString(),
    ...extra,
  };
  try {
    writeFileSync(RUN_FLAG, JSON.stringify(marker, null, 2), 'utf8');
  } catch {
    /* ignore */
  }

  logServerLifecycle('info', 'server-started', {
    ...extra,
    node: process.version,
    platform: process.platform,
    supervised: process.env.NEWFLIX_SUPERVISED === '1',
  });
}

/** Call for every intentional or forced stop before process.exit. */
export function markServerExit(
  reason: string,
  details?: Record<string, unknown> & { exitCode?: number },
): void {
  if (exitLogged) return;
  exitLogged = true;
  const exitCode = details?.exitCode;
  logServerLifecycle(exitCode && exitCode !== 0 ? 'warn' : 'info', 'server-stopping', {
    reason,
    ...details,
  });
  try {
    if (existsSync(RUN_FLAG)) unlinkSync(RUN_FLAG);
  } catch {
    /* ignore */
  }
}

/** Install process-wide handlers (safe to call once at module load). */
export function installServerLifecycleHandlers(): void {
  process.on('uncaughtException', (error) => {
    logServerLifecycle('error', 'uncaught-exception', {
      message: error?.message || String(error),
      stack: error?.stack || null,
      name: error?.name || null,
    });
    markServerExit('uncaught-exception', {
      exitCode: 1,
      message: error?.message || String(error),
    });
    // Give the sync write a tick, then die so the supervisor can restart.
    setTimeout(() => process.exit(1), 50);
  });

  process.on('unhandledRejection', (reason) => {
    const message =
      reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : String(reason);
    const stack = reason instanceof Error ? reason.stack : null;
    logServerLifecycle('error', 'unhandled-rejection', { message, stack });
    console.error('[unhandledRejection]', reason);
  });

  process.on('beforeExit', (code) => {
    // Only fires when the event loop empties — unusual for a long-running server.
    logServerLifecycle('warn', 'before-exit', { exitCode: code });
  });

  process.on('exit', (code) => {
    // Last chance — sync only, no async.
    if (!exitLogged) {
      try {
        ensureLogDir();
        appendFileSync(
          LOG_FILE,
          formatLine('warn', 'process-exit-without-mark', {
            exitCode: code,
            hint: 'Exit fired without markServerExit — likely hard kill mid-flight or forced termination.',
          }),
          'utf8',
        );
        if (existsSync(RUN_FLAG)) unlinkSync(RUN_FLAG);
      } catch {
        /* ignore */
      }
    }
  });
}
