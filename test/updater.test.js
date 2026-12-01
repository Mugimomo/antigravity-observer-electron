'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const https = require('node:https');
const { Readable } = require('node:stream');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const {
  AppUpdater, DEFAULT_CHECK_INTERVAL_MS, compareSemver, normalizeVersion, extractReleaseNotes, resolveUpdateMode, formatUpdaterError
} = require('../src/main/updater');

const RELEASES = 'https://github.com/Mugimomo/antigravity-observer-electron/releases';
const LATEST = RELEASES + '/latest';

class MockNsisUpdater extends EventEmitter {
  async checkForUpdates() {
    this.emit('checking-for-update');
    this.emit('update-available', { version: '0.3.0', releaseNotes: '<p>新版本</p>' });
  }

  async downloadUpdate() {
    this.emit('download-progress', { percent: 32.5, transferred: 650, total: 2000, bytesPerSecond: 550 });
    this.emit('update-downloaded', { version: '0.3.0' });
  }
}

test('compares stable versions, prefixes, and SemVer prereleases', () => {
  assert.equal(normalizeVersion('  V0.2.0  '), '0.2.0');
  assert.equal(normalizeVersion(null), '');
  assert.equal(compareSemver('v0.2.0', '0.2.0'), 0);
  assert.equal(compareSemver('1.2.0+build.5', '1.2.0+build.9'), 0);
  assert.equal(compareSemver('1.10.0', '1.9.0'), 1);
  assert.equal(compareSemver('2.0.0', '10.0.0'), -1);
  const ordered = ['0.2.0-alpha', '0.2.0-alpha.1', '0.2.0-alpha.beta', '0.2.0-beta.1',
    '0.2.0-beta.2', '0.2.0-beta.11', '0.2.0-rc.1', '0.2.0'];
  for (let i = 1; i < ordered.length; i += 1) {
    assert.equal(compareSemver(ordered[i], ordered[i - 1]), 1);
    assert.equal(compareSemver(ordered[i - 1], ordered[i]), -1);
  }
  assert.equal(compareSemver('0.2.0-1', '0.2.0-alpha'), -1);
  assert.equal(compareSemver('0.2.0-beta.9007199254740993', '0.2.0-beta.9007199254740992'), 1);
  assert.equal(compareSemver('0.2.0-beta.02', '0.2.0'), -1);
});

test('selects development, portable, and installed mode', () => {
  assert.equal(resolveUpdateMode({ isPackaged: false, env: { PORTABLE_EXECUTABLE_FILE: 'app.exe' } }), 'dev');
  assert.equal(resolveUpdateMode({ isPackaged: true, env: { PORTABLE_EXECUTABLE_FILE: 'app.exe' } }), 'portable');
  assert.equal(resolveUpdateMode({ isPackaged: true, env: { PORTABLE_EXECUTABLE_FILE: '' } }), 'nsis');
  assert.equal(resolveUpdateMode({ isPackaged: true }), 'nsis');
});

test('normalizes notes from HTML, plain text, arrays, and objects', () => {
  assert.equal(extractReleaseNotes('<p>A &amp; B<br/>修复</p><!-- ignore --><style>ignore</style><div><a title="a > b">链接</a></div>'), 'A & B\n修复\n链接');
  assert.equal(extractReleaseNotes([{ note: '<li>First</li>' }, 'Second', {}, null, { note: 'Third' }]), 'First\n\nSecond\n\nThird');
  assert.equal(extractReleaseNotes({ note: '  A\r\n\r\n \r\nB&nbsp;&#x21;  ' }), 'A\n\nB !');
  assert.equal(extractReleaseNotes('1 < 2'), '1 < 2');
  assert.equal(extractReleaseNotes(null), '');
  assert.equal(extractReleaseNotes('a'.repeat(1300)), 'a'.repeat(1200));
});

