(() => {
  const boot = globalThis.__agyCommitPilotBoot || {};
  const version = String(boot.version || '0.0.0').replace(/^v/i, '');
  const buildId = String(boot.buildId || version);
  let language = boot.language === 'en' ? 'en' : 'zh-CN';

  if (globalThis.__agyCommitPilot?.buildId === buildId && globalThis.__agyCommitPilot?.active) {
    return;
  }
  globalThis.__agyCommitPilot?.dispose?.();

  if (!document?.head || !document?.body) {
    if (!globalThis.__agyCommitPilotPending) {
      globalThis.__agyCommitPilotPending = true;
      const retry = () => {
        delete globalThis.__agyCommitPilotPending;
        if (document?.head && document?.body) initialize();
      };
      if (document?.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', retry, { once: true });
      } else {
        setTimeout(retry, 200);
      }
    }
    return;
  }

  initialize();

  function initialize() {
    if (globalThis.__agyCommitPilot?.buildId === buildId && globalThis.__agyCommitPilot?.active) return;

    let disposed = false;
    let sequence = 0;
    const pending = new Map();
    let updateNotice = null;
    let updateInstallState = null;
    let updateBannerCleanup = null;
    let updateBannerEl = null;
    let updateBannerKey = '';
    let notesModalCleanup = null;
    let installPollTimer = null;
    let startupTimer = null;
    let periodicTimer = null;
    let loadingCheck = null;
    let bodyObserver = null;
    let themeObserver = null;
    let themeSyncTimer = null;
    let lastThemeSig = '';
    let iframeStyleEl = null;
    let iframeObserver = null;
    let onWindowMessage = null;
    const trackedIframes = new Map();

    if (typeof document.querySelectorAll === 'function') {
      for (const existing of document.querySelectorAll('iframe')) {
        if (existing?.dataset) existing.dataset.cpIframeReady = 'true';
      }
    }

    if (typeof document.head?.append === 'function' && typeof document.createElement === 'function') {
      iframeStyleEl = document.createElement('style');
      iframeStyleEl.dataset.agyCommitPilotIframeStyle = 'true';
      iframeStyleEl.textContent = [
        '.dark iframe, html[data-theme="dark"] iframe { background-color: var(--background, #1e1f26); color-scheme: dark; }',
        'iframe[src*="antigravity-mcp-app"]:not([data-cp-iframe-ready="true"]),',
        '.dark iframe:not([data-cp-iframe-ready="true"]),',
        'html[data-theme="dark"] iframe:not([data-cp-iframe-ready="true"]) { opacity: 0 !important; }'
      ].join('\n');
      document.head.append(iframeStyleEl);
    }

    const uiText = (zh, en) => (language === 'en' ? en : zh);

    function detectLanguage(nextLang) {
      if (nextLang === 'en' || nextLang === 'zh-CN') {
        language = nextLang;
        return;
      }
      try {
        const ptLang = globalThis.localStorage?.getItem?.('agy-powertools-language');
        if (ptLang === 'en') {
          language = 'en';
          return;
        }
        if (ptLang && ptLang.startsWith('zh')) {
          language = 'zh-CN';
          return;
        }
      } catch {
        // Ignore storage errors.
      }
      const docLang = String(document.documentElement?.lang || '').toLowerCase();
      if (docLang.startsWith('en') && boot.language !== 'zh-CN') {
        language = 'en';
      }
    }

    detectLanguage(boot.language);

    globalThis.__agyCommitPilotReceive = (id, reply) => {
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      clearTimeout(entry.timer);
      if (reply && typeof reply === 'object' && reply.error && reply.__rpcError) {
        entry.reject(new Error(reply.error));
      } else {
        entry.resolve(reply);
      }
    };

    function request(method, params = {}) {
      if (disposed) return Promise.reject(new Error('Commit Pilot notifier disposed'));
      if (typeof globalThis.__agyCommitPilotHost !== 'function') {
        return Promise.reject(new Error('Commit Pilot host bridge unavailable'));
      }
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Commit Pilot request timeout: ${method}`));
        }, 20_000);
        pending.set(id, { resolve, reject, timer });
        try {
          globalThis.__agyCommitPilotHost(JSON.stringify({ id, method, ...params }));
        } catch (err) {
          pending.delete(id);
          clearTimeout(timer);
          reject(err);
        }
      });
    }

    function compareSemver(a, b) {
      const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
      const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
      for (let i = 0; i < 3; i++) {
        if ((pa[i] || 0) > (pb[i] || 0)) return 1;
        if ((pa[i] || 0) < (pb[i] || 0)) return -1;
      }
      return 0;
    }

    function hasPendingUpdate() {
      if (!updateNotice?.hasUpdate) return false;
      const targetVer = String(updateNotice.version || updateNotice.latestVersion || '').trim();
      if (!targetVer) return false;
      if (updateNotice.channel !== 'local-source' && compareSemver(targetVer, version) <= 0) return false;
      if (targetVer && targetVer === updateNotice.dismissedVersion) return false;
      return true;
    }

    function extractUpdateSummary(notes) {
      const lines = String(notes || '').replace(/\r\n?/g, '\n').split('\n');
      const skipHeadingRe = /^(?:#+\s*)?(?:what'?s changed|release notes|changelog|更新说明|更新内容|变更记录|full changelog)\b/i;
      const cleanLine = (line) =>
        line
          .replace(/^[-*+•]\s+/, '')
          .replace(/^\d+\.\s+/, '')
          .replace(/\*\*([^*]+)\*\*/g, '$1')
          .replace(/__([^_]+)__/g, '$1')
          .replace(/`([^`]+)`/g, '$1')
          .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
          .replace(/\s+/g, ' ')
          .trim();

      const fallbackCandidates = [];
      for (const raw of lines) {
        const trimmed = raw.trim();
        if (!trimmed) continue;
        if (/^#{1,6}\s+/.test(trimmed)) continue;
        if (/^full changelog\s*:/i.test(trimmed) || /^https?:\/\//i.test(trimmed)) continue;
        if (skipHeadingRe.test(trimmed)) continue;
        if (/^[-*+]\s+/.test(trimmed)) {
          const text = cleanLine(trimmed);
          if (text) return text.length > 96 ? `${text.slice(0, 95)}…` : text;
        }
        const text = cleanLine(trimmed);
        if (text) fallbackCandidates.push(text);
      }
      const first = fallbackCandidates[0] || '';
      return first.length > 96 ? `${first.slice(0, 95)}…` : first;
    }

    function computeBottomOffset() {
      const base = 18;
      if (!document?.body) return base;
      const siblingSelectors = [
        '[data-testid="agy-update-prompt-banner"]',
        '[data-testid="agy-proxy-prompt-banner"]',
        '[data-testid="agy-autoswitch-banner"]'
      ];
      let highestTop = null;
      const vh = Number(globalThis.innerHeight) || document.documentElement?.clientHeight || 0;
      for (const sel of siblingSelectors) {
        const nodes = document.querySelectorAll(sel);
        for (const el of nodes) {
          if (!el || el === updateBannerEl || !el.isConnected) continue;
          const rect = el.getBoundingClientRect?.();
          if (!rect || rect.height <= 0 || rect.width <= 0) continue;
          if (highestTop === null || rect.top < highestTop) {
            highestTop = rect.top;
          }
        }
      }
      if (highestTop !== null && vh > 0) {
        const occupiedFromBottom = Math.max(0, Math.round(vh - highestTop));
        if (occupiedFromBottom > 0) {
          return Math.min(Math.max(base, occupiedFromBottom + 10), Math.max(base, vh - 180));
        }
      }
      return base;
    }

    function syncBannerPosition() {
      if (updateBannerEl && updateBannerEl.isConnected) {
        updateBannerEl.style.bottom = `${computeBottomOffset()}px`;
      }
    }

    function hideNotesModal() {
      notesModalCleanup?.();
      notesModalCleanup = null;
    }

    function openNotesModal() {
      hideNotesModal();
      if (disposed || !document?.body) return;
      const targetVer = String(updateNotice?.version || updateNotice?.latestVersion || updateInstallState?.version || '').trim();
      const backdrop = document.createElement('div');
      backdrop.dataset.agyCommitPilotRoot = 'update-notes-modal';
      backdrop.dataset.testid = 'cp-update-notes-modal';
      backdrop.setAttribute(
        'style',
        'position:fixed;inset:0;z-index:9160;background:rgba(0,0,0,.46);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:16px'
      );

      const card = document.createElement('div');
      card.setAttribute(
        'style',
        'width:480px;max-width:calc(100vw - 32px);max-height:80vh;padding:16px;border-radius:12px;border:1px solid var(--border);background:var(--card);color:var(--foreground);box-shadow:0 18px 44px rgba(0,0,0,.28);display:flex;flex-direction:column;gap:12px;font-size:12.5px'
      );

      const head = document.createElement('div');
      head.setAttribute('style', 'display:flex;align-items:center;justify-content:space-between;gap:8px');

      const titleGroup = document.createElement('div');
      titleGroup.setAttribute('style', 'display:flex;align-items:center;gap:8px;min-width:0;font-weight:600;font-size:14px');
      const titleText = document.createElement('span');
      titleText.textContent = uiText('Commit Pilot 更新说明', 'Commit Pilot release notes');
      const pill = document.createElement('span');
      pill.setAttribute(
        'style',
        'font-size:11px;font-weight:500;font-variant-numeric:tabular-nums;padding:1px 7px;border-radius:9999px;background:color-mix(in srgb,var(--secondary) 85%,transparent);color:var(--muted-foreground);border:1px solid color-mix(in srgb,var(--border) 85%,transparent)'
      );
      pill.textContent = targetVer ? `v${version} -> v${targetVer}` : `v${version}`;
      titleGroup.append(titleText, pill);

      const closeIcon = document.createElement('button');
      closeIcon.type = 'button';
      closeIcon.textContent = '×';
      closeIcon.setAttribute('aria-label', uiText('关闭', 'Close'));
      closeIcon.setAttribute(
        'style',
        'width:24px;height:24px;border-radius:6px;border:1px solid var(--border);background:transparent;color:var(--muted-foreground);cursor:pointer;font-size:16px;line-height:1;display:inline-flex;align-items:center;justify-content:center'
      );
      closeIcon.addEventListener('click', hideNotesModal);
      head.append(titleGroup, closeIcon);

      const meta = document.createElement('div');
      meta.setAttribute('style', 'font-size:11.5px;color:var(--muted-foreground);display:flex;flex-wrap:wrap;gap:8px');
      const channelLabel = updateNotice?.channel === 'local-source'
        ? uiText('本地源码构建', 'Local source build')
        : 'GitHub Release';
      const publishedLabel = updateNotice?.publishedAt
        ? new Date(updateNotice.publishedAt).toLocaleString()
        : '';
      meta.textContent = [channelLabel, publishedLabel].filter(Boolean).join(' · ');

      const notesBody = document.createElement('div');
      notesBody.setAttribute(
        'style',
        'max-height:44vh;overflow:auto;padding:10px 12px;border-radius:8px;border:1px solid var(--border);background:color-mix(in srgb,var(--secondary) 50%,transparent);white-space:pre-wrap;word-break:break-word;line-height:1.55;font-size:12px;color:var(--foreground)'
      );
      notesBody.textContent =
        String(updateNotice?.releaseNotes || updateNotice?.notes || '').trim() ||
        String(updateNotice?.reason || '').trim() ||
        uiText('暂无详细更新说明，可前往 GitHub Release 页面查看提交记录。', 'No release notes provided. View the GitHub Release page for full details.');

      const footer = document.createElement('div');
      footer.setAttribute('style', 'display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap');

      const mkBtn = (label, variant, onClick) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = label;
        btn.setAttribute(
          'style',
          variant === 'primary'
            ? 'padding:5px 12px;border-radius:7px;border:1px solid transparent;background:var(--primary);color:var(--primary-foreground,#fff);cursor:pointer;font:inherit;font-weight:500'
            : variant === 'secondary'
              ? 'padding:5px 10px;border-radius:7px;border:1px solid var(--border);background:var(--secondary);color:var(--foreground);cursor:pointer;font:inherit'
              : 'padding:5px 8px;border-radius:7px;border:1px solid transparent;background:transparent;color:var(--muted-foreground);cursor:pointer;font:inherit'
        );
        btn.addEventListener('click', onClick);
        return btn;
      };

      if (targetVer) {
        footer.append(
          mkBtn(uiText('忽略此版本', 'Skip version'), 'ghost', () => {
            hideNotesModal();
            void dismissUpdate(targetVer);
          })
        );
      }

      if (updateNotice?.releaseUrl) {
        footer.append(
          mkBtn(uiText('在 GitHub 查看', 'View on GitHub'), 'secondary', () => {
            try {
              globalThis.open(updateNotice.releaseUrl, '_blank', 'noopener,noreferrer');
            } catch {
              // Ignore popup errors.
            }
          })
        );
      }

      footer.append(mkBtn(uiText('关闭', 'Close'), 'secondary', hideNotesModal));

      if (updateNotice?.canInstall || updateNotice?.canAutoApply) {
        footer.append(
          mkBtn(uiText('立即更新', 'Update now'), 'primary', () => {
            hideNotesModal();
            void installAvailableUpdate(targetVer);
          })
        );
      }

      card.append(head, meta, notesBody, footer);
      backdrop.append(card);
      card.addEventListener('click', (e) => e.stopPropagation());
      backdrop.addEventListener('click', hideNotesModal);

      const onKeyDown = (e) => {
        if (e.key === 'Escape') hideNotesModal();
      };
      document.addEventListener('keydown', onKeyDown, true);
      document.body.append(backdrop);
      notesModalCleanup = () => {
        document.removeEventListener('keydown', onKeyDown, true);
        backdrop.remove();
      };
    }

    function hideUpdateBanner() {
      updateBannerCleanup?.();
      updateBannerCleanup = null;
      updateBannerEl = null;
      updateBannerKey = '';
    }

    function stopInstallPoll() {
      if (installPollTimer) {
        clearInterval(installPollTimer);
        installPollTimer = null;
      }
    }

    function startInstallPoll(targetVersion) {
      stopInstallPoll();
      const checkOnce = async () => {
        if (disposed) {
          stopInstallPoll();
          return;
        }
        try {
          const st = await request('update.status');
          if (disposed) return;
          updateInstallState = st;
          if (!['preparing', 'downloading', 'verifying', 'installing'].includes(st?.status)) {
            stopInstallPoll();
            if (st?.status === 'completed') {
              updateNotice = {
                ...(updateNotice || {}),
                hasUpdate: false,
                status: 'current',
                version: targetVersion || st.version
              };
            }
          }
          syncUpdateBanner();
        } catch {
          // Keep polling until sidecar responds or settles.
        }
      };
      installPollTimer = setInterval(() => {
        void checkOnce();
      }, 700);
    }

    async function installAvailableUpdate(targetVersion) {
      const ver = String(targetVersion || updateNotice?.version || updateNotice?.latestVersion || '').trim();
      if (!ver || disposed) return null;
      updateInstallState = { status: 'preparing', version: ver };
      syncUpdateBanner();
      try {
        const res = await request('update.install', { version: ver });
        updateInstallState = res || { status: 'preparing', version: ver };
        if (['preparing', 'downloading', 'verifying', 'installing'].includes(updateInstallState.status)) {
          startInstallPoll(ver);
        }
        syncUpdateBanner();
        return res;
      } catch (err) {
        updateInstallState = {
          status: 'failed',
          version: ver,
          error: err instanceof Error ? err.message : String(err)
        };
        syncUpdateBanner();
        return updateInstallState;
      }
    }

    async function dismissUpdate(targetVersion) {
      const ver = String(targetVersion || updateNotice?.version || updateNotice?.latestVersion || '').trim();
      if (!ver) return null;
      updateNotice = { ...(updateNotice || {}), dismissedVersion: ver };
      hideUpdateBanner();
      try {
        const next = await request('update.dismiss', { version: ver });
        if (next && typeof next === 'object') {
          updateNotice = next;
          syncUpdateBanner();
        }
        return next;
      } catch {
        return updateNotice;
      }
    }

    function syncUpdateBanner() {
      const instStatus = updateInstallState?.status || 'idle';
      const activeInstall =
        ['preparing', 'downloading', 'verifying', 'installing', 'failed', 'completed'].includes(instStatus) &&
        Boolean(updateInstallState?.version);
      const shouldShow = Boolean(!disposed && (hasPendingUpdate() || activeInstall));

      if (!shouldShow) {
        hideUpdateBanner();
        return;
      }
      if (typeof document?.createElement !== 'function' || !document.body) return;

      const targetVer = String(
        updateNotice?.version || updateNotice?.latestVersion || updateInstallState?.version || ''
      ).trim();
      const key = `${targetVer}|${instStatus}|${updateInstallState?.error || ''}|${language}|${updateNotice?.canInstall ? 1 : 0}|${updateNotice?.channel || ''}`;
      if (updateBannerKey === key && updateBannerCleanup && updateBannerEl?.isConnected) {
        syncBannerPosition();
        return;
      }

      updateBannerCleanup?.();
      updateBannerCleanup = null;
      updateBannerEl = null;
      updateBannerKey = key;

      const host = document.createElement('div');
      host.dataset.agyCommitPilotRoot = 'update-prompt-banner';
      host.dataset.testid = 'cp-update-prompt-banner';
      host.setAttribute('role', 'status');
      host.setAttribute(
        'style',
        `position:fixed;right:18px;bottom:${computeBottomOffset()}px;z-index:9140;width:368px;max-width:calc(100vw - 36px);padding:13px 14px;border-radius:12px;border:1px solid var(--border);background:var(--card);color:var(--foreground);box-shadow:0 10px 28px rgba(0,0,0,.18);display:flex;flex-direction:column;gap:9px;font-size:12px;transition:bottom 160ms ease`
      );

      const head = document.createElement('div');
      head.setAttribute('style', 'display:flex;align-items:center;justify-content:space-between;gap:8px');
      const titleWrap = document.createElement('div');
      titleWrap.setAttribute(
        'style',
        'display:inline-flex;align-items:center;gap:7px;min-width:0;font-weight:600;font-size:13px'
      );
      const dot = document.createElement('span');
      const dotColor =
        instStatus === 'completed'
          ? 'var(--success, #22c55e)'
          : instStatus === 'failed'
            ? 'var(--error, #ef4444)'
            : 'var(--muted-foreground)';
      dot.setAttribute('style', `width:7px;height:7px;border-radius:9999px;flex:none;background:${dotColor}`);

      const titleSpan = document.createElement('span');
      titleSpan.textContent =
        instStatus === 'completed'
          ? uiText('Commit Pilot 更新完成', 'Commit Pilot updated')
          : uiText('发现 Commit Pilot 新版本', 'Commit Pilot update available');
      titleWrap.append(dot, titleSpan);

      const verPill = document.createElement('span');
      verPill.dataset.testid = 'cp-update-banner-version';
      verPill.setAttribute(
        'style',
        'flex:none;font-size:11px;font-weight:500;font-variant-numeric:tabular-nums;padding:1px 7px;border-radius:9999px;background:color-mix(in srgb,var(--secondary) 85%,transparent);color:var(--muted-foreground);border:1px solid color-mix(in srgb,var(--border) 85%,transparent)'
      );
      verPill.textContent = targetVer ? `v${version} -> v${targetVer}` : `v${version}`;
      head.append(titleWrap, verPill);

      const msgEl = document.createElement('div');
      msgEl.setAttribute(
        'style',
        'line-height:1.5;color:var(--muted-foreground);word-break:break-word;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden'
      );
      const progressText = {
        preparing: uiText('正在准备更新…', 'Preparing update…'),
        downloading: uiText('正在下载更新包…', 'Downloading package…'),
        verifying: uiText('正在校验文件完整性…', 'Verifying package checksum…'),
        installing: uiText('正在安装新版本…', 'Installing update…')
      };

      if (progressText[instStatus]) {
        msgEl.textContent = progressText[instStatus];
      } else if (instStatus === 'completed') {
        msgEl.textContent = uiText(
          `已安装 v${targetVer}，MCP 服务已重载，重新打开 Commit Pilot 面板即可使用新版本。`,
          `Installed v${targetVer}. MCP server reloaded; reopen Commit Pilot to use the new version.`
        );
      } else if (instStatus === 'failed') {
        const baseErr = uiText(
          '更新失败，请稍后重试或前往发布页下载。',
          'Update failed. Retry or download from the release page.'
        );
        msgEl.textContent = updateInstallState?.error ? `${baseErr} (${updateInstallState.error})` : baseErr;
      } else {
        const summary = extractUpdateSummary(updateNotice?.releaseNotes || updateNotice?.notes);
        msgEl.textContent =
          summary ||
          (updateNotice?.channel === 'local-source'
            ? uiText('检测到本地源码有新构建改动，支持一键同步更新。', 'Local source changes detected with one-click sync.')
            : uiText(
                '包含功能改进与问题修复，支持 SHA-256 校验与一键在线更新。',
                'Includes improvements and fixes with verified one-click update.'
              ));
      }

      const actions = document.createElement('div');
      actions.setAttribute(
        'style',
        'display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap;padding-top:1px'
      );

      const makeBtn = (label, variant, testId, onClick) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = label;
        btn.dataset.testid = testId;
        btn.setAttribute(
          'style',
          variant === 'primary'
            ? 'padding:5px 11px;border-radius:7px;border:1px solid transparent;background:var(--primary);color:var(--primary-foreground,#fff);cursor:pointer;font:inherit;font-weight:500'
            : variant === 'secondary'
              ? 'padding:5px 10px;border-radius:7px;border:1px solid var(--border);background:var(--secondary);color:var(--foreground);cursor:pointer;font:inherit'
              : 'padding:5px 8px;border-radius:7px;border:1px solid transparent;background:transparent;color:var(--muted-foreground);cursor:pointer;font:inherit'
        );
        btn.addEventListener('click', onClick);
        return btn;
      };

      const isInstalling = Boolean(progressText[instStatus]);
      if (!isInstalling && instStatus !== 'completed') {
        actions.append(
          makeBtn(uiText('忽略此版本', 'Skip version'), 'ghost', 'cp-update-banner-dismiss', () => {
            void dismissUpdate(targetVer);
          }),
          makeBtn(uiText('更新说明', 'Release notes'), 'secondary', 'cp-update-banner-notes', () => {
            openNotesModal();
          })
        );
        if (updateNotice?.canInstall || updateNotice?.canAutoApply) {
          actions.append(
            makeBtn(
              instStatus === 'failed' ? uiText('重试更新', 'Retry') : uiText('立即更新', 'Update now'),
              'primary',
              'cp-update-banner-install',
              () => {
                void installAvailableUpdate(targetVer);
              }
            )
          );
        } else if (updateNotice?.releaseUrl) {
          actions.append(
            makeBtn(uiText('查看发布页', 'View release'), 'primary', 'cp-update-banner-release', () => {
              try {
                globalThis.open(updateNotice.releaseUrl, '_blank', 'noopener,noreferrer');
              } catch {
                // Ignore popup errors.
              }
            })
          );
        }
      } else if (instStatus === 'completed') {
        actions.append(
          makeBtn(uiText('知道了', 'Done'), 'secondary', 'cp-update-banner-done', () => {
            updateInstallState = null;
            updateNotice = { ...(updateNotice || {}), hasUpdate: false, status: 'current', version: targetVer };
            hideUpdateBanner();
            void request('update.ackCompleted', { version: targetVer }).catch(() => {});
          })
        );
      }

      host.append(head, msgEl);
      if (actions.children.length > 0) host.append(actions);
      document.body.append(host);
      updateBannerEl = host;
      updateBannerCleanup = () => {
        host.remove();
      };
    }

    function checkForUpdateNotice({ force = false } = {}) {
      if (disposed) return Promise.resolve(null);
      if (loadingCheck && !force) return loadingCheck;
      const reqPromise = request('update.autoCheck', { force: force === true })
        .then((next) => {
          if (disposed || !next || typeof next !== 'object') return next;
          if (next.language) detectLanguage(next.language);
          updateNotice = next;
          syncUpdateBanner();
          return next;
        })
        .catch(() => null)
        .finally(() => {
          if (loadingCheck === reqPromise) loadingCheck = null;
        });
      loadingCheck = reqPromise;
      return reqPromise;
    }

    function collectHostTheme() {
      const rootEl = document.documentElement;
      const bodyEl = document.body;
      let theme = '';
      if (rootEl?.classList?.contains?.('dark') || rootEl?.dataset?.theme === 'dark') {
        theme = 'dark';
      } else if (rootEl?.classList?.contains?.('light') || rootEl?.dataset?.theme === 'light') {
        theme = 'light';
      }

      const csRoot = typeof globalThis.getComputedStyle === 'function' && rootEl
        ? globalThis.getComputedStyle(rootEl)
        : null;
      const csBody = typeof globalThis.getComputedStyle === 'function' && bodyEl
        ? globalThis.getComputedStyle(bodyEl)
        : null;

      if (!theme && csBody?.backgroundColor) {
        const rgb = csBody.backgroundColor.match(/\d+(?:\.\d+)?/g);
        if (rgb && rgb.length >= 3) {
          const lum = 0.299 * Number(rgb[0]) + 0.587 * Number(rgb[1]) + 0.114 * Number(rgb[2]);
          theme = lum < 128 ? 'dark' : 'light';
        }
      }
      if (!theme && typeof globalThis.matchMedia === 'function') {
        try {
          theme = globalThis.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
        } catch {
          // Ignore matchMedia errors.
        }
      }

      const variables = {};
      if (csRoot && typeof csRoot.getPropertyValue === 'function') {
        const readVar = (...names) => {
          for (const name of names) {
            const val = String(csRoot.getPropertyValue(name) || '').trim();
            if (val) return val;
          }
          return '';
        };
        const mappings = [
          ['--color-background-primary', ['--background']],
          ['--color-background-secondary', ['--card', '--sidebar']],
          ['--color-background-tertiary', ['--secondary', '--muted']],
          ['--color-text-primary', ['--foreground']],
          ['--color-text-secondary', ['--muted-foreground']],
          ['--color-border-primary', ['--border']],
          ['--color-ring-primary', ['--primary']]
        ];
        for (const [targetKey, sourceKeys] of mappings) {
          const val = readVar(...sourceKeys);
          if (val) variables[targetKey] = val;
        }
      }

      return { theme: theme || undefined, variables };
    }

    function syncHostTheme() {
      if (disposed) return;
      const snapshot = collectHostTheme();
      const sig = JSON.stringify(snapshot);
      if (sig === lastThemeSig) return;
      lastThemeSig = sig;
      void request('theme.sync', snapshot).catch(() => {});
    }

    function scheduleThemeSync() {
      if (disposed) return;
      if (themeSyncTimer) clearTimeout(themeSyncTimer);
      themeSyncTimer = setTimeout(() => {
        themeSyncTimer = null;
        syncHostTheme();
      }, 250);
    }

    function isBlankIframe(el) {
      const src = String(el?.getAttribute?.('src') || '').trim();
      const srcdoc = String(el?.getAttribute?.('srcdoc') || '').trim();
      return !srcdoc && (!src || src === 'about:blank');
    }

    function isMcpAppIframe(el) {
      const src = String(el?.getAttribute?.('src') || '').trim();
      return src.includes('antigravity-mcp-app');
    }

    function watchIframe(iframe) {
      if (!iframe || iframe.dataset?.cpIframeReady === 'true' || trackedIframes.has(iframe)) {
        return;
      }
      let revealed = false;
      let loadCount = 0;
      let raf1 = null;
      let raf2 = null;
      let rafFallback = null;
      let fallbackTimer = null;
      let attrObserver = null;

      const clearRafs = () => {
        if (typeof globalThis.cancelAnimationFrame === 'function') {
          if (raf1 !== null) globalThis.cancelAnimationFrame(raf1);
          if (raf2 !== null) globalThis.cancelAnimationFrame(raf2);
        }
        if (rafFallback !== null) clearTimeout(rafFallback);
        raf1 = null;
        raf2 = null;
        rafFallback = null;
      };

      const cleanup = () => {
        clearRafs();
        if (fallbackTimer !== null) {
          clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
        try {
          iframe.removeEventListener?.('load', onLoad);
        } catch {
          // Ignore removeEventListener failure.
        }
        attrObserver?.disconnect?.();
        attrObserver = null;
        trackedIframes.delete(iframe);
      };

      const reveal = () => {
        if (revealed) return;
        revealed = true;
        if (iframe.dataset) iframe.dataset.cpIframeReady = 'true';
        cleanup();
      };

      const revealAfterPaint = (frames = 2) => {
        if (revealed || disposed) return;
        clearRafs();
        if (typeof globalThis.requestAnimationFrame === 'function') {
          raf1 = globalThis.requestAnimationFrame(() => {
            raf1 = null;
            if (frames > 1) {
              raf2 = globalThis.requestAnimationFrame(() => {
                raf2 = null;
                reveal();
              });
            } else {
              reveal();
            }
          });
        } else {
          rafFallback = setTimeout(reveal, 16 * Math.max(1, frames));
        }
      };

      const onLoad = () => {
        if (isBlankIframe(iframe)) return;
        loadCount += 1;
        // Antigravity MCP Apps load shim.html first (#1) and then load the real app (#2 / postMessage).
        if (isMcpAppIframe(iframe) && loadCount < 2) {
          return;
        }
        revealAfterPaint(2);
      };

      iframe.addEventListener?.('load', onLoad);

      if (isBlankIframe(iframe) && typeof MutationObserver === 'function') {
        attrObserver = new MutationObserver(() => {
          if (!isBlankIframe(iframe)) {
            attrObserver?.disconnect?.();
            attrObserver = null;
          }
        });
        try {
          attrObserver.observe(iframe, { attributes: true, attributeFilter: ['src', 'srcdoc'] });
        } catch {
          attrObserver = null;
        }
      }

      fallbackTimer = setTimeout(reveal, 1500);
      trackedIframes.set(iframe, { iframe, reveal, revealAfterPaint, cleanup });
    }

    onWindowMessage = (event) => {
      if (disposed || event?.data?.type !== 'cp-first-paint-ready') return;
      let matched = null;
      for (const entry of trackedIframes.values()) {
        if (entry.iframe.contentWindow && event.source === entry.iframe.contentWindow) {
          matched = entry;
          break;
        }
      }
      if (!matched) {
        const mcpEntries = [...trackedIframes.values()].filter((e) => isMcpAppIframe(e.iframe));
        if (mcpEntries.length === 1) {
          matched = mcpEntries[0];
        } else if (event.source == null && trackedIframes.size === 1) {
          matched = [...trackedIframes.values()][0];
        }
      }
      if (matched) {
        matched.reveal();
      }
    };
    globalThis.addEventListener?.('message', onWindowMessage);

    if (typeof MutationObserver === 'function' && document.body) {
      iframeObserver = new MutationObserver((records) => {
        if (disposed) return;
        for (const record of records || []) {
          if (record.target?.closest?.('[data-agy-commit-pilot-root],[data-agy-powertools-root]')) {
            continue;
          }
          for (const node of record.addedNodes || []) {
            if (!node) continue;
            if (String(node.tagName || '').toUpperCase() === 'IFRAME') {
              watchIframe(node);
            } else if (typeof node.querySelectorAll === 'function') {
              for (const nested of node.querySelectorAll('iframe')) {
                watchIframe(nested);
              }
            }
          }
        }
      });
      iframeObserver.observe(document.body, { childList: true, subtree: true });
    }

    if (typeof MutationObserver === 'function' && document.body) {
      bodyObserver = new MutationObserver(() => {
        if (!disposed && updateBannerEl?.isConnected) {
          syncBannerPosition();
        }
      });
      bodyObserver.observe(document.body, { childList: true });
    }

    if (typeof MutationObserver === 'function' && document.documentElement) {
      themeObserver = new MutationObserver(() => {
        scheduleThemeSync();
      });
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class', 'style', 'data-theme']
      });
    }

    syncHostTheme();

    startupTimer = setTimeout(() => {
      startupTimer = null;
      if (!disposed) void checkForUpdateNotice({ force: false });
    }, 4500);

    periodicTimer = setInterval(() => {
      if (!disposed) void checkForUpdateNotice({ force: false });
    }, 6 * 3600_000);

    globalThis.__agyCommitPilot = {
      version,
      buildId,
      active: true,
      get updateNotice() {
        return updateNotice;
      },
      checkForUpdate: (opts) => checkForUpdateNotice(opts),
      dispose() {
        disposed = true;
        hideNotesModal();
        hideUpdateBanner();
        stopInstallPoll();
        clearTimeout(startupTimer);
        clearTimeout(themeSyncTimer);
        clearInterval(periodicTimer);
        iframeObserver?.disconnect();
        iframeObserver = null;
        if (onWindowMessage) {
          globalThis.removeEventListener?.('message', onWindowMessage);
          onWindowMessage = null;
        }
        for (const entry of [...trackedIframes.values()]) {
          entry.reveal();
        }
        trackedIframes.clear();
        bodyObserver?.disconnect();
        bodyObserver = null;
        themeObserver?.disconnect();
        themeObserver = null;
        iframeStyleEl?.remove?.();
        iframeStyleEl = null;
        for (const entry of pending.values()) {
          clearTimeout(entry.timer);
          entry.reject(new Error('Commit Pilot notifier disposed'));
        }
        pending.clear();
        delete globalThis.__agyCommitPilot;
        delete globalThis.__agyCommitPilotReceive;
      }
    };
  }
})();
