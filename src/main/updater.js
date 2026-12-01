'use strict';

const https = require('node:https');

const DEFAULT_INITIAL_CHECK_DELAY_MS = 5000;
const DEFAULT_CHECK_INTERVAL_MS = 30 * 60 * 1000;

function normalizeVersion(raw) {
  return String(raw ?? '').trim().replace(/^v/i, '').trim();
}

function parseVersion(raw) {
  const match = /^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))(?:-([\da-z-]+(?:\.[\da-z-]+)*))?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i.exec(normalizeVersion(raw));
  if (!match) return null;
  const prerelease = match[2] ? match[2].split('.') : [];
  if (prerelease.some((part) => /^0\d+$/.test(part))) return null;
  return { core: match[1].split('.').map(BigInt), prerelease };
}

function compareSemver(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return Number(Boolean(left)) - Number(Boolean(right));
  const compare = (x, y) => x === y ? 0 : x > y ? 1 : -1;
  for (let i = 0; i < 3; i += 1) {
    const order = compare(left.core[i], right.core[i]);
    if (order) return order;
  }
  const x = left.prerelease;
  const y = right.prerelease;
  if (!x.length || !y.length) return compare(y.length > 0, x.length > 0);
  for (let i = 0; i < Math.min(x.length, y.length); i += 1) {
    const xNumeric = /^\d+$/.test(x[i]);
    const yNumeric = /^\d+$/.test(y[i]);
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
    const order = xNumeric ? compare(BigInt(x[i]), BigInt(y[i])) : compare(x[i], y[i]);
    if (order) return order;
  }
  return compare(x.length, y.length);
}

function extractReleaseNotes(raw) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return (Array.isArray(raw) ? raw : [raw])
    .map((item) => typeof item === 'string' ? item : item?.note)
    .filter((note) => typeof note === 'string')
    .join('\n\n')
    .replace(/\r\n?/g, '\n')
    .replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\b[^>]*>|<\/(?:p|div|li|h[1-6]|tr|blockquote)\s*>/gi, '\n')
    .replace(/<\/?[a-z][a-z\d:-]*(?:\s+(?:"[^"]*"|'[^']*'|[^'">])*)?\s*\/?>/gi, '')
    .replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, key) => {
      key = key.toLowerCase();
      if (key[0] !== '#') return entities[key];
      const point = key[1] === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
    })
    .replace(/^[ \t]+$|[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 1200)
    .trimEnd();
}

function resolveUpdateMode({ isPackaged, env }) {
  if (!isPackaged) return 'dev';
  return env && env.PORTABLE_EXECUTABLE_FILE ? 'portable' : 'nsis';
}

function errorDetails(err) {
  return [err?.statusCode ?? err?.status, err?.code, err?.message ?? err].join(' ');
}

const NETWORK_ERROR = /ENOTFOUND|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENETUNREACH|EAI_AGAIN|ERR_CONNECTION|ERR_INTERNET|network|timeout/i;
const NO_RELEASE = /\b404\b|no published versions|cannot find latest\.yml|ERR_UPDATER_(?:CHANNEL_FILE_NOT_FOUND|NO_PUBLISHED_VERSIONS)/i;

function formatUpdaterError(err) {
  const details = errorDetails(err);
  if (NO_RELEASE.test(details)) return 'GitHub 暂未发布可用的更新包';
  if (/\b403\b|\brate limit/i.test(details)) return 'GitHub 请求受限，请稍后再试';
  if (/sha512|checksum/i.test(details)) return '安装包校验失败，请重试下载';
  if (NETWORK_ERROR.test(details)) return '无法连接 GitHub，请检查网络或代理';
  if (/latest\.yml/i.test(details)) return 'GitHub 暂未发布可用的更新包';
  return String(err?.message ?? err ?? '').trim().slice(0, 96).trimEnd() || '检查更新失败，请稍后重试';
}

function parseUrl(url, base) {
  try {
    return new URL(url, base);
  } catch {
    return null;
  }
}