test('portable mode checks GitHub once, stops timers, and opens the release in a browser', async () => {
  const stages = [];
  const opened = [];
  let checked = 0;
  const updater = new AppUpdater({
    app: { isPackaged: true, getVersion: () => 'v0.2.0' },
    env: { PORTABLE_EXECUTABLE_FILE: 'app.exe' },
    httpGetJson: async (url) => {
      checked += 1;
      assert.equal(url, LATEST);
      return { tag_name: 'v0.3.0', body: '<p>更新亮点</p>', html_url: RELEASES + '/tag/v0.3.0' };
    },
    shell: { openExternal: async (url) => opened.push(url) },
    loadElectronUpdater: () => assert.fail('portable should use the GitHub API'),
    onStateChange: (state) => stages.push(state.stage)
  });
  updater.startAutoCheck({ initialDelayMs: 60_000, intervalMs: 60_000 });
  assert.equal(updater.initialTimer.hasRef(), false);
  const first = updater.checkForUpdates();
  assert.equal(updater.checkForUpdates(), first);
  const { ok, state } = await first;
  assert.equal(ok, true);
  assert.equal(checked, 1);
  assert.deepEqual(stages, ['checking', 'available']);
  assert.equal(state.mode, 'portable');
  assert.equal(state.canAutoInstall, false);
  assert.equal(state.currentVersion, '0.2.0');
  assert.equal(state.latestVersion, '0.3.0');
  assert.equal(state.releaseNotes, '更新亮点');
  assert.ok(state.checkedAt > 0);
  assert.equal(updater.initialTimer, null);
  assert.equal(updater.intervalTimer, null);
  assert.deepEqual(await updater.downloadUpdate(), { ok: true, openedBrowser: true, state });
  assert.deepEqual(opened, [RELEASES + '/tag/v0.3.0']);
  assert.equal(updater.installUpdate().ok, false);
});

test('startup checks wait for the initial timer and the repeat timer is unrefed', async () => {
  let checks = 0;
  const updater = new AppUpdater({
    isPackaged: true,
    env: { PORTABLE_EXECUTABLE_FILE: 'app.exe' },
    httpGetJson: async () => {
      checks += 1;
      throw Object.assign(new Error('Not Found'), { statusCode: 404 });
    }
  });
  assert.equal(DEFAULT_CHECK_INTERVAL_MS, 30 * 60 * 1000);
  updater.startAutoCheck({ initialDelayMs: 5, intervalMs: 60_000 });
  try {
    assert.equal(updater.intervalTimer, null);
    assert.equal(checks, 0);
    await delay(30);
    assert.equal(checks, 1);
    assert.equal(updater.getState().stage, 'idle');
    assert.equal(updater.intervalTimer.hasRef(), false);
  } finally {
    updater.stop();
  }
  assert.equal(updater.initialTimer, null);
  assert.equal(updater.intervalTimer, null);
});

test('development mode is manual and constrains external links to the GitHub release', async () => {
  const opened = [];
  const updater = new AppUpdater({
    currentVersion: '0.2.0',
    shell: { openExternal: async (url) => opened.push(url) },
    httpGetJson: async () => ({ tag_name: 'v0.3.0', html_url: 'file:///C:/other.exe' })
  });
  updater.startAutoCheck();
  assert.equal(updater.initialTimer, null);
  assert.equal(updater.intervalTimer, null);
  await updater.openReleasePage();
  await updater.checkForUpdates();
  await updater.openReleasePage();
  assert.deepEqual(opened, [RELEASES, RELEASES + '/tag/v0.3.0']);
});

test('NSIS mode reports progress, preserves active downloads, then prepares the installer restart', async () => {
  const autoUpdater = new MockNsisUpdater();
  const states = [];
  const installCalls = [];
  const updater = new AppUpdater({
    currentVersion: '0.2.0', isPackaged: true, env: {},
    loadElectronUpdater: () => ({ autoUpdater, NsisUpdater: MockNsisUpdater }),
    onStateChange: (state) => states.push(state),
    onBeforeInstallQuit: () => installCalls.push('prepare')
  });
  autoUpdater.quitAndInstall = (...args) => installCalls.push(args);
  updater.init();
  updater.init();
  assert.equal(autoUpdater.listenerCount('update-available'), 1);
  assert.equal(autoUpdater.autoDownload, false);
  assert.equal(autoUpdater.autoInstallOnAppQuit, false);
  assert.equal(autoUpdater.logger, null);
  assert.equal(await autoUpdater.verifyUpdateCodeSignature(), null);
  assert.equal(updater.installUpdate().ok, false);
  const check = await updater.checkForUpdates();
  assert.equal(check.state.stage, 'available');
  assert.equal(check.state.canAutoInstall, true);
  assert.equal(check.state.releaseNotes, '新版本');

  const download = autoUpdater.downloadUpdate.bind(autoUpdater);
  let continueDownload;
  autoUpdater.downloadUpdate = () => new Promise((resolve, reject) => {
    continueDownload = () => download().then(resolve, reject);
  });
  const pending = updater.downloadUpdate();
  assert.equal(updater.getState().stage, 'downloading');
  assert.equal(updater.getState().percent, 0);
  autoUpdater.emit('update-not-available', { version: '0.2.0' });
  assert.equal((await updater.checkForUpdates()).state.stage, 'downloading');
  continueDownload();
  const { state } = await pending;
  assert.equal(state.stage, 'downloaded');
  assert.equal(state.percent, 100);
  assert.equal(state.bytesPerSecond, 0);
  const progress = states.find((entry) => entry.percent === 32.5);
  assert.deepEqual([progress.transferred, progress.total, progress.bytesPerSecond], [650, 2000, 550]);
  assert.equal((await updater.checkForUpdates()).state.stage, 'downloaded');
  assert.equal(updater.installUpdate().ok, true);
  assert.equal(updater.installUpdate().ok, false);
  assert.deepEqual(installCalls, ['prepare', [true, true]]);
});

