import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJson } from './prompt-store.mjs';
import {
  PLUGIN_ROOT,
  applyGithubReleaseUpdate,
  checkGithubReleaseUpdate,
  checkLocalSourceUpdate,
  compareSemver,
  getPluginVersion
} from './updater.mjs';

const DEFAULT_UPDATE_CHECK_TTL_MS = 6 * 60 * 60 * 1000;
const RATE_LIMIT_BACKOFF_MS = 60 * 60 * 1000;
const ACTIVE_UPDATE_STATUSES = new Set(['preparing', 'downloading', 'verifying', 'installing']);

function normalizeVersion(version) {
  return String(version || '').trim().replace(/^v/i, '');
}

function compactUpdateSnapshot(info) {
  if (!info || typeof info !== 'object') return null;
  return {
    currentVersion: normalizeVersion(info.currentVersion) || '0.0.0',
    latestVersion: info.latestVersion ? normalizeVersion(info.latestVersion) : null,
    sourceVersion: info.sourceVersion ? normalizeVersion(info.sourceVersion) : null,
    repository: typeof info.repository === 'string' ? info.repository : '',
    channel: info.channel === 'local-source' ? 'local-source' : 'github-release',
    mode: typeof info.mode === 'string' ? info.mode : 'copy',
    releaseTag: typeof info.releaseTag === 'string' ? info.releaseTag : '',
    releaseName: typeof info.releaseName === 'string' ? info.releaseName : '',
    releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes.slice(0, 4000) : '',
    releaseUrl: typeof info.releaseUrl === 'string' ? info.releaseUrl : '',
    publishedAt: typeof info.publishedAt === 'string' ? info.publishedAt : '',
    assetName: typeof info.assetName === 'string' ? info.assetName : '',
    assetSize: typeof info.assetSize === 'number' ? info.assetSize : 0,
    hasUpdate: Boolean(info.hasUpdate),
    canAutoApply: Boolean(info.canAutoApply),
    reason: typeof info.reason === 'string' ? info.reason : ''
  };
}

/**
 * Persist GitHub / local update check results and dismissed versions for Commit Pilot.
 */