function parseTagFromReleaseUrl(rawUrl) {
  const parsed = parseUrl(rawUrl);
  if (!parsed || parsed.protocol !== 'https:') return '';
  const match = /\/releases\/tag\/([^/?#]+)/i.exec(parsed.pathname);
  if (!match) return '';
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function parseGitHubWebReleasePayload(body, finalUrl) {
  let json = null;
  try {
    json = body ? JSON.parse(body) : null;
  } catch {
    json = null;
  }
  const tagFromUrl = parseTagFromReleaseUrl(finalUrl);
  const tagName = (json && typeof json.tag_name === 'string' && json.tag_name.trim())
    ? json.tag_name.trim()
    : tagFromUrl;
  if (!tagName) {
    throw Object.assign(new Error('GitHub HTTP 404'), { statusCode: 404 });
  }
  return {
    tag_name: tagName,
    body: json && typeof json.body === 'string' ? json.body : '',
    html_url: (json && typeof json.html_url === 'string' && json.html_url.trim())
      ? json.html_url.trim()
      : (tagFromUrl ? String(finalUrl) : '')
  };
}

function getGitHubJson(url, redirects = 4, signal = AbortSignal.timeout(8000)) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      signal,
      headers: { Accept: 'application/json', 'User-Agent': 'Antigravity-Neko' }
    }, (res) => {
      res.on('error', reject);
      const status = res.statusCode;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        const next = parseUrl(res.headers.location, url);
        if (!redirects || next?.protocol !== 'https:') {
          reject(new Error('GitHub 返回了无效的重定向'));
          return;
        }
        resolve(getGitHubJson(next, redirects - 1, signal));
        return;
      }
      if (status !== 200) {
        res.resume();
        reject(Object.assign(new Error('GitHub HTTP ' + status), { statusCode: status }));
        return;
      }
      res.setEncoding('utf8');
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
        if (body.length > 1024 * 1024) req.destroy(new Error('GitHub Release 响应过大'));
      });
      res.on('end', () => {
        try {
          resolve(parseGitHubWebReleasePayload(body, String(url)));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
  }).catch((err) => {
    if (signal.aborted) throw new Error('GitHub request timeout', { cause: err });
    throw err;
  });
}

async function fetchGitHubWebRelease(url, fetchImpl) {
  const signal = AbortSignal.timeout(8000);
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      redirect: 'follow',
      signal,
      headers: { Accept: 'application/json', 'User-Agent': 'Antigravity-Neko' }
    });
    const status = Number(res && res.status) || 0;
    if (status !== 200) {
      throw Object.assign(new Error('GitHub HTTP ' + status), { statusCode: status });
    }
    const finalUrl = (res && res.url) ? String(res.url) : String(url);
    const body = typeof res.text === 'function' ? await res.text() : '';
    if (body.length > 1024 * 1024) {
      throw new Error('GitHub Release 响应过大');
    }
    return parseGitHubWebReleasePayload(body, finalUrl);
  } catch (err) {
    if (signal.aborted) throw new Error('GitHub request timeout', { cause: err });
    throw err;
  }
}

class AppUpdater {
  constructor({
    repoOwner = 'Mugimomo',
    repoName = 'antigravity-observer-electron',
    app,
    shell,
    currentVersion = app?.getVersion(),
    isPackaged = app?.isPackaged,
    env = process.env,
    fetchImpl = null,
    httpGetJson = null,
    loadElectronUpdater = () => require('electron-updater'),
    onStateChange = () => {},
    onBeforeInstallQuit = () => {}
  } = {}) {
    this.isPackaged = isPackaged === true;
    this.shell = shell;
    this.httpGetJson = httpGetJson
      || (typeof fetchImpl === 'function'
        ? (url) => fetchGitHubWebRelease(url, fetchImpl)
        : getGitHubJson);
    this.loadElectronUpdater = loadElectronUpdater;
    this.onStateChange = onStateChange;
    this.onBeforeInstallQuit = onBeforeInstallQuit;
    const repoPath = [repoOwner, repoName].map(encodeURIComponent).join('/');
    this.releasesHomeUrl = 'https://github.com/' + repoPath + '/releases';
    this.latestReleaseUrl = this.releasesHomeUrl + '/latest';
    const mode = resolveUpdateMode({ isPackaged, env });
    this.state = {
      stage: 'idle',
      mode,
      canAutoInstall: mode === 'nsis',
      currentVersion: normalizeVersion(currentVersion),
      latestVersion: '',
      percent: 0,
      transferred: 0,
      total: 0,
      bytesPerSecond: 0,
      releaseNotes: '',
      releaseUrl: '',
      message: '',
      checkedAt: null
    };
    this.autoUpdater = null;
    this.checkPromise = null;
    this.silentCheck = false;
    this.initialTimer = null;
    this.intervalTimer = null;
    this.installing = false;
  }