test('NSIS rejects equal and older offers and reports no available update', async () => {
  const autoUpdater = new MockNsisUpdater();
  const updater = new AppUpdater({
    currentVersion: '0.2.0', isPackaged: true, env: {},
    loadElectronUpdater: () => ({ autoUpdater, NsisUpdater: MockNsisUpdater })
  });
  for (const [event, version] of [
    ['update-available', 'v0.2.0'],
    ['update-available', '0.2.0-beta.1'],
    ['update-not-available', '0.2.0']
  ]) {
    autoUpdater.checkForUpdates = async () => autoUpdater.emit(event, { version });
    const result = await updater.checkForUpdates();
    assert.equal(result.state.stage, 'not-available');
    assert.equal(result.state.latestVersion, normalizeVersion(version));
    assert.equal((await updater.downloadUpdate()).ok, false);
  }
});

test('uses the portable API when electron-updater cannot load', async () => {
  const updater = new AppUpdater({
    currentVersion: '0.2.0', isPackaged: true, env: {},
    loadElectronUpdater: () => { throw new Error('Cannot load electron-updater'); },
    httpGetJson: async () => ({ tag_name: 'v0.3.0' })
  });
  const { state } = await updater.checkForUpdates();
  assert.equal(state.mode, 'portable');
  assert.equal(state.canAutoInstall, false);
  assert.equal(state.stage, 'available');
});

test('maps missing GitHub releases and transient errors differently on manual and silent checks', async () => {
  let failure = Object.assign(new Error('Not Found'), { statusCode: 404 });
  const updater = new AppUpdater({ httpGetJson: async () => { throw failure; } });
  const manual404 = await updater.checkForUpdates();
  assert.equal(manual404.state.stage, 'not-available');
  assert.equal(manual404.state.message, 'GitHub 暂未发布正式 Release');
  const silent404 = await updater.checkForUpdates({ silent: true });
  assert.equal(silent404.state.stage, 'idle');
  assert.equal(silent404.state.message, '');

  failure = Object.assign(new Error('getaddrinfo api.github.com'), { code: 'ENOTFOUND' });
  const silentNetwork = await updater.checkForUpdates({ silent: true });
  assert.equal(silentNetwork.state.stage, 'idle');
  assert.equal(silentNetwork.state.message, '');

  const pending = updater.checkForUpdates({ silent: true });
  assert.equal(updater.checkForUpdates(), pending);
  const manualNetwork = await pending;
  assert.equal(manualNetwork.ok, false);
  assert.equal(manualNetwork.state.stage, 'error');
  assert.equal(manualNetwork.state.message, '无法连接 GitHub，请检查网络或代理');
});