export function createUpdateCheckStore(
  dataDir,
  {
    pluginRoot = PLUGIN_ROOT,
    now = () => Date.now(),
    checkRemote = (root) => checkGithubReleaseUpdate(root),
    checkLocal = (root) => checkLocalSourceUpdate(root),
    ttlMs = DEFAULT_UPDATE_CHECK_TTL_MS
  } = {}
) {
  const filePath = join(dataDir, 'update-check.json');

  function loadState() {
    if (!existsSync(filePath)) {
      return { checkedAtMs: 0, dismissedVersion: '', latest: null };
    }
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      return {
        checkedAtMs: Number.isFinite(parsed?.checkedAtMs) ? parsed.checkedAtMs : 0,
        dismissedVersion: typeof parsed?.dismissedVersion === 'string' ? parsed.dismissedVersion : '',
        latest: parsed?.latest && typeof parsed.latest === 'object' ? parsed.latest : null
      };
    } catch {
      return { checkedAtMs: 0, dismissedVersion: '', latest: null };
    }
  }

  function saveState(state) {
    try {
      atomicWriteJson(filePath, state);
    } catch {
      // Ignore persistence errors so check flow keeps working.
    }
  }

  function resolveCurrentVersion(overrideVersion) {
    return normalizeVersion(overrideVersion) || normalizeVersion(getPluginVersion(pluginRoot)) || '0.0.0';
  }

  function formatReply(state, currentVersion, { cached = true, error = '' } = {}) {
    const curVer = resolveCurrentVersion(currentVersion);
    let latest = state.latest ? { ...state.latest } : null;
    if (latest?.latestVersion && latest.channel !== 'local-source' && compareSemver(curVer, latest.latestVersion) >= 0) {
      latest = {
        ...latest,
        currentVersion: curVer,
        hasUpdate: false,
        canAutoApply: false
      };
    }

    const dismissedVersion =
      state.dismissedVersion && compareSemver(curVer, state.dismissedVersion) >= 0
        ? ''
        : state.dismissedVersion;

    const targetVer = latest?.latestVersion || '';
    const hasPendingUpdate = Boolean(
      latest?.hasUpdate &&
        targetVer &&
        (latest.channel === 'local-source' || compareSemver(targetVer, curVer) > 0)
    );

    return {
      status: hasPendingUpdate ? 'available' : latest ? 'current' : 'idle',
      currentVersion: curVer,
      version: targetVer,
      latestVersion: targetVer,
      releaseTag: latest?.releaseTag || (targetVer ? `v${targetVer}` : ''),
      releaseName: latest?.releaseName || '',
      notes: latest?.releaseNotes || '',
      releaseNotes: latest?.releaseNotes || '',
      releaseUrl: latest?.releaseUrl || '',
      publishedAt: latest?.publishedAt || '',
      assetName: latest?.assetName || '',
      assetSize: latest?.assetSize || 0,
      repository: latest?.repository || '',
      channel: latest?.channel || 'github-release',
      mode: latest?.mode || 'copy',
      hasUpdate: hasPendingUpdate,
      canInstall: Boolean(hasPendingUpdate && latest?.canAutoApply),
      canAutoApply: Boolean(hasPendingUpdate && latest?.canAutoApply),
      dismissedVersion,
      checkedAtMs: state.checkedAtMs || 0,
      reason: latest?.reason || '',
      cached,
      ...(error ? { error } : {})
    };
  }

  return {
    snapshot(currentVersion) {
      const state = loadState();
      return formatReply(state, currentVersion, { cached: true });
    },

    recordResult(updateInfo, currentVersion) {
      const state = loadState();
      const curVer = resolveCurrentVersion(currentVersion || updateInfo?.currentVersion);
      const compact = compactUpdateSnapshot(updateInfo);
      if (compact && !updateInfo?.error) {
        state.checkedAtMs = now();
        state.latest = compact;
      } else if (compact && compact.hasUpdate) {
        state.latest = compact;
      }
      if (state.dismissedVersion && compareSemver(curVer, state.dismissedVersion) >= 0) {
        state.dismissedVersion = '';
      }
      saveState(state);
      return formatReply(state, curVer, { cached: false, error: updateInfo?.error || '' });
    },

    dismiss(version, currentVersion) {
      const state = loadState();
      const curVer = resolveCurrentVersion(currentVersion);
      const clean = normalizeVersion(version);
      state.dismissedVersion = /^\d+\.\d+\.\d+/.test(clean) ? clean : '';
      saveState(state);
      return formatReply(state, curVer, { cached: true });
    },

    async autoCheck({ force = false, currentVersion } = {}) {
      const curVer = resolveCurrentVersion(currentVersion);
      const state = loadState();
      if (state.dismissedVersion && compareSemver(curVer, state.dismissedVersion) >= 0) {
        state.dismissedVersion = '';
      }

      const local = checkLocal(pluginRoot);
      if (local?.hasUpdate) {
        const nextLatest = compactUpdateSnapshot(local);
        state.latest = nextLatest;
        saveState(state);
        return formatReply(state, curVer, { cached: false });
      }

      const ts = now();
      const elapsed = state.checkedAtMs ? ts - state.checkedAtMs : Infinity;
      const shouldFetch = Boolean(force || !state.checkedAtMs || elapsed >= ttlMs);
      if (!shouldFetch) {
        return formatReply(state, curVer, { cached: true });
      }

      try {
        const remote = await checkRemote(pluginRoot);
        if (remote?.error) {
          if (/403|429/.test(remote.error)) {
            state.checkedAtMs = Math.max(0, ts - Math.max(0, ttlMs - RATE_LIMIT_BACKOFF_MS));
            saveState(state);
          }
          return formatReply(state, curVer, { cached: true, error: remote.error });
        }
        state.checkedAtMs = ts;
        state.latest = compactUpdateSnapshot(remote);
        saveState(state);
        return formatReply(state, curVer, { cached: false });
      } catch (err) {
        return formatReply(state, curVer, {
          cached: true,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
  };
}

/**
 * Coordinate asynchronous update execution and progress reporting for global UI callers.
 */
export function createUpdateManager({
  pluginRoot = PLUGIN_ROOT,
  dataDir,
  checkStore,
  applyUpdate = applyGithubReleaseUpdate,
  onCompleted
} = {}) {
  let currentState = { status: 'idle', version: '', error: '', at: 0 };
  let inflight = null;

  function setState(patch) {
    currentState = {
      ...currentState,
      ...patch,
      at: Date.now()
    };
    return currentState;
  }

  function getStatus(currentVersion) {
    const curVer = normalizeVersion(currentVersion) || normalizeVersion(getPluginVersion(pluginRoot));
    if (ACTIVE_UPDATE_STATUSES.has(currentState.status) && Date.now() - currentState.at > 180_000) {
      setState({ status: 'failed', error: '更新超时，请稍后重试' });
    }
    if (
      currentState.status === 'completed' &&
      curVer &&
      currentState.version &&
      compareSemver(curVer, currentState.version) >= 0
    ) {
      currentState = { status: 'idle', version: '', error: '', at: 0 };
    }
    if (
      currentState.status === 'failed' &&
      ((curVer && currentState.version && compareSemver(curVer, currentState.version) >= 0) ||
        Date.now() - currentState.at > 600_000)
    ) {
      currentState = { status: 'idle', version: '', error: '', at: 0 };
    }
    return { ...currentState };
  }

  async function startUpdate({ expectedVersion = '' } = {}) {
    if (inflight) {
      return { ...currentState };
    }

    const targetVer = normalizeVersion(expectedVersion);
    setState({ status: 'preparing', version: targetVer, error: '' });

    inflight = (async () => {
      try {
        const res = await applyUpdate(pluginRoot, {
          dataDir,
          onProgress: ({ status, version }) => {
            if (status && ACTIVE_UPDATE_STATUSES.has(status)) {
              setState({
                status,
                version: normalizeVersion(version) || currentState.version,
                error: ''
              });
            }
          }
        });

        if (res?.updateInfo && checkStore) {
          checkStore.recordResult(res.updateInfo);
        }

        if (res?.applied) {
          const appliedVersion = normalizeVersion(res.version || res.updateInfo?.currentVersion || targetVer);
          setState({ status: 'completed', version: appliedVersion, error: '' });
          try {
            await onCompleted?.(res);
          } catch {
            // Ignore post-update hook errors.
          }
        } else {
          const reason = res?.updateInfo?.reason || '当前环境不支持自动更新，请前往 GitHub Release 手动下载';
          setState({ status: 'failed', version: targetVer, error: reason });
        }
      } catch (err) {
        setState({
          status: 'failed',
          version: targetVer,
          error: err instanceof Error ? err.message : String(err)
        });
      } finally {
        inflight = null;
      }
    })();

    return { ...currentState };
  }

  return {
    getStatus,
    startUpdate
  };
}
