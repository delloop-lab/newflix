import { execFile } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { getProjectRoot } from '../config/loadPaths.js';
import { logActivity } from '../db/database.js';
import { bumpAppVersion, ensureAppVersionFile, readAppVersion } from './appVersion.js';
import { registerOwnFolder, safeRmSync } from './deleteGuard.js';

const execFileAsync = promisify(execFile);

const DEFAULT_REPO = 'delloop-lab/newflix';
const DEFAULT_BRANCH = 'main';

export type VersionFile = {
  sha: string;
  shortSha: string;
  message?: string;
  date?: string;
  updatedAt?: string;
  repo?: string;
  branch?: string;
};

export type UpdateCheckResult = {
  repo: string;
  branch: string;
  hasGit: boolean;
  currentSha: string | null;
  currentShortSha: string;
  currentMessage: string | null;
  latestSha: string | null;
  latestShortSha: string | null;
  latestMessage: string | null;
  latestDate: string | null;
  updateAvailable: boolean;
  /** True when local git HEAD already contains commits not on GitHub yet. */
  localAhead?: boolean;
  error?: string;
};

export type ApplyUpdateResult = {
  ok: boolean;
  method: 'git' | 'zip';
  previousSha: string | null;
  newSha: string;
  shortSha: string;
  message: string;
  previousVersion: string;
  version: string;
  dependenciesChanged: boolean;
  restartScheduled: boolean;
};

function versionFilePath(): string {
  return path.join(getProjectRoot(), 'config', 'version.json');
}

function readVersionFile(): VersionFile | null {
  const file = versionFilePath();
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as VersionFile;
  } catch {
    return null;
  }
}

function writeVersionFile(data: VersionFile): void {
  const file = versionFilePath();
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

async function runGit(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd: getProjectRoot(),
    timeout: 60_000,
    windowsHide: true,
  });
  return String(stdout ?? '').trim();
}

async function hasWorkingGitRepo(): Promise<boolean> {
  if (!existsSync(path.join(getProjectRoot(), '.git'))) return false;
  try {
    await runGit(['rev-parse', '--is-inside-work-tree']);
    return true;
  } catch {
    return false;
  }
}

async function getLocalVersion(): Promise<{
  hasGit: boolean;
  sha: string | null;
  shortSha: string;
  message: string | null;
}> {
  const hasGit = await hasWorkingGitRepo();
  if (hasGit) {
    try {
      const sha = await runGit(['rev-parse', 'HEAD']);
      const message = await runGit(['log', '-1', '--pretty=%s']).catch(() => null);
      return {
        hasGit: true,
        sha,
        shortSha: sha.slice(0, 7),
        message,
      };
    } catch {
      /* fall through to version.json */
    }
  }

  const vf = readVersionFile();
  if (vf?.sha) {
    return {
      hasGit: false,
      sha: vf.sha,
      shortSha: vf.shortSha || vf.sha.slice(0, 7),
      message: vf.message ?? null,
    };
  }

  return {
    hasGit,
    sha: null,
    shortSha: 'unknown',
    message: null,
  };
}

function githubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Newflix-Media-Manager',
  };
  const token = (process.env.GITHUB_TOKEN ?? '').trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function fetchLatestGitHubCommit(
  repo = DEFAULT_REPO,
  branch = DEFAULT_BRANCH,
  hasGit = false,
): Promise<{ sha: string; message: string; date: string | null }> {
  const url = `https://api.github.com/repos/${repo}/commits/${encodeURIComponent(branch)}`;
  const res = await fetch(url, {
    headers: githubHeaders(),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.ok) {
    const data = (await res.json()) as {
      sha?: string;
      commit?: { message?: string; author?: { date?: string }; committer?: { date?: string } };
    };
    if (!data.sha) throw new Error('GitHub API returned no commit SHA');
    const firstLine = String(data.commit?.message ?? '').split('\n')[0]?.trim() || '';
    const date = data.commit?.committer?.date ?? data.commit?.author?.date ?? null;
    return { sha: data.sha, message: firstLine, date };
  }

  // Fallback for private repos on git-backed machines (uses local git credentials)
  if (hasGit && (res.status === 404 || res.status === 401 || res.status === 403)) {
    const line = await runGit(['ls-remote', 'origin', `refs/heads/${branch}`]);
    const sha = line.split(/\s+/)[0]?.trim();
    if (sha && /^[0-9a-f]{40}$/i.test(sha)) {
      return {
        sha,
        message: 'Latest commit on origin/' + branch,
        date: null,
      };
    }
  }

  if (res.status === 404 && !(process.env.GITHUB_TOKEN ?? '').trim()) {
    throw new Error(
      'GitHub repo is private (HTTP 404). Add a read-only GitHub Token below (or make the repo public) to enable one-click updates.',
    );
  }
  throw new Error(`GitHub check failed (HTTP ${res.status})`);
}

async function gitAheadBehind(
  branch: string,
  localSha: string | null,
  remoteSha: string,
): Promise<{ updateAvailable: boolean; localAhead: boolean }> {
  if (!localSha) return { updateAvailable: true, localAhead: false };
  if (localSha.toLowerCase() === remoteSha.toLowerCase()) {
    return { updateAvailable: false, localAhead: false };
  }
  try {
    // Prefer live remote tip after fetch so ahead/behind is accurate on DEV git installs.
    await runGit(['fetch', 'origin', branch]);
    const behind = Number((await runGit(['rev-list', '--count', `HEAD..origin/${branch}`])) || 0);
    const ahead = Number((await runGit(['rev-list', '--count', `origin/${branch}..HEAD`])) || 0);
    return {
      updateAvailable: behind > 0,
      localAhead: ahead > 0 && behind === 0,
    };
  } catch {
    // Offline / no remote tracking: fall back to SHA inequality.
    return {
      updateAvailable: localSha.toLowerCase() !== remoteSha.toLowerCase(),
      localAhead: false,
    };
  }
}

export async function checkForGitHubUpdate(): Promise<UpdateCheckResult> {
  const repo = process.env.NEWFLIX_GITHUB_REPO || DEFAULT_REPO;
  const branch = process.env.NEWFLIX_GITHUB_BRANCH || DEFAULT_BRANCH;
  const local = await getLocalVersion();

  try {
    const latest = await fetchLatestGitHubCommit(repo, branch, local.hasGit);
    let updateAvailable = !local.sha || local.sha.toLowerCase() !== latest.sha.toLowerCase();
    let localAhead = false;
    if (local.hasGit) {
      const rel = await gitAheadBehind(branch, local.sha, latest.sha);
      updateAvailable = rel.updateAvailable;
      localAhead = rel.localAhead;
    }
    return {
      repo,
      branch,
      hasGit: local.hasGit,
      currentSha: local.sha,
      currentShortSha: local.shortSha,
      currentMessage: local.message,
      latestSha: latest.sha,
      latestShortSha: latest.sha.slice(0, 7),
      latestMessage: latest.message,
      latestDate: latest.date,
      updateAvailable,
      localAhead,
    };
  } catch (error) {
    return {
      repo,
      branch,
      hasGit: local.hasGit,
      currentSha: local.sha,
      currentShortSha: local.shortSha,
      currentMessage: local.message,
      latestSha: null,
      latestShortSha: null,
      latestMessage: null,
      latestDate: null,
      updateAvailable: false,
      localAhead: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function readPackageDeps(rootDir: string): string {
  try {
    const pkg = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    return JSON.stringify(pkg.dependencies ?? {});
  } catch {
    return '';
  }
}

let updateInProgress = false;

export async function applyGitHubUpdate(): Promise<ApplyUpdateResult> {
  if (updateInProgress) {
    throw new Error('An update is already in progress. Please wait.');
  }
  updateInProgress = true;

  try {
    const repo = process.env.NEWFLIX_GITHUB_REPO || DEFAULT_REPO;
    const branch = process.env.NEWFLIX_GITHUB_BRANCH || DEFAULT_BRANCH;
    const root = getProjectRoot();
    const local = await getLocalVersion();
    const latest = await fetchLatestGitHubCommit(repo, branch, local.hasGit);
    const depsBefore = readPackageDeps(root);

    let method: 'git' | 'zip' = 'zip';

    if (local.hasGit) {
      const status = await runGit(['status', '--porcelain']);
      if (status) {
        throw new Error(
          'Local git repo has uncommitted changes. Commit or stash them before using one-click Update.',
        );
      }
      await runGit(['fetch', 'origin', branch]);
      await runGit(['pull', '--ff-only', 'origin', branch]);
      method = 'git';
    } else {
      // Offline/USB PROD install without git: download GitHub zipball (supports both public & private repos via GITHUB_TOKEN).
      const hasToken = Boolean((process.env.GITHUB_TOKEN ?? '').trim());
      const zipUrl = hasToken
        ? `https://api.github.com/repos/${repo}/zipball/${encodeURIComponent(branch)}`
        : `https://github.com/${repo}/archive/refs/heads/${encodeURIComponent(branch)}.zip`;
      const res = await fetch(zipUrl, {
        headers: githubHeaders(),
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) {
        throw new Error(
          res.status === 404 && !hasToken
            ? 'GitHub repo is private (HTTP 404). Save a read-only GitHub Token below first.'
            : `Could not download GitHub archive (HTTP ${res.status})`,
        );
      }

      const workDir = path.join(os.tmpdir(), `newflix-update-${Date.now()}`);
      registerOwnFolder(workDir);
      const zipPath = path.join(workDir, 'update.zip');
      const extractDir = path.join(workDir, 'extracted');
      mkdirSync(extractDir, { recursive: true });

      try {
        const buf = Buffer.from(await res.arrayBuffer());
        writeFileSync(zipPath, buf);

        await execFileAsync(
          'powershell',
          [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-Command',
            `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
          ],
          { timeout: 120_000, windowsHide: true },
        );

        const entries = readdirSync(extractDir, { withFileTypes: true }).filter((d) =>
          d.isDirectory(),
        );
        const extractedRoot = entries[0] ? path.join(extractDir, entries[0].name) : extractDir;

        // Replace ONLY app code files — NEVER touch .env, config/, data/, tools/, dist/, or node_modules/
        const dirsToReplace = ['src', 'public', 'scripts'];
        for (const dirName of dirsToReplace) {
          const srcDir = path.join(extractedRoot, dirName);
          if (!existsSync(srcDir)) continue;
          const destDir = path.join(root, dirName);
          cpSync(srcDir, destDir, { recursive: true, force: true });
        }

        const filesToCopy = ['package.json', 'package-lock.json', 'tsconfig.json'];
        for (const fileName of filesToCopy) {
          const srcFile = path.join(extractedRoot, fileName);
          if (!existsSync(srcFile)) continue;
          cpSync(srcFile, path.join(root, fileName), { force: true });
        }
      } finally {
        try {
          safeRmSync(workDir, { recursive: true, force: true });
        } catch {
          /* ignore temp cleanup error */
        }
      }
      method = 'zip';
    }

    writeVersionFile({
      sha: latest.sha,
      shortSha: latest.sha.slice(0, 7),
      message: latest.message,
      date: latest.date ?? undefined,
      updatedAt: new Date().toISOString(),
      repo,
      branch,
    });

    ensureAppVersionFile();
    const previousVersion = readAppVersion();
    // Bump PicSee display version only when the installed commit actually changes.
    const version =
      local.sha && local.sha === latest.sha ? previousVersion : bumpAppVersion();

    const depsAfter = readPackageDeps(root);
    const dependenciesChanged = depsBefore !== depsAfter;
    let dependenciesInstalled = false;

    if (dependenciesChanged) {
      try {
        const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
        await execFileAsync(npmBin, ['install', '--no-audit', '--no-fund'], {
          cwd: root,
          timeout: 180_000,
          windowsHide: true,
          shell: process.platform === 'win32',
        });
        dependenciesInstalled = true;
      } catch (installErr) {
        logActivity('warn', 'system', 'Automatic npm install after update failed — run "npm install" manually', {
          error: installErr instanceof Error ? installErr.message : String(installErr),
        });
      }
    }

    logActivity(
      'info',
      'system',
      `Updated PicSee to v${version} (${latest.sha.slice(0, 7)}, ${method})`,
      {
        previousSha: local.sha,
        newSha: latest.sha,
        previousVersion,
        version,
        message: latest.message,
        dependenciesChanged,
        dependenciesInstalled,
      },
    );

    return {
      ok: true,
      method,
      previousSha: local.sha,
      newSha: latest.sha,
      shortSha: latest.sha.slice(0, 7),
      message: latest.message,
      previousVersion,
      version,
      dependenciesChanged: dependenciesChanged && !dependenciesInstalled,
      restartScheduled: true,
    };
  } finally {
    updateInProgress = false;
  }
}