test('NSIS suppresses startup network noise and reports download and installer errors', async () => {
  const autoUpdater = new MockNsisUpdater();
  const check = autoUpdater.checkForUpdates.bind(autoUpdater);
  const download = autoUpdater.downloadUpdate.bind(autoUpdater);
  const stages = [];
  const updater = new AppUpdater({
    currentVersion: '0.2.0', isPackaged: true, env: {},
    loadElectronUpdater: () => ({ autoUpdater, NsisUpdater: MockNsisUpdater }),
    onStateChange: (state) => stages.push(state.stage)
  });
  autoUpdater.checkForUpdates = async () => {
    const err = new Error('ERR_CONNECTION_TIMED_OUT while fetching latest.yml');
    autoUpdater.emit('error', err);
    throw err;
  };
  assert.equal((await updater.checkForUpdates({ silent: true })).state.stage, 'idle');
  assert.deepEqual(stages, ['checking', 'idle']);
  assert.equal((await updater.checkForUpdates()).state.message, '无法连接 GitHub，请检查网络或代理');

  autoUpdater.checkForUpdates = async () => {
    throw Object.assign(new Error('403 Forbidden'), { code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND' });
  };
  const limited = await updater.checkForUpdates({ silent: true });
  assert.equal(limited.state.stage, 'error');
  assert.equal(limited.state.message, 'GitHub 请求受限，请稍后再试');

  autoUpdater.checkForUpdates = check;
  await updater.checkForUpdates();
  autoUpdater.downloadUpdate = async () => { throw new Error('sha512 checksum mismatch'); };
  assert.equal((await updater.downloadUpdate()).state.message, '安装包校验失败，请重试下载');

  await updater.checkForUpdates();
  autoUpdater.downloadUpdate = download;
  await updater.downloadUpdate();
  autoUpdater.quitAndInstall = () => autoUpdater.emit('error', new Error('安装程序启动失败'));
  assert.equal(updater.installUpdate().ok, false);
  assert.equal(updater.getState().message, '安装程序启动失败');
});

test('formats concise Chinese error messages', () => {
  for (const err of [new Error('HTTP 404'), new Error('No published versions on GitHub'), new Error('Cannot find latest.yml')]) {
    assert.equal(formatUpdaterError(err), 'GitHub 暂未发布可用的更新包');
  }
  for (const word of ['ENOTFOUND', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'ERR_CONNECTION', 'ERR_INTERNET', 'network', 'timeout']) {
    assert.equal(formatUpdaterError({ code: word }), '无法连接 GitHub，请检查网络或代理');
  }
  for (const err of ['403 forbidden', 'API rate limit exceeded']) {
    assert.equal(formatUpdaterError(err), 'GitHub 请求受限，请稍后再试');
  }
  assert.equal(formatUpdaterError('bad checksum'), '安装包校验失败，请重试下载');
  assert.equal(formatUpdaterError('  ' + 'a'.repeat(100)), 'a'.repeat(96));
  assert.equal(formatUpdaterError(), '检查更新失败，请稍后重试');
});

test('default HTTPS client follows four redirects, reuses the deadline, and rejects a fifth redirect', async (t) => {
  let hops = 0;
  let deadline;
  let redirectLoop = false;
  t.mock.method(https, 'get', (url, options, listener) => {
    const req = new EventEmitter();
    assert.equal(String(url), hops === 0 ? LATEST : 'https://github.com/redirect/' + hops);
    assert.equal(options.headers.Accept, 'application/json');
    assert.ok(options.headers['User-Agent']);
    if (hops === 0) deadline = options.signal;
    assert.equal(options.signal, deadline);
    hops += 1;
    const redirect = redirectLoop || hops <= 4;
    const res = Readable.from(redirect ? [] : ['{"tag_name":"v0.3.0"}']);
    res.statusCode = redirect ? 302 : 200;
    res.headers = redirect ? { location: '/redirect/' + hops } : {};
    queueMicrotask(() => listener(res));
    return req;
  });
  const updater = new AppUpdater({ currentVersion: '0.2.0' });
  assert.equal((await updater.checkForUpdates()).state.stage, 'available');
  assert.equal(hops, 5);
  hops = 0;
  redirectLoop = true;
  assert.equal((await updater.checkForUpdates()).state.stage, 'error');
  assert.equal(hops, 5);
});

test('fetchImpl (Electron net.fetch path) reads github.com web JSON or redirect tag without api.github.com', async () => {
  const seenUrls = [];
  const updater = new AppUpdater({
    isPackaged: true,
    currentVersion: '0.2.0',
    env: { PORTABLE_EXECUTABLE_FILE: 'C:\\Antigravity-Neko-portable.exe' },
    fetchImpl: async (url, opts) => {
      seenUrls.push(String(url));
      assert.equal(opts.headers.Accept, 'application/json');
      return {
        status: 200,
        url: RELEASES + '/tag/v0.3.0',
        text: async () => JSON.stringify({ id: 123, tag_name: 'v0.3.0', update_url: '/Mugimomo/antigravity-observer-electron/releases/tag/v0.3.0' })
      };
    }
  });
  const res = await updater.checkForUpdates();
  assert.deepEqual(seenUrls, [LATEST]);
  assert.equal(res.ok, true);
  assert.equal(res.state.stage, 'available');
  assert.equal(res.state.latestVersion, '0.3.0');
  assert.equal(res.state.releaseUrl, RELEASES + '/tag/v0.3.0');

  // Repo with no published releases redirects /releases/latest -> /releases (HTML, no tag)
  const emptyUpdater = new AppUpdater({
    isPackaged: true,
    currentVersion: '0.2.0',
    env: { PORTABLE_EXECUTABLE_FILE: 'C:\\Antigravity-Neko-portable.exe' },
    fetchImpl: async () => ({
      status: 200,
      url: RELEASES,
      text: async () => '<html><body>No releases</body></html>'
    })
  });
  const emptyRes = await emptyUpdater.checkForUpdates();
  assert.equal(emptyRes.state.stage, 'not-available');
  assert.equal(emptyRes.state.message, 'GitHub 暂未发布正式 Release');
});