  getState() {
    return { ...this.state };
  }

  setState(patch) {
    this.state = { ...this.state, ...patch };
    if (this.state.stage === 'available' || this.state.stage === 'downloaded') this.stop();
    this.onStateChange(this.getState());
  }

  init() {
    if (this.state.mode !== 'nsis' || this.autoUpdater) return;
    let autoUpdater;
    let NsisUpdater;
    try {
      ({ autoUpdater, NsisUpdater } = this.loadElectronUpdater());
    } catch {
      this.setState({ mode: 'portable', canAutoInstall: false });
      return;
    }
    this.autoUpdater = autoUpdater;
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.logger = null;
    if (NsisUpdater && autoUpdater instanceof NsisUpdater) {
      // Personal Windows releases are unsigned. The updater still verifies the download hash.
      autoUpdater.verifyUpdateCodeSignature = async () => null;
    }
    autoUpdater.on('checking-for-update', () => this.beginCheck());
    autoUpdater.on('update-available', (info) => this.finishCheck(info, true));
    autoUpdater.on('update-not-available', (info) => this.finishCheck(info, false));
    autoUpdater.on('download-progress', ({ percent, transferred, total, bytesPerSecond }) => {
      if (this.state.stage !== 'downloading') return;
      this.setState({ percent: Math.min(100, Math.max(0, Number(percent) || 0)), transferred, total, bytesPerSecond });
    });
    autoUpdater.on('update-downloaded', () => {
      if (this.state.stage !== 'downloading') return;
      this.setState({ stage: 'downloaded', percent: 100, bytesPerSecond: 0, message: '安装包已下载，可以安装并重启' });
    });
    autoUpdater.on('error', (err) => this.handleError(err));
  }

  hasActiveDownload() {
    return this.state.stage === 'downloading' || this.state.stage === 'downloaded';
  }

  beginCheck() {
    if (this.hasActiveDownload() || this.state.stage === 'checking') return;
    this.setState({
      stage: 'checking', latestVersion: '', releaseNotes: '', releaseUrl: '', percent: 0,
      transferred: 0, total: 0, bytesPerSecond: 0, message: '正在检查更新…'
    });
  }

  finishCheck(info, offered) {
    if (this.hasActiveDownload()) return;
    const latestVersion = normalizeVersion(info?.version);
    const available = offered && compareSemver(latestVersion, this.state.currentVersion) > 0;
    const tag = info?.tag || (latestVersion ? 'v' + latestVersion : '');
    const releaseUrl = parseUrl(info?.html_url);
    const releasePrefix = (this.releasesHomeUrl + '/tag/').toLowerCase();
    const trustedUrl = releaseUrl?.href.toLowerCase().startsWith(releasePrefix);
    this.setState({
      stage: available ? 'available' : 'not-available',
      latestVersion,
      releaseNotes: extractReleaseNotes(info?.releaseNotes),
      releaseUrl: trustedUrl ? releaseUrl.href : tag ? this.releasesHomeUrl + '/tag/' + encodeURIComponent(tag) : '',
      message: available ? '发现新版本 v' + latestVersion : '当前已是最新版本',
      checkedAt: Date.now()
    });
  }

  handleError(err) {
    this.installing = false;
    const details = errorDetails(err);
    const silent = this.checkPromise && this.silentCheck &&
      (NETWORK_ERROR.test(details) || NO_RELEASE.test(details));
    this.setState({ stage: silent ? 'idle' : 'error', message: silent ? '' : formatUpdaterError(err), checkedAt: Date.now() });
  }

