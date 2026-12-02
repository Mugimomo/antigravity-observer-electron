'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FRAME_KEYS = ['idle', 'eat', 'grin', 'xd', 'wait'];
const BUILTIN_SKINS = ['purple', 'heterochromia', 'sleepwear', 'maid', 'swimsuit', 'rainbow', 'winter'];
const BUBBLE_STYLES = ['bars', 'text'];
const SOUND_SETS = ['boing', 'nya', 'duck', 'custom'];

const DEFAULT_ANCHOR = {
  v: 2,
  displayId: null,
  hAnchor: 'right',
  hDist: 0,
  vAnchor: 'bottom',
  vDist: 0
};

const DEFAULT_PREFS = {
  prefsVersion: 3,
  migratedFromPlugin: false,
  enabled: true,
  size: 112,
  bubbleScale: 1,
  bubbleStyle: 'bars',
  bubbleAutoHideSec: 8,
  opacity: 1,
  soundEnabled: true,
  soundSet: 'boing',
  volume: 0.78,
  customAudioPath: '',
  completionEasterEgg: true,
  completionSound: false,
  turnCostBubble: true,
  reviewAlertEnabled: true,
  reviewAlertSound: true,
  updateCueSound: true,
  dismissedUpdateVersion: '',
  globalResetMonitorEnabled: true,
  globalResetSound: true,
  globalResetBaselineInit: false,
  lastSeenGlobalResetId: '',
  lastSeenScheduledResetId: '',
  lastSeenBankedResetId: '',
  focusAntigravityOnReviewClick: true,
  fullscreenHide: true,
  allowReviewInFullscreen: true,
  autoLaunch: false,
  skin: 'purple',
  anchor: { ...DEFAULT_ANCHOR },
  patCount: 0,
  customDialogues: [],
  customFrames: {
    idle: '',
    eat: '',
    grin: '',
    xd: '',
    wait: ''
  }
};

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`;
  const body = JSON.stringify(data, null, 2) + '\n';
  try {
    fs.writeFileSync(tmp, body, 'utf8');
    try {
      fs.renameSync(tmp, filePath);
    } catch {
      fs.copyFileSync(tmp, filePath);
      fs.rmSync(tmp, { force: true });
    }
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw err;
  }
}

function normalizeAnchor(raw) {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_ANCHOR };
  const hAnchor = raw.hAnchor === 'left' ? 'left' : 'right';
  const vAnchor = raw.vAnchor === 'top' ? 'top' : 'bottom';
  const hDist = Number.isFinite(Number(raw.hDist))
    ? Math.max(0, Math.min(4000, Math.round(Number(raw.hDist))))
    : DEFAULT_ANCHOR.hDist;
  const vDist = Number.isFinite(Number(raw.vDist))
    ? Math.max(0, Math.min(4000, Math.round(Number(raw.vDist))))
    : DEFAULT_ANCHOR.vDist;
  const displayId = (raw.displayId !== null && raw.displayId !== undefined && Number.isFinite(Number(raw.displayId)))
    ? Number(raw.displayId)
    : null;
  return { v: 2, displayId, hAnchor, hDist, vAnchor, vDist };
}

function normalizeCustomDialogues(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const txt = String(item ?? '').trim().slice(0, 120);
    if (!txt || seen.has(txt)) continue;
    seen.add(txt);
    out.push(txt);
    if (out.length >= 60) break;
  }
  return out;
}

function normalizeCustomFrames(raw) {
  const out = { idle: '', eat: '', grin: '', xd: '', wait: '' };
  if (!raw || typeof raw !== 'object') return out;
  for (const k of FRAME_KEYS) {
    out[k] = typeof raw[k] === 'string' ? raw[k].trim() : '';
  }
  return out;
}

function normalizePrefs(raw) {
  const merged = { ...DEFAULT_PREFS, ...(raw && typeof raw === 'object' ? raw : {}) };
  merged.prefsVersion = 3;
  merged.migratedFromPlugin = Boolean(merged.migratedFromPlugin);
  merged.enabled = merged.enabled !== false;
  const sz = Number(merged.size);
  merged.size = Number.isFinite(sz) ? Math.max(64, Math.min(200, Math.round(sz))) : DEFAULT_PREFS.size;
  const bs = Number(merged.bubbleScale);
  merged.bubbleScale = Number.isFinite(bs) ? Math.max(0.65, Math.min(1.6, Math.round(bs * 100) / 100)) : 1;
  merged.bubbleStyle = BUBBLE_STYLES.includes(merged.bubbleStyle) ? merged.bubbleStyle : DEFAULT_PREFS.bubbleStyle;
  const bAuto = Number(merged.bubbleAutoHideSec);
  merged.bubbleAutoHideSec = Number.isFinite(bAuto)
    ? (bAuto <= 0 ? 0 : Math.max(3, Math.min(60, Math.round(bAuto))))
    : DEFAULT_PREFS.bubbleAutoHideSec;
  const op = Number(merged.opacity);
  merged.opacity = Number.isFinite(op) ? Math.max(0.35, Math.min(1, Math.round(op * 100) / 100)) : 1;
  merged.soundEnabled = merged.soundEnabled !== false;
  merged.soundSet = SOUND_SETS.includes(merged.soundSet) ? merged.soundSet : 'boing';
  const vol = Number(merged.volume);
  merged.volume = Number.isFinite(vol) ? Math.max(0, Math.min(1, Math.round(vol * 100) / 100)) : DEFAULT_PREFS.volume;
  merged.customAudioPath = typeof merged.customAudioPath === 'string' ? merged.customAudioPath.trim() : '';
  merged.completionEasterEgg = merged.completionEasterEgg !== false;
  merged.completionSound = Boolean(merged.completionSound);
  merged.turnCostBubble = merged.turnCostBubble !== false;
  merged.reviewAlertEnabled = merged.reviewAlertEnabled !== false;
  merged.reviewAlertSound = merged.reviewAlertSound !== false;
  merged.updateCueSound = merged.updateCueSound !== false;
  merged.dismissedUpdateVersion = typeof merged.dismissedUpdateVersion === 'string'
    ? merged.dismissedUpdateVersion.trim().replace(/^v/i, '').trim().slice(0, 48)
    : '';
  merged.globalResetMonitorEnabled = merged.globalResetMonitorEnabled !== false;
  merged.globalResetSound = merged.globalResetSound !== false;
  merged.globalResetBaselineInit = Boolean(merged.globalResetBaselineInit);
  merged.lastSeenGlobalResetId = typeof merged.lastSeenGlobalResetId === 'string'
    ? merged.lastSeenGlobalResetId.trim().slice(0, 128)
    : '';
  merged.lastSeenScheduledResetId = typeof merged.lastSeenScheduledResetId === 'string'
    ? merged.lastSeenScheduledResetId.trim().slice(0, 128)
    : '';
  merged.lastSeenBankedResetId = typeof merged.lastSeenBankedResetId === 'string'
    ? merged.lastSeenBankedResetId.trim().slice(0, 128)
    : '';
  merged.focusAntigravityOnReviewClick = merged.focusAntigravityOnReviewClick !== false;
  merged.fullscreenHide = merged.fullscreenHide !== false;
  merged.allowReviewInFullscreen = merged.allowReviewInFullscreen !== false;
  merged.autoLaunch = Boolean(merged.autoLaunch);
  merged.skin = BUILTIN_SKINS.includes(merged.skin) ? merged.skin : 'purple';
  merged.anchor = normalizeAnchor(merged.anchor);
  const pats = Number(merged.patCount);
  merged.patCount = Number.isFinite(pats) && pats >= 0 ? Math.floor(pats) : 0;
  merged.customDialogues = normalizeCustomDialogues(merged.customDialogues);
  merged.customFrames = normalizeCustomFrames(merged.customFrames);
  return merged;
}

class PrefsStore {
  constructor(options = {}) {
    const home = options.homeDir || os.homedir();
    const defaultConfigDir = process.platform === 'win32'
      ? path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'antigravity-neko-desktop')
      : path.join(home, '.config', 'antigravity-neko-desktop');
    this.configDir = options.configDir || defaultConfigDir;
    this.prefsPath = path.join(this.configDir, 'prefs.json');
    this.customAssetsDir = path.join(this.configDir, 'custom_assets');
    this.quotaCachePath = path.join(this.configDir, 'quota_cache.json');
    // Read-only reference to existing Antigravity observer plugin (NEVER written by this app!)
    this.pluginDir = options.pluginDir || path.join(home, '.gemini', 'config', 'plugins', 'gemini-neko-cockpit');
    this.pluginPrefsPath = path.join(this.pluginDir, 'hud_prefs.json');
    this._prefs = null;
  }

  /**
   * Loads standalone desktop preferences. On first launch (when prefs.json does not exist),
   * performs a one-time READ-ONLY import of cosmetic/audio preferences from the installed
   * gemini-neko-cockpit plugin if present. Never writes to pluginPrefsPath.
   */
  load() {
    if (this._prefs) return this._prefs;
    const saved = readJsonSafe(this.prefsPath);
    if (saved) {
      this._prefs = normalizePrefs(saved);
      return this._prefs;
    }

    const pluginSaved = readJsonSafe(this.pluginPrefsPath);
    let initialRaw = { ...DEFAULT_PREFS };
    if (pluginSaved && typeof pluginSaved === 'object') {
      initialRaw = {
        ...DEFAULT_PREFS,
        size: pluginSaved.size,
        bubbleScale: pluginSaved.bubbleScale,
        bubbleStyle: pluginSaved.bubbleStyle,
        bubbleAutoHideSec: pluginSaved.bubbleAutoHideSec,
        opacity: pluginSaved.opacity,
        soundEnabled: pluginSaved.soundEnabled,
        soundSet: pluginSaved.soundSet,
        volume: pluginSaved.volume,
        customAudioPath: pluginSaved.customAudioPath,
        completionEasterEgg: pluginSaved.completionEasterEgg,
        completionSound: pluginSaved.completionSound,
        turnCostBubble: pluginSaved.turnCostBubble,
        reviewAlertEnabled: pluginSaved.reviewAlertEnabled,
        reviewAlertSound: pluginSaved.reviewAlertSound,
        skin: pluginSaved.skin,
        anchor: pluginSaved.anchor,
        patCount: pluginSaved.patCount,
        customDialogues: pluginSaved.customDialogues,
        customFrames: pluginSaved.customFrames,
        migratedFromPlugin: true
      };
    }

    this._prefs = normalizePrefs(initialRaw);
    try {
      writeJsonAtomic(this.prefsPath, this._prefs);
    } catch {}
    return this._prefs;
  }

  save(patch) {
    const current = this.load();
    const nextRaw = {
      ...current,
      ...(patch && typeof patch === 'object' ? patch : {}),
      prefsVersion: 3
    };
    if (patch && patch.anchor && typeof patch.anchor === 'object') {
      nextRaw.anchor = { ...current.anchor, ...patch.anchor };
    }
    if (patch && patch.customFrames && typeof patch.customFrames === 'object') {
      nextRaw.customFrames = { ...current.customFrames, ...patch.customFrames };
    }
    const next = normalizePrefs(nextRaw);
    this._prefs = next;
    try {
      writeJsonAtomic(this.prefsPath, next);
    } catch {}
    return next;
  }

  loadQuotaCache() {
    const raw = readJsonSafe(this.quotaCachePath);
    if (!raw || typeof raw !== 'object') return { quota: null, plan: null, updatedAtMs: 0 };
    return {
      quota: raw.quota && Array.isArray(raw.quota.groups) ? raw.quota : null,
      plan: raw.plan && typeof raw.plan === 'object' ? raw.plan : null,
      updatedAtMs: Number(raw.updatedAtMs) || 0
    };
  }

  saveQuotaCache({ quota, plan }) {
    const prev = this.loadQuotaCache();
    const next = {
      quota: quota || prev.quota || null,
      plan: plan || prev.plan || null,
      updatedAtMs: Date.now()
    };
    try {
      writeJsonAtomic(this.quotaCachePath, next);
    } catch {}
    return next;
  }
}

module.exports = {
  FRAME_KEYS,
  BUILTIN_SKINS,
  BUBBLE_STYLES,
  SOUND_SETS,
  DEFAULT_ANCHOR,
  DEFAULT_PREFS,
  PrefsStore,
  normalizePrefs,
  readJsonSafe,
  writeJsonAtomic
};