  checkForUpdates({ silent = false } = {}) {
    if (this.checkPromise) {
      if (!silent) this.silentCheck = false;
      return this.checkPromise;
    }
    if (this.hasActiveDownload()) return Promise.resolve({ ok: true, state: this.getState() });
    this.silentCheck = silent;
    this.checkPromise = Promise.resolve().then(async () => {
      this.init();
      this.beginCheck();
      try {
        if (this.autoUpdater) {
          const result = await this.autoUpdater.checkForUpdates();
          if (this.state.stage === 'checking') this.finishCheck(result?.updateInfo, result?.isUpdateAvailable !== false);
        } else {
          const release = await this.httpGetJson(this.latestReleaseUrl);
          if (!parseVersion(release?.tag_name)) throw new Error('GitHub Release 的版本号无效');
          this.finishCheck({
            version: release.tag_name, tag: release.tag_name,
            releaseNotes: release.body, html_url: release.html_url
          }, true);
        }
      } catch (err) {
        if (!this.autoUpdater && /\b404\b/.test(errorDetails(err))) {
          this.setState({
            stage: this.silentCheck ? 'idle' : 'not-available',
            message: this.silentCheck ? '' : 'GitHub 暂未发布正式 Release',
            checkedAt: Date.now()
          });
        } else if (this.state.stage === 'checking') {
          this.handleError(err);
        }
      }
      return { ok: this.state.stage !== 'error', state: this.getState() };
    }).finally(() => {
      this.checkPromise = null;
    });
    return this.checkPromise;
  }

  async downloadUpdate() {
    if (this.state.stage !== 'available') return { ok: false, state: this.getState() };
    if (!this.autoUpdater) return this.openReleasePage();
    this.setState({ stage: 'downloading', percent: 0, transferred: 0, total: 0, bytesPerSecond: 0, message: '正在下载安装包…' });
    try {
      await this.autoUpdater.downloadUpdate();
    } catch (err) {
      if (this.state.stage === 'downloading') this.handleError(err);
    }
    return { ok: this.state.stage !== 'error', state: this.getState() };
  }

  installUpdate() {
    if (this.state.mode !== 'nsis' || this.state.stage !== 'downloaded' || this.installing) {
      return { ok: false, state: this.getState() };
    }
    this.installing = true;
    try {
      this.onBeforeInstallQuit();
      this.autoUpdater.quitAndInstall(true, true);
    } catch (err) {
      this.handleError(err);
    }
    return { ok: this.installing, state: this.getState() };
  }

  async openReleasePage() {
    try {
      await this.shell.openExternal(this.state.releaseUrl || this.releasesHomeUrl);
      return { ok: true, openedBrowser: true, state: this.getState() };
    } catch (err) {
      return { ok: false, message: formatUpdaterError(err), state: this.getState() };
    }
  }

  startAutoCheck({
    initialDelayMs = DEFAULT_INITIAL_CHECK_DELAY_MS,
    intervalMs = DEFAULT_CHECK_INTERVAL_MS
  } = {}) {
    if (!this.isPackaged || this.hasActiveDownload() || this.state.stage === 'available') return;
    this.stop();
    const check = () => { void this.checkForUpdates({ silent: true }); };
    this.initialTimer = setTimeout(() => {
      this.initialTimer = null;
      this.intervalTimer = setInterval(check, intervalMs);
      this.intervalTimer.unref();
      check();
    }, initialDelayMs);
    this.initialTimer.unref();
  }

  stop() {
    clearTimeout(this.initialTimer);
    clearInterval(this.intervalTimer);
    this.initialTimer = null;
    this.intervalTimer = null;
  }
}

module.exports = {
  AppUpdater,
  DEFAULT_INITIAL_CHECK_DELAY_MS,
  DEFAULT_CHECK_INTERVAL_MS,
  compareSemver,
  normalizeVersion,
  extractReleaseNotes,
  resolveUpdateMode,
  formatUpdaterError
};
