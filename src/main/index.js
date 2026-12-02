'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, ipcMain, dialog, Menu, Tray, nativeImage, screen, powerMonitor, shell, net } = require('electron');

const { PrefsStore, FRAME_KEYS } = require('./prefs-store');
const { loadBootAssets, IMAGE_MIME_MAP, AUDIO_MIME_MAP, readBase64Asset, readImageDataUrl } = require('./assets-loader');
const { AntigravityTelemetry } = require('./antigravity-telemetry');
const { SessionStateMachine, selectQuotaGroupForModel } = require('./session-state-machine');
const { WindowManager } = require('./window-manager');
const { WindowsFullscreenMonitor } = require('./windows-fullscreen');
const { focusAntigravityWindow } = require('./focus-antigravity');
const { AppUpdater } = require('./updater');
const { computeUpdateCueState, computeResetCueState, computePetCueQueue } = require('./update-cue');
const {
  GlobalResetMonitor,
  evaluateResetNotifications,
  sanitizeExternalUrl,
  DEFAULT_SITE_URL
} = require('./reset-monitor');

const REVIEW_BUBBLE_AUTO_HIDE_MS = 4000;
const TURN_BUBBLE_AUTO_HIDE_MS = 10000;
const RESET_BUBBLE_AUTO_HIDE_MS = 10000;

const BUILTIN_DIALOGUES = [
  // 联动实时数据
  'Gemini 5h 还有 {quota_5h}% 呢，放心使唤本喵～',
  '周额度还剩 {quota_week}%，这周可以敞开写喵～',
  '上下文才占 {ctx_pct}%，本喵还很有精神喵！',
  '脑瓜里装了 {ctx_used}/{ctx_max} 啦，思路还很清晰喵！',
  '当前对话已用 {tokens} token 啦，真能聊喵～',
  '现在是 {model} 值班中，手感怎么样喵？',
  '{model} 随时待命，要投喂新需求吗喵？',

  // 摸头互动 / 撒娇傲娇
  '别戳太用力啦……会变笨的喵 ><',
  '呼噜呼噜……再摸两下给你加无 Bug 光环喵 ♥',
  '呆毛都被你戳歪啦！赔本喵一碗大米 ><',
  '耳朵不能随便捏哦……算了，看在你写代码辛苦喵～',
  '本喵只是蹲在角落，才不是在偷看你摸鱼喵！',

  // 写代码 / 陪伴感
  '今天也要一起写厉害的代码喵！',
  '吃饱大米就继续干活喵！',
  '就算切去别的地方摸鱼，本喵也在替你盯着后台任务喵！',
  '后台任务我替你看着，先喝口水歇会儿喵～',
  '缓存命中高高的，大米省着吃才香喵！',
  '写完这段记得活动一下脖子呀喵～',

  // 极简短梗
  '好猫猫... ♥',
  '好模型... ↓',
  'token 自由喵～',
  'Bug 退散！✨',
  '贴贴充电中……⚡♥',
  '再来亿个 token 喵～'
];

const IS_SMOKE_TEST = process.argv.includes('--smoke-test');
const PREVIEW_UPDATE_ARG = process.argv.find((a) => a === '--preview-update' || a.startsWith('--preview-update='));

const singleInstanceLock = IS_SMOKE_TEST ? true : app.requestSingleInstanceLock();
if (!singleInstanceLock) {
  app.quit();
}

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const BUNDLED_ASSETS_DIR = path.join(PROJECT_ROOT, 'assets');
const RENDERER_ROOT = path.join(PROJECT_ROOT, 'src', 'renderer');
const PRELOAD_PATH = path.join(PROJECT_ROOT, 'src', 'preload', 'index.js');

const prefsStore = new PrefsStore();
const telemetry = new AntigravityTelemetry({ prefsStore });
const stateMachine = new SessionStateMachine();

let prefs = prefsStore.load();
let assets = loadBootAssets(prefs, {
  bundledAssetsDir: BUNDLED_ASSETS_DIR,
  pluginAssetsDir: path.join(prefsStore.pluginDir, 'assets')
});

let isQuitting = false;
let wm = null;
let tray = null;
let fullscreenMonitor = null;
let pollTimer = null;
let pollInFlightCount = 0;
let pollSeq = 0;
let latestAppliedPollSeq = 0;

const runtime = {
  isFullscreen: false,
  fullscreenReviewOverride: false,
  bubbleStage: 0, // 0=closed, 1=quota+conv, 2=dialogue, 3=turn-end, 4=review-alert, 5=global-reset
  bubbleHovered: false,
  bubbleAutoHideMs: 0,
  currentDialogue: '',
  lastDialogueText: '',
  turnSummary: null,
  activeReviewAlert: null,
  bubbleResetAlert: null,
  panelMode: '', // '' | 'card' | 'settings'
  pokeUntil: 0,
  celebrateUntil: 0,
  pokeCombo: 0,
  lastPokeAt: 0,
  pokeTimer: null,
  celebrateTimer: null,
  bubbleTimer: null,
  turnSettleTimers: new Set(),
  snapshot: stateMachine.getSnapshot(),
  updateState: null,
  previewUpdateState: null,
  resetState: null,
  activeResetAlert: null,
  previewResetAlert: null,
  previewScenarioIdx: -1,
  dismissedDownloadingVersion: '',
  dismissedDownloadedVersion: '',
  alertedUpdateCueKeys: new Set()
};

function makePreviewResetAlert(kind = 'reset_completed') {
  const nowIso = new Date().toISOString();
  if (kind === 'reset_scheduled') {
    const soonIso = new Date(Date.now() + 2.5 * 60 * 60 * 1000).toISOString();
    return {
      id: 'preview:scheduled',
      kind: 'reset_scheduled',
      resetType: 'global',
      summary: '官方预告全局重置（Gemini）· 预计约 2小时30分后',
      timeLabel: '约 2小时30分后',
      detectedAtMs: Date.now(),
      isPreview: true,
      record: {
        id: 'preview:scheduled',
        kind: 'reset_scheduled',
        resetType: 'global',
        announcedAt: nowIso,
        announcedMs: Date.now(),
        effectiveAt: soonIso,
        effectiveMs: Date.now() + 2.5 * 60 * 60 * 1000,
        text: 'Preview: Planned global Gemini quota reset coming soon.',
        translatedText: '预览效果：官方预告即将对全员 Gemini 额度执行全局重置，快把快过期的当前额度用掉喵！',
        displayText: '预览效果：官方预告即将对全员 Gemini 额度执行全局重置，快把快过期的当前额度用掉喵！',
        authorName: 'Varun Mohan',
        authorHandle: '_mohansolo',
        modelScope: 'gemini',
        detailUrl: DEFAULT_SITE_URL,
        sourceUrl: ''
      }
    };
  }
  return {
    id: 'preview:completed',
    kind: 'reset_completed',
    resetType: 'global',
    summary: '官方已确认全局重置（Gemini）',
    timeLabel: '',
    detectedAtMs: Date.now(),
    isPreview: true,
    record: {
      id: 'preview:completed',
      kind: 'reset_completed',
      resetType: 'global',
      announcedAt: nowIso,
      announcedMs: Date.now(),
      effectiveAt: null,
      effectiveMs: null,
      text: 'Preview: Resetting Gemini quota on AGY for all users 🚀',
      translatedText: '预览效果：官方已确认对所有用户重置 Gemini 配额 🚀！点击「刷新本地额度」核对是否已回满 100%。',
      displayText: '预览效果：官方已确认对所有用户重置 Gemini 配额 🚀！点击「刷新本地额度」核对是否已回满 100%。',
      authorName: 'Varun Mohan',
      authorHandle: '_mohansolo',
      modelScope: 'gemini',
      detailUrl: DEFAULT_SITE_URL,
      sourceUrl: ''
    }
  };
}

function makePreviewUpdateState(stage) {
  const base = runtime.updateState || updater.getState();
  const baseVer = base.currentVersion || app.getVersion() || '0.3.2';
  if (stage === 'available') {
    return {
      ...base,
      stage: 'available',
      latestVersion: '9.9.0',
      percent: 0,
      transferred: 0,
      total: 0,
      bytesPerSecond: 0,
      releaseNotes: '预览效果：猫娘耳畔弹出 RPG 金色任务叹号 + 漫画三道强调线。\n左键点叹号可直达本卡片，右键可暂时收起提醒。',
      message: '发现新版本 v9.9.0（预览效果）',
      isPreview: true
    };
  }
  if (stage === 'downloading') {
    return {
      ...base,
      stage: 'downloading',
      latestVersion: '9.9.0',
      percent: 64,
      transferred: 75 * 1024 * 1024,
      total: 118 * 1024 * 1024,
      bytesPerSecond: 4.8 * 1024 * 1024,
      releaseNotes: '预览效果：下载中态将叹号切换为紧凑环形进度圈（优先于全局重置保住下载进度）。',
      message: '正在下载安装包…（预览效果）',
      isPreview: true
    };
  }
  if (stage === 'downloaded') {
    return {
      ...base,
      stage: 'downloaded',
      latestVersion: '9.9.0',
      percent: 100,
      transferred: 118 * 1024 * 1024,
      total: 118 * 1024 * 1024,
      bytesPerSecond: 0,
      releaseNotes: '预览效果：下载完成后叹号变为翡翠绿星芒态，提醒可立即安装重启。',
      message: `v${baseVer} → v9.9.0 已就绪（预览效果）`,
      isPreview: true
    };
  }
  return null;
}

function getEffectiveUpdateState() {
  return runtime.previewUpdateState || runtime.updateState;
}

function getEffectiveResetAlert() {
  if (runtime.previewResetAlert) return runtime.previewResetAlert;
  if (prefs.globalResetMonitorEnabled === false) return null;
  return runtime.activeResetAlert;
}

function getActiveUpdateCue() {
  const updateCue = computeUpdateCueState({
    updateState: runtime.updateState,
    previewState: runtime.previewUpdateState,
    dismissedUpdateVersion: prefs.dismissedUpdateVersion,
    dismissedDownloadingVersion: runtime.dismissedDownloadingVersion,
    dismissedDownloadedVersion: runtime.dismissedDownloadedVersion
  });
  const resetCue = computeResetCueState({
    activeResetAlert: prefs.globalResetMonitorEnabled === false ? null : runtime.activeResetAlert,
    previewResetAlert: runtime.previewResetAlert
  });
  return computePetCueQueue({ updateCue, resetCue });
}

function emitUpdateCueEffects(cue, { silentSound = false } = {}) {
  if (!cue || !wm || IS_SMOKE_TEST) return;

  const isVisibleOnDesktop = prefs.enabled !== false && !(runtime.isFullscreen && prefs.fullscreenHide !== false);
  if (!isVisibleOnDesktop) return;

  const shouldPop = cue.stage === 'available' || cue.stage === 'downloaded'
    || cue.stage === 'reset_completed' || cue.stage === 'reset_scheduled';
  if (!shouldPop) return;

  const playSoundIfAllowed = () => {
    if (silentSound || prefs.soundEnabled === false) return;
    if (cue.category === 'reset') {
      if (prefs.globalResetSound !== false) wm.sendToPet('neko:sound-cue', { kind: 'update-alert' });
    } else if (cue.stage === 'available' && prefs.updateCueSound !== false) {
      wm.sendToPet('neko:sound-cue', { kind: 'update-alert' });
    }
  };

  if (cue.isPreview) {
    wm.sendToPet('neko:pet-effect', { kind: 'update-pop', stage: cue.stage });
    playSoundIfAllowed();
    return;
  }

  const alertKey = `${cue.category || 'update'}:${cue.stage}:${cue.resetId || cue.version || 'next'}`;
  if (!runtime.alertedUpdateCueKeys.has(alertKey)) {
    runtime.alertedUpdateCueKeys.add(alertKey);
    wm.sendToPet('neko:pet-effect', { kind: 'update-pop', stage: cue.stage });
    playSoundIfAllowed();
  }
}

function syncUpdateCue() {
  const cue = getActiveUpdateCue();
  if (wm) {
    wm.setPetUpdateCue(Boolean(cue), prefs.anchor);
  }
  return cue;
}

function handleNewResetAlert(alert) {
  const cue = syncUpdateCue();
  const isVisibleOnDesktop = prefs.enabled !== false && !(runtime.isFullscreen && prefs.fullscreenHide !== false);
  if (alert && alert.kind === 'reset_completed' && !alert.isPreview) {
    void runPoll(true);
    if (prefs.completionEasterEgg !== false) {
      triggerCelebrate(2200);
    }
  }
  if (alert && isVisibleOnDesktop && !IS_SMOKE_TEST && !runtime.panelMode && runtime.bubbleStage !== 4) {
    runtime.bubbleResetAlert = alert;
    showBubble(5, { autoHideMs: RESET_BUBBLE_AUTO_HIDE_MS });
  } else {
    broadcastState();
  }
  if (cue && cue.category === 'reset') {
    emitUpdateCueEffects(cue);
  }
  refreshTrayMenu();
}

function consumeActiveResetAlert() {
  if (runtime.previewResetAlert) {
    runtime.previewResetAlert = null;
    if (runtime.bubbleStage === 5) {
      runtime.bubbleResetAlert = null;
      showBubble(0);
    }
    const nextCue = syncUpdateCue();
    broadcastState();
    refreshTrayMenu();
    return nextCue;
  }
  const alert = runtime.activeResetAlert;
  if (!alert) return getActiveUpdateCue();
  runtime.activeResetAlert = null;

  const patch = {};
  if (alert.kind === 'reset_scheduled') {
    patch.lastSeenScheduledResetId = alert.id;
  } else if (alert.resetType === 'banked') {
    patch.lastSeenBankedResetId = alert.id;
  } else {
    patch.lastSeenGlobalResetId = alert.id;
  }
  prefs = prefsStore.save(patch);
  if (wm) wm.broadcastAll('neko:prefs', prefs);
  if (runtime.bubbleStage === 5) {
    runtime.bubbleResetAlert = null;
    showBubble(0);
  }
  const nextCue = syncUpdateCue();
  broadcastState();
  refreshTrayMenu();
  return nextCue;
}

const resetMonitor = new GlobalResetMonitor({
  fetchImpl: (url, opts) => net.fetch(url, opts),
  onUpdate: (state) => {
    runtime.resetState = state;
    if (prefs.globalResetMonitorEnabled === false) {
      if (wm) wm.broadcastAll('neko:state', buildStatePayload());
      return;
    }
    const { prefsPatch, newAlert } = evaluateResetNotifications(state, {
      baselineInit: prefs.globalResetBaselineInit,
      lastSeenGlobalResetId: prefs.lastSeenGlobalResetId,
      lastSeenScheduledResetId: prefs.lastSeenScheduledResetId,
      lastSeenBankedResetId: prefs.lastSeenBankedResetId
    });
    if (prefsPatch) {
      prefs = prefsStore.save(prefsPatch);
      if (wm) wm.broadcastAll('neko:prefs', prefs);
    }
    if (newAlert && (!runtime.activeResetAlert || runtime.activeResetAlert.id !== newAlert.id)) {
      runtime.activeResetAlert = newAlert;
      handleNewResetAlert(newAlert);
      return;
    }
    if (
      runtime.activeResetAlert &&
      runtime.activeResetAlert.kind === 'reset_scheduled' &&
      (!state.nextScheduled || state.nextScheduled.id !== runtime.activeResetAlert.id)
    ) {
      runtime.activeResetAlert = null;
    }
    syncUpdateCue();
    broadcastState();
  }
});
runtime.resetState = resetMonitor.getState();

const updater = new AppUpdater({
  app,
  shell,
  fetchImpl: (url, opts) => net.fetch(url, opts),
  onBeforeInstallQuit: () => { isQuitting = true; },
  onStateChange: (state) => {
    const previous = runtime.updateState;
    runtime.updateState = state;
    if (previous && previous.stage === 'downloaded' && state.stage === 'error' && tray) isQuitting = false;
    const prevStage = previous ? previous.stage : '';
    const prevVer = previous ? previous.latestVersion : '';
    const stageChanged = prevStage !== state.stage || prevVer !== state.latestVersion;
    if (stageChanged && state.stage !== 'idle') {
      runtime.previewUpdateState = null;
    }
    const cue = syncUpdateCue();
    if (wm) {
      wm.broadcastAll('neko:update-state', getEffectiveUpdateState());
      wm.sendToPet('neko:state', buildStatePayload());
    }
    if (stageChanged) {
      emitUpdateCueEffects(cue);
      refreshTrayMenu();
    }
  }
});
runtime.updateState = updater.getState();

if (!app.isPackaged && PREVIEW_UPDATE_ARG) {
  const rawStage = PREVIEW_UPDATE_ARG.includes('=')
    ? PREVIEW_UPDATE_ARG.split('=')[1].trim().toLowerCase()
    : 'available';
  const validStage = ['available', 'downloading', 'downloaded'].includes(rawStage) ? rawStage : 'available';
  runtime.previewUpdateState = makePreviewUpdateState(validStage);
}

function fmtTokSimple(n) {
  const v = Number(n) || 0;
  if (v <= 0) return '0';
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(v >= 10_000_000 ? 1 : 2).replace(/\.0+$/, '')}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(Math.round(v));
}

function computeDisplayPose() {
  const now = Date.now();
  if (now < runtime.pokeUntil) return 'xd';
  if (prefs.reviewAlertEnabled !== false && runtime.snapshot.counts.waiting > 0) return 'wait';
  if (now < runtime.celebrateUntil) return 'grin';
  return runtime.snapshot.basePose || 'idle';
}

function pickRandomDialogue() {
  const snap = runtime.snapshot;
  const conv = snap.focusedConv;
  const { fiveH, weekly } = selectQuotaGroupForModel(snap.quota, conv ? conv.modelLabel : '');
  const custom = Array.isArray(prefs.customDialogues) ? prefs.customDialogues : [];
  const pool = [...custom, ...BUILTIN_DIALOGUES];
  let chosen = pool[Math.floor(Math.random() * pool.length)] || '好猫猫... ♥';
  if (pool.length > 1 && chosen === runtime.lastDialogueText) {
    chosen = pool[(pool.indexOf(chosen) + 1) % pool.length];
  }
  runtime.lastDialogueText = chosen;

  const ctxPct = conv && conv.contextPct !== null && conv.contextPct !== undefined ? String(conv.contextPct) : '0';
  const q5h = fiveH && typeof fiveH.remainingPct === 'number' ? String(fiveH.remainingPct) : '—';
  const qWeek = weekly && typeof weekly.remainingPct === 'number' ? String(weekly.remainingPct) : '—';
  return String(chosen)
    .replace(/\{quota_5h\}/g, q5h)
    .replace(/\{quota_week\}/g, qWeek)
    .replace(/\{ctx_pct\}/g, ctxPct)
    .replace(/\{ctx_used\}/g, conv ? fmtTokSimple(conv.contextTokens) : '0')
    .replace(/\{ctx_max\}/g, conv && conv.contextMaxTokens ? fmtTokSimple(conv.contextMaxTokens) : '?')
    .replace(/\{tokens\}/g, conv ? fmtTokSimple(conv.totalTokens) : '0')
    .replace(/\{model\}/g, (conv && conv.modelLabel) || 'Gemini');
}

function clearBubbleTimer() {
  if (runtime.bubbleTimer) {
    clearTimeout(runtime.bubbleTimer);
    runtime.bubbleTimer = null;
  }
}

function buildStatePayload() {
  return {
    snapshot: runtime.snapshot,
    updateState: getEffectiveUpdateState(),
    updateCue: getActiveUpdateCue(),
    resetState: runtime.resetState,
    activeResetAlert: getEffectiveResetAlert(),
    bubbleResetAlert: runtime.bubbleResetAlert,
    petMetrics: wm ? wm.getPetMetrics() : null,
    pose: computeDisplayPose(),
    bubbleStage: runtime.bubbleStage,
    currentDialogue: runtime.currentDialogue,
    turnSummary: runtime.turnSummary,
    activeReviewAlert: runtime.activeReviewAlert,
    panelMode: runtime.panelMode,
    isFullscreen: runtime.isFullscreen,
    orientation: wm ? wm.orientation : { isLeft: false, isTop: false }
  };
}

function syncWindowVisibility() {
  if (!wm) return;
  const wantHiddenByPrefs = prefs.enabled === false;
  const suppressByFullscreen = runtime.isFullscreen && prefs.fullscreenHide !== false;
  const allowOverride =
    suppressByFullscreen &&
    prefs.allowReviewInFullscreen !== false &&
    (runtime.fullscreenReviewOverride || runtime.bubbleStage === 4);

  const shouldShowPet = !wantHiddenByPrefs && (!suppressByFullscreen || allowOverride);
  wm.isFullscreenHidden = suppressByFullscreen && !allowOverride;
  wm.setPetVisible(shouldShowPet);

  const shouldShowBubble =
    shouldShowPet &&
    runtime.bubbleStage > 0 &&
    !runtime.panelMode;
  // Note: Stage 4 review alert is clickable to bring Antigravity to foreground when focusAntigravityOnReviewClick is enabled
  const passthrough = runtime.bubbleStage === 4 && prefs.focusAntigravityOnReviewClick === false;
  wm.setBubbleVisible(shouldShowBubble, { passthrough });
}

function broadcastState() {
  if (!wm) return;
  const payload = buildStatePayload();
  wm.broadcastAll('neko:state', payload);
  syncWindowVisibility();
  updateTrayTooltip();
}

function getInteractiveBubbleAutoHideMs() {
  const sec = Number(prefs.bubbleAutoHideSec);
  if (!Number.isFinite(sec)) return 8000;
  return sec > 0 ? sec * 1000 : 0;
}

function armBubbleAutoHide(stage, ms) {
  clearBubbleTimer();
  runtime.bubbleAutoHideMs = ms > 0 ? ms : 0;
  if (ms > 0 && !runtime.bubbleHovered) {
    const targetStage = stage;
    runtime.bubbleTimer = setTimeout(() => {
      runtime.bubbleTimer = null;
      if (runtime.bubbleStage === targetStage) {
        runtime.bubbleStage = 0;
        runtime.bubbleHovered = false;
        runtime.bubbleAutoHideMs = 0;
        if (targetStage === 3) runtime.turnSummary = null;
        if (targetStage === 4) {
          runtime.activeReviewAlert = null;
          runtime.fullscreenReviewOverride = false;
        }
        if (targetStage === 5) runtime.bubbleResetAlert = null;
        broadcastState();
      }
    }, ms);
  }
}

function showBubble(stage, options = {}) {
  clearBubbleTimer();
  runtime.bubbleStage = stage;
  if (stage === 0) {
    runtime.bubbleHovered = false;
    runtime.bubbleAutoHideMs = 0;
    runtime.currentDialogue = '';
    runtime.turnSummary = null;
    runtime.activeReviewAlert = null;
    runtime.bubbleResetAlert = null;
    runtime.fullscreenReviewOverride = false;
  } else {
    armBubbleAutoHide(stage, Number(options.autoHideMs) || 0);
  }
  broadcastState();
}

function triggerCelebrate(ms = 2300) {
  runtime.celebrateUntil = Date.now() + ms;
  if (runtime.celebrateTimer) clearTimeout(runtime.celebrateTimer);
  runtime.celebrateTimer = setTimeout(() => {
    runtime.celebrateTimer = null;
    broadcastState();
  }, ms + 40);
  broadcastState();
}

function scheduleTurnCompletionBroadcast(completedTurn) {
  const timer = setTimeout(async () => {
    runtime.turnSettleTimers.delete(timer);
    try {
      // Refresh quota briefly after turn ends so delta reflects server deduction
      const freshQuota = await telemetry.refreshQuota(true);
      if (isQuitting) return;
      const summary = stateMachine.computeTurnSummary(
        completedTurn.convId,
        completedTurn.baseline,
        freshQuota || runtime.snapshot.quota
      );

      // Update latest snapshot quota
      if (freshQuota) {
        stateMachine.lastQuota = freshQuota;
        runtime.snapshot = stateMachine.getSnapshot();
      }

      if (prefs.completionEasterEgg !== false) {
        triggerCelebrate(2400);
        if (prefs.completionSound && prefs.soundEnabled) {
          wm.sendToPet('neko:sound-cue', { kind: 'completion' });
        }
      }

      const suppressByFullscreen = runtime.isFullscreen && prefs.fullscreenHide !== false;
      if (prefs.turnCostBubble !== false && !suppressByFullscreen && runtime.bubbleStage !== 4) {
        runtime.turnSummary = summary;
        showBubble(3, { autoHideMs: TURN_BUBBLE_AUTO_HIDE_MS });
      } else {
        broadcastState();
      }
    } catch {}
  }, 450);
  runtime.turnSettleTimers.add(timer);
}

function handleTelemetryEvents(events) {
  if (!events) return;

  // 1. Handle new review/confirmation alerts across ALL workspaces/conversations
  if (Array.isArray(events.newReviewAlerts) && events.newReviewAlerts.length > 0 && prefs.reviewAlertEnabled !== false) {
    const first = events.newReviewAlerts[0];
    const totalWait = runtime.snapshot.counts.waiting;
    runtime.activeReviewAlert = {
      ...first,
      extraCount: Math.max(0, totalWait - 1)
    };
    if (runtime.isFullscreen && prefs.allowReviewInFullscreen !== false) {
      runtime.fullscreenReviewOverride = true;
    }
    if (runtime.panelMode !== 'settings') {
      showBubble(4, { autoHideMs: REVIEW_BUBBLE_AUTO_HIDE_MS });
    } else {
      broadcastState();
    }
    if (prefs.soundEnabled !== false && prefs.reviewAlertSound !== false) {
      wm.sendToPet('neko:sound-cue', { kind: 'review-alert' });
    }
    wm.sendToPet('neko:pet-effect', { kind: 'alert-particles' });
  }

  // Clear review bubble immediately if all waiting steps resolved
  if (runtime.snapshot.counts.waiting === 0 && runtime.bubbleStage === 4) {
    showBubble(0);
  }

  // 2. Handle background/foreground turn completions
  if (Array.isArray(events.completedTurns) && events.completedTurns.length > 0) {
    for (const ct of events.completedTurns) {
      scheduleTurnCompletionBroadcast(ct);
    }
  }
}

async function runPoll(forceRefresh = false) {
  if (isQuitting || (pollInFlightCount > 0 && !forceRefresh)) return runtime.snapshot;
  const seq = ++pollSeq;
  pollInFlightCount += 1;
  try {
    const raw = await telemetry.collect({
      forceRefresh,
      pinnedConvId: stateMachine.pinnedConvId
    });
    if (isQuitting || seq < latestAppliedPollSeq) return runtime.snapshot;
    latestAppliedPollSeq = seq;
    const { snapshot, events } = stateMachine.ingest(raw);
    runtime.snapshot = snapshot;
    handleTelemetryEvents(events);
    broadcastState();
    return snapshot;
  } catch {
    return runtime.snapshot;
  } finally {
    pollInFlightCount = Math.max(0, pollInFlightCount - 1);
    scheduleNextPoll();
  }
}

function scheduleNextPoll() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  if (isQuitting) return;
  const hasActive = runtime.snapshot.counts.running > 0 || runtime.snapshot.counts.waiting > 0;
  const intervalMs = hasActive ? 1200 : 2800;
  pollTimer = setTimeout(() => {
    void runPoll(false);
  }, intervalMs);
}

function syncAutoLaunch(enabled) {
  try {
    if (process.platform === 'win32' || process.platform === 'darwin') {
      app.setLoginItemSettings({
        openAtLogin: Boolean(enabled),
        path: process.execPath,
        args: app.isPackaged ? [] : [PROJECT_ROOT]
      });
    }
  } catch {}
}

function updateTrayTooltip() {
  if (!tray || tray.isDestroyed()) return;
  const snap = runtime.snapshot;
  const { fiveH } = selectQuotaGroupForModel(snap.quota, snap.focusedConv ? snap.focusedConv.modelLabel : '');
  const parts = ['Antigravity 猫娘桌面挂件'];
  if (snap.connectionState === 'offline') {
    parts.push('离线缓存');
  } else if (snap.counts.waiting > 0) {
    parts.push(`${snap.counts.waiting} 个待确认`);
  } else if (snap.counts.running > 0) {
    parts.push(`${snap.counts.running} 个对话思考中`);
  } else {
    parts.push('待机中');
  }
  if (fiveH && typeof fiveH.remainingPct === 'number') {
    parts.push(`5h 剩 ${fiveH.remainingPct}%`);
  }
  tray.setToolTip(parts.join(' · '));
}

function openPanelMode(mode, triggerRefresh = false) {
  runtime.panelMode = mode;
  showBubble(0);
  wm.sendToPanel('neko:state', buildStatePayload());
  setTimeout(() => {
    if (!isQuitting && runtime.panelMode === mode) {
      wm.showPanelWindow();
    }
  }, 24);
  if (triggerRefresh) void runPoll(true);
}

function refreshTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const { stage, latestVersion: v } = runtime.updateState;
  const updateItem = stage === 'downloaded'
    ? { label: '安装新版本 v' + v + ' 并重启', click: () => updater.installUpdate() }
    : stage === 'downloading'
      ? { label: '正在下载更新…', click: () => openPanelMode('settings', false) }
      : {
        label: stage === 'available' ? '发现新版本 v' + v : '检查更新',
        click: () => {
          openPanelMode('settings', false);
          if (stage !== 'available') void updater.checkForUpdates({ silent: false });
        }
      };
  const menu = Menu.buildFromTemplate([
    {
      label: prefs.enabled !== false ? '隐藏猫娘挂件' : '显示猫娘挂件',
      click: () => {
        prefs = prefsStore.save({ enabled: prefs.enabled === false });
        wm.broadcastAll('neko:prefs', prefs);
        syncWindowVisibility();
        refreshTrayMenu();
      }
    },
    {
      label: '打开额度与监控面板',
      click: () => {
        openPanelMode('quota', true);
      }
    },
    {
      label: '打开反重力上下文观察窗口',
      click: () => {
        const targetId = (runtime.snapshot.focusedConv && runtime.snapshot.focusedConv.id) || '';
        wm.openObserverWindow();
        if (targetId) wm.sendToObserver('neko:observer-target', { convId: targetId });
      }
    },
    {
      label: '置前 Antigravity 窗口',
      click: () => {
        void focusAntigravityWindow();
      }
    },
    { type: 'separator' },
    {
      label: '立即刷新数据',
      click: () => {
        void runPoll(true);
      }
    },
    {
      label: '挂件设置',
      click: () => {
        openPanelMode('settings', false);
      }
    },
    updateItem,
    {
      label: '开机自动启动',
      type: 'checkbox',
      checked: Boolean(prefs.autoLaunch),
      click: (item) => {
        prefs = prefsStore.save({ autoLaunch: item.checked });
        syncAutoLaunch(prefs.autoLaunch);
        wm.broadcastAll('neko:prefs', prefs);
      }
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        prepareForQuit();
        app.quit();
      }
    }
  ]);
  tray.setContextMenu(menu);
}

function loadAppNativeIcon() {
  try {
    if (assets.iconPath && fs.existsSync(assets.iconPath)) {
      return nativeImage.createFromBuffer(fs.readFileSync(assets.iconPath));
    }
  } catch {}
  return nativeImage.createEmpty();
}

function createTray() {
  const fullIcon = loadAppNativeIcon();
  const icon = fullIcon.isEmpty() ? fullIcon : fullIcon.resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.on('click', () => {
    const recentlyHiddenByBlur = wm && (Date.now() - (wm.lastPanelBlurHideAt || 0) < 260);
    if (recentlyHiddenByBlur) {
      runtime.panelMode = '';
      broadcastState();
      return;
    }
    if (wm.panelWindow && !wm.panelWindow.isDestroyed() && wm.panelWindow.isVisible()) {
      runtime.panelMode = '';
      wm.hidePanelWindow();
      broadcastState();
    } else {
      openPanelMode('quota', true);
    }
  });
  updateTrayTooltip();
  refreshTrayMenu();
}

function registerIpcHandlers() {
  ipcMain.handle('neko:check-update', () => {
    runtime.previewUpdateState = null;
    runtime.dismissedDownloadingVersion = '';
    runtime.dismissedDownloadedVersion = '';
    runtime.alertedUpdateCueKeys.clear();
    if (prefs.dismissedUpdateVersion) {
      prefs = prefsStore.save({ dismissedUpdateVersion: '' });
      if (wm) wm.broadcastAll('neko:prefs', prefs);
    }
    return updater.checkForUpdates({ silent: false });
  });
  ipcMain.handle('neko:download-update', () => {
    runtime.previewUpdateState = null;
    runtime.dismissedDownloadingVersion = '';
    runtime.dismissedDownloadedVersion = '';
    return updater.downloadUpdate();
  });
  ipcMain.handle('neko:install-update', () => updater.installUpdate());
  ipcMain.handle('neko:open-release-page', () => updater.openReleasePage());

  ipcMain.handle('neko:update-cue-click', () => {
    const cue = getActiveUpdateCue();
    if (cue && cue.category === 'reset') {
      const nextCue = consumeActiveResetAlert();
      openPanelMode('quota', true);
      if (nextCue) emitUpdateCueEffects(nextCue, { silentSound: true });
      return { ok: true, category: 'reset', nextCue };
    }
    openPanelMode('settings', false);
    return { ok: true, category: 'update' };
  });

  ipcMain.handle('neko:update-cue-dismiss', () => {
    const cue = getActiveUpdateCue();
    if (!cue) return { ok: true };
    if (cue.category === 'reset') {
      const nextCue = consumeActiveResetAlert();
      if (nextCue) emitUpdateCueEffects(nextCue, { silentSound: true });
      return { ok: true, dismissedCategory: 'reset', nextCue };
    }
    if (runtime.previewUpdateState) {
      runtime.previewUpdateState = null;
      const nextCue = syncUpdateCue();
      if (wm) wm.broadcastAll('neko:update-state', getEffectiveUpdateState());
      broadcastState();
      if (nextCue) emitUpdateCueEffects(nextCue, { silentSound: true });
      return { ok: true, previewCleared: true, nextCue };
    }
    if (cue.stage === 'available' && cue.version) {
      prefs = prefsStore.save({ dismissedUpdateVersion: cue.version });
      if (wm) wm.broadcastAll('neko:prefs', prefs);
    } else if (cue.stage === 'downloading' && cue.version) {
      runtime.dismissedDownloadingVersion = cue.version;
    } else if (cue.stage === 'downloaded' && cue.version) {
      runtime.dismissedDownloadedVersion = cue.version;
    }
    const nextCue = syncUpdateCue();
    broadcastState();
    if (nextCue) emitUpdateCueEffects(nextCue, { silentSound: true });
    return { ok: true, dismissedVersion: cue.version, nextCue };
  });

  ipcMain.handle('neko:preview-update-cue', (_event, action) => {
    if (app.isPackaged) return { ok: false };
    if (action === 'clear') {
      runtime.previewScenarioIdx = -1;
      runtime.previewResetAlert = null;
      runtime.previewUpdateState = null;
      if (runtime.bubbleStage === 5) {
        runtime.bubbleResetAlert = null;
        runtime.bubbleStage = 0;
      }
      const cue = syncUpdateCue();
      if (wm) wm.broadcastAll('neko:update-state', getEffectiveUpdateState());
      broadcastState();
      return { ok: true, scenario: 'off', state: getEffectiveUpdateState(), updateCue: cue };
    }
    const scenarios = [
      { name: 'dual-reset-update', reset: 'reset_completed', update: 'available' },
      { name: 'scheduled', reset: 'reset_scheduled', update: null },
      { name: 'dual-downloading-reset', reset: 'reset_completed', update: 'downloading' },
      { name: 'downloaded', reset: null, update: 'downloaded' },
      { name: 'available', reset: null, update: 'available' },
      { name: 'off', reset: null, update: null }
    ];
    runtime.previewScenarioIdx = (runtime.previewScenarioIdx + 1) % scenarios.length;
    const sc = scenarios[runtime.previewScenarioIdx];
    runtime.previewResetAlert = sc.reset ? makePreviewResetAlert(sc.reset) : null;
    runtime.previewUpdateState = sc.update ? makePreviewUpdateState(sc.update) : null;

    if (runtime.previewResetAlert) {
      runtime.bubbleResetAlert = runtime.previewResetAlert;
    } else if (runtime.bubbleStage === 5) {
      runtime.bubbleResetAlert = null;
      runtime.bubbleStage = 0;
    }

    const cue = syncUpdateCue();
    if (wm) wm.broadcastAll('neko:update-state', getEffectiveUpdateState());
    if (runtime.previewResetAlert && !runtime.panelMode && runtime.bubbleStage !== 4) {
      showBubble(5, { autoHideMs: RESET_BUBBLE_AUTO_HIDE_MS });
    } else {
      broadcastState();
    }
    if (cue) emitUpdateCueEffects(cue);
    return { ok: true, scenario: sc.name, state: getEffectiveUpdateState(), updateCue: cue };
  });

  ipcMain.handle('neko:refresh-global-reset', async () => {
    const res = await resetMonitor.poll({ silent: false, force: true });
    return { ok: res.ok, state: res.state, activeResetAlert: getEffectiveResetAlert() };
  });

  ipcMain.handle('neko:dismiss-reset-alert', () => {
    const nextCue = consumeActiveResetAlert();
    if (nextCue) emitUpdateCueEffects(nextCue, { silentSound: true });
    return { ok: true, nextCue };
  });

  ipcMain.handle('neko:open-reset-url', async (_event, rawUrl) => {
    const safe = sanitizeExternalUrl(rawUrl, ['agyreset.com', 'x.com', 'twitter.com']) || DEFAULT_SITE_URL;
    try {
      await shell.openExternal(safe);
      return { ok: true, url: safe };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  ipcMain.handle('neko:get-boot', async () => {
    return {
      ok: true,
      prefs,
      assets: {
        frames: assets.frames,
        defaultFrames: assets.defaultFrames,
        builtinSkins: assets.builtinSkins,
        sounds: assets.sounds,
        customAudio: assets.customAudio
      },
      state: buildStatePayload(),
      configPath: prefsStore.prefsPath
    };
  });

  ipcMain.handle('neko:refresh-now', async () => {
    await runPoll(true);
    return buildStatePayload();
  });

  ipcMain.handle('neko:save-prefs', async (_event, patch) => {
    const prevSkin = prefs.skin;
    const prevAutoLaunch = prefs.autoLaunch;
    prefs = prefsStore.save(patch);
    if (patch && (patch.skin && patch.skin !== prevSkin)) {
      assets = loadBootAssets(prefs, {
        bundledAssetsDir: BUNDLED_ASSETS_DIR,
        pluginAssetsDir: path.join(prefsStore.pluginDir, 'assets')
      });
      wm.broadcastAll('neko:assets', {
        frames: assets.frames,
        defaultFrames: assets.defaultFrames,
        builtinSkins: assets.builtinSkins,
        sounds: assets.sounds,
        customAudio: assets.customAudio
      });
    }
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'autoLaunch') && prefs.autoLaunch !== prevAutoLaunch) {
      syncAutoLaunch(prefs.autoLaunch);
    }
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'bubbleAutoHideSec') && (runtime.bubbleStage === 1 || runtime.bubbleStage === 2)) {
      armBubbleAutoHide(runtime.bubbleStage, getInteractiveBubbleAutoHideMs());
    }
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'globalResetMonitorEnabled')) {
      const enabled = prefs.globalResetMonitorEnabled !== false;
      resetMonitor.setEnabled(enabled);
      if (!enabled) {
        runtime.activeResetAlert = null;
        if (runtime.bubbleStage === 5) showBubble(0);
      }
      syncUpdateCue();
      broadcastState();
    }
    wm.applyPetPrefs(prefs);
    wm.broadcastAll('neko:prefs', prefs);
    syncWindowVisibility();
    refreshTrayMenu();
    return prefs;
  });

  ipcMain.on('neko:preview-size', (_event, size) => {
    wm.setPetSizeLive(size, prefs.anchor);
    wm.sendToPet('neko:prefs', { ...prefs, size: Number(size) || prefs.size });
  });

  ipcMain.on('neko:preview-opacity', (_event, opacity) => {
    wm.sendToPet('neko:prefs', { ...prefs, opacity: Number(opacity) });
  });

  ipcMain.on('neko:pet-drag-start', () => wm.startPetDrag());
  ipcMain.on('neko:pet-drag-move', () => wm.movePetDrag());
  ipcMain.on('neko:pet-drag-end', () => wm.endPetDrag());

  ipcMain.handle('neko:pet-left-click', async () => {
    if (wm) wm.dragState = null;
    const now = Date.now();
    if (now - runtime.lastPokeAt <= 1600) {
      runtime.pokeCombo += 1;
    } else {
      runtime.pokeCombo = 1;
    }
    runtime.lastPokeAt = now;

    const isCombo = runtime.pokeCombo >= 3;
    if (isCombo) {
      runtime.pokeCombo = 0;
      runtime.pokeUntil = 0;
      triggerCelebrate(2200);
    } else {
      runtime.pokeUntil = now + 1150;
      if (runtime.pokeTimer) clearTimeout(runtime.pokeTimer);
      runtime.pokeTimer = setTimeout(() => {
        runtime.pokeTimer = null;
        broadcastState();
      }, 1180);
    }

    const nextPat = (prefs.patCount || 0) + 1;
    prefs = prefsStore.save({ patCount: nextPat });
    wm.broadcastAll('neko:prefs', prefs);

    // If any conversation is currently waiting for confirmation, also bring Antigravity to front!
    const hasWaiting = runtime.snapshot.counts.waiting > 0;
    if (hasWaiting && prefs.focusAntigravityOnReviewClick !== false) {
      void focusAntigravityWindow();
    }

    const panelWasOpen = Boolean(runtime.panelMode);
    if (runtime.panelMode) {
      runtime.panelMode = '';
      wm.hidePanelWindow();
    }

    const autoHideMs = getInteractiveBubbleAutoHideMs();
    if (hasWaiting || panelWasOpen || runtime.bubbleStage === 0 || runtime.bubbleStage === 3 || runtime.bubbleStage === 4 || runtime.bubbleStage === 5) {
      runtime.turnSummary = null;
      runtime.activeReviewAlert = null;
      runtime.bubbleResetAlert = null;
      runtime.currentDialogue = '';
      showBubble(1, { autoHideMs });
      void runPoll(true);
    } else if (runtime.bubbleStage === 1) {
      runtime.currentDialogue = pickRandomDialogue();
      showBubble(2, { autoHideMs });
    } else {
      showBubble(0);
    }
    return { isCombo, patCount: nextPat, focusedAntigravity: hasWaiting, stage: runtime.bubbleStage };
  });

  ipcMain.handle('neko:pet-right-click', async () => {
    const recentlyHiddenByBlur = wm && (Date.now() - (wm.lastPanelBlurHideAt || 0) < 260);
    if (recentlyHiddenByBlur) {
      runtime.panelMode = '';
      broadcastState();
      return { panelMode: '' };
    }
    if (runtime.panelMode && wm.panelWindow && !wm.panelWindow.isDestroyed() && wm.panelWindow.isVisible()) {
      runtime.panelMode = '';
      wm.hidePanelWindow();
      broadcastState();
    } else {
      openPanelMode('quota', true);
    }
    return { panelMode: runtime.panelMode };
  });

  ipcMain.handle('neko:bubble-click', async () => {
    if (runtime.bubbleStage === 5) {
      const nextCue = consumeActiveResetAlert();
      openPanelMode('quota', true);
      if (nextCue) emitUpdateCueEffects(nextCue, { silentSound: true });
      return { action: 'opened-reset-quota' };
    }
    if (runtime.bubbleStage === 4) {
      const waitItem = runtime.activeReviewAlert || (runtime.snapshot.waitingProjects && runtime.snapshot.waitingProjects[0]);
      if (prefs.focusAntigravityOnReviewClick !== false) {
        await focusAntigravityWindow();
      }
      if (waitItem) stateMachine.dismissWaitAlert(waitItem, 2500);
      showBubble(0);
      return { action: 'focused-antigravity' };
    }
    if (runtime.bubbleStage === 1) {
      runtime.currentDialogue = pickRandomDialogue();
      showBubble(2, { autoHideMs: getInteractiveBubbleAutoHideMs() });
      return { stage: 2 };
    }
    showBubble(0);
    return { stage: 0 };
  });

  ipcMain.handle('neko:bubble-close', async () => {
    showBubble(0);
    return { ok: true };
  });

  ipcMain.on('neko:bubble-hover', (_event, hovered) => {
    const isHov = Boolean(hovered);
    if (runtime.bubbleHovered === isHov) return;
    runtime.bubbleHovered = isHov;
    if (runtime.bubbleStage === 0) return;
    if (isHov) {
      clearBubbleTimer();
    } else if (runtime.bubbleAutoHideMs > 0) {
      armBubbleAutoHide(runtime.bubbleStage, runtime.bubbleAutoHideMs);
    }
  });

  ipcMain.handle('neko:set-panel-mode', async (_event, mode) => {
    const normalized = mode === 'card' ? 'quota' : mode;
    const valid = ['quota', 'conversations', 'settings'];
    runtime.panelMode = valid.includes(normalized) ? normalized : '';
    if (!runtime.panelMode) {
      wm.hidePanelWindow();
      broadcastState();
    } else {
      openPanelMode(runtime.panelMode, false);
    }
    return { panelMode: runtime.panelMode };
  });

  ipcMain.handle('neko:close-panel', async () => {
    runtime.panelMode = '';
    wm.hidePanelWindow();
    broadcastState();
    return { ok: true };
  });

  ipcMain.handle('neko:open-observer', async (_event, convId) => {
    runtime.panelMode = '';
    wm.hidePanelWindow();
    broadcastState();
    wm.openObserverWindow();
    const targetId = convId || (runtime.snapshot.focusedConv && runtime.snapshot.focusedConv.id) || '';
    if (targetId) {
      setTimeout(() => {
        wm.sendToObserver('neko:observer-target', { convId: targetId });
      }, 150);
    }
    return { ok: true };
  });

  ipcMain.handle('neko:get-breakdown', async (_event, convId) => {
    return telemetry.getContextBreakdown(convId);
  });

  ipcMain.handle('neko:pin-conversation', async (_event, convId) => {
    stateMachine.setPinnedConversation(convId || '');
    runtime.snapshot = stateMachine.getSnapshot();
    broadcastState();
    void runPoll(true);
    return { pinnedConvId: stateMachine.pinnedConvId };
  });

  ipcMain.handle('neko:focus-antigravity', async () => {
    if (runtime.panelMode) {
      runtime.panelMode = '';
      wm.hidePanelWindow();
      broadcastState();
    }
    return focusAntigravityWindow();
  });

  ipcMain.on('neko:test-sound', (_event, kind) => {
    wm.sendToPet('neko:sound-cue', { kind: kind || 'poke' });
  });

  ipcMain.handle('neko:pick-audio', async () => {
    wm.suppressPanelBlur = true;
    try {
      const res = await dialog.showOpenDialog(wm.panelWindow || undefined, {
        title: '选择 Gemini 猫娘戳一戳音效文件',
        filters: [{ name: '音频文件', extensions: ['wav', 'mp3', 'ogg', 'm4a', 'aac', 'flac', 'webm'] }],
        properties: ['openFile']
      });
      if (!res || res.canceled || !res.filePaths || res.filePaths.length === 0) {
        return { ok: false, canceled: true };
      }
      const filePath = res.filePaths[0];
      const ext = path.extname(filePath).toLowerCase();
      const mime = AUDIO_MIME_MAP[ext];
      if (!mime) return { ok: false, error: '不支持的音频格式' };
      const b64 = readBase64Asset(filePath, 8 * 1024 * 1024);
      if (!b64) return { ok: false, error: '音频文件为空或超过 8MB 限制' };

      prefs = prefsStore.save({ customAudioPath: filePath, soundSet: 'custom', soundEnabled: true });
      assets = loadBootAssets(prefs, {
        bundledAssetsDir: BUNDLED_ASSETS_DIR,
        pluginAssetsDir: path.join(prefsStore.pluginDir, 'assets')
      });
      wm.broadcastAll('neko:prefs', prefs);
      wm.broadcastAll('neko:assets', {
        frames: assets.frames,
        defaultFrames: assets.defaultFrames,
        builtinSkins: assets.builtinSkins,
        sounds: assets.sounds,
        customAudio: assets.customAudio
      });
      wm.sendToPet('neko:sound-cue', { kind: 'poke' });
      return { ok: true, prefs, customAudio: assets.customAudio };
    } finally {
      setTimeout(() => { wm.suppressPanelBlur = false; }, 300);
    }
  });

  ipcMain.handle('neko:pick-frame', async (_event, frameKey) => {
    wm.suppressPanelBlur = true;
    try {
      const key = FRAME_KEYS.includes(frameKey) ? frameKey : 'idle';
      const labelMap = { idle: '主形象', eat: '思考(吃大米)差分', xd: '戳一下(><)差分', grin: '彩蛋(呲牙笑)差分', wait: '确认/审查差分' };
      const res = await dialog.showOpenDialog(wm.panelWindow || undefined, {
        title: `选择自定义${labelMap[key] || '形象'}图片`,
        filters: [{ name: '图片文件', extensions: ['png', 'webp', 'jpg', 'jpeg', 'gif'] }],
        properties: ['openFile']
      });
      if (!res || res.canceled || !res.filePaths || res.filePaths.length === 0) {
        return { ok: false, canceled: true };
      }
      const srcPath = res.filePaths[0];
      const ext = path.extname(srcPath).toLowerCase();
      const mime = IMAGE_MIME_MAP[ext];
      if (!mime) return { ok: false, error: '不支持的图片格式' };
      const st = fs.statSync(srcPath);
      if (!st.isFile() || st.size <= 0 || st.size > 6 * 1024 * 1024) {
        return { ok: false, error: '图片为空或超过 6MB 限制' };
      }
      fs.mkdirSync(prefsStore.customAssetsDir, { recursive: true });
      for (const existingExt of Object.keys(IMAGE_MIME_MAP)) {
        const oldFile = path.join(prefsStore.customAssetsDir, `${key}${existingExt}`);
        if (fs.existsSync(oldFile)) {
          try { fs.rmSync(oldFile, { force: true }); } catch {}
        }
      }
      const destPath = path.join(prefsStore.customAssetsDir, `${key}${ext}`);
      fs.copyFileSync(srcPath, destPath);
      const dataUrl = readImageDataUrl(destPath, 6 * 1024 * 1024);
      if (!dataUrl) return { ok: false, error: '读取图片失败' };

      prefs = prefsStore.save({ customFrames: { [key]: destPath } });
      assets = loadBootAssets(prefs, {
        bundledAssetsDir: BUNDLED_ASSETS_DIR,
        pluginAssetsDir: path.join(prefsStore.pluginDir, 'assets')
      });
      wm.broadcastAll('neko:prefs', prefs);
      wm.broadcastAll('neko:assets', {
        frames: assets.frames,
        defaultFrames: assets.defaultFrames,
        builtinSkins: assets.builtinSkins,
        sounds: assets.sounds,
        customAudio: assets.customAudio
      });
      return { ok: true, frameKey: key, prefs };
    } finally {
      setTimeout(() => { wm.suppressPanelBlur = false; }, 300);
    }
  });

  ipcMain.handle('neko:reset-frames', async (_event, frameKey) => {
    const targets = (frameKey && FRAME_KEYS.includes(frameKey)) ? [frameKey] : FRAME_KEYS;
    const nextCustom = { ...(prefs.customFrames || {}) };
    for (const k of targets) {
      if (nextCustom[k] && nextCustom[k].startsWith(prefsStore.customAssetsDir)) {
        try { fs.rmSync(nextCustom[k], { force: true }); } catch {}
      }
      nextCustom[k] = '';
    }
    prefs = prefsStore.save({ customFrames: nextCustom });
    assets = loadBootAssets(prefs, {
      bundledAssetsDir: BUNDLED_ASSETS_DIR,
      pluginAssetsDir: path.join(prefsStore.pluginDir, 'assets')
    });
    wm.broadcastAll('neko:prefs', prefs);
    wm.broadcastAll('neko:assets', {
      frames: assets.frames,
      defaultFrames: assets.defaultFrames,
      builtinSkins: assets.builtinSkins,
      sounds: assets.sounds,
      customAudio: assets.customAudio
    });
    return { ok: true, prefs };
  });
}

app.on('second-instance', () => {
  if (wm) {
    openPanelMode('quota', true);
  }
});

app.whenReady().then(() => {
  if (isQuitting) return;
  updater.init();
  if (!IS_SMOKE_TEST) updater.startAutoCheck();
  resetMonitor.setEnabled(prefs.globalResetMonitorEnabled !== false);
  if (!IS_SMOKE_TEST && prefs.globalResetMonitorEnabled !== false) resetMonitor.start();

  const appIcon = loadAppNativeIcon();
  wm = new WindowManager({
    preloadPath: PRELOAD_PATH,
    rendererRoot: RENDERER_ROOT,
    iconPath: appIcon.isEmpty() ? undefined : appIcon,
    onAnchorChanged: (anchor) => {
      prefs = prefsStore.save({ anchor });
      wm.broadcastAll('neko:prefs', prefs);
    },
    onPanelClosed: () => {
      runtime.panelMode = '';
      broadcastState();
    },
    onPetReady: () => {
      wm.sendToPet('neko:state', buildStatePayload());
      wm.sendToPet('neko:prefs', prefs);
    },
    onBubbleReady: () => {
      wm.sendToBubble('neko:state', buildStatePayload());
      wm.sendToBubble('neko:prefs', prefs);
    },
    onPanelReady: () => {
      wm.sendToPanel('neko:state', buildStatePayload());
      wm.sendToPanel('neko:prefs', prefs);
    },
    onObserverReady: () => {
      wm.sendToObserver('neko:state', buildStatePayload());
    }
  });

  registerIpcHandlers();
  syncUpdateCue();
  wm.createPetWindow(prefs);
  wm.createBubbleWindow(prefs);
  wm.createPanelWindow();
  createTray();

  screen.on('display-metrics-changed', () => {
    wm.applyPetPrefs(prefs);
  });
  screen.on('display-removed', () => {
    wm.applyPetPrefs(prefs);
  });
  powerMonitor.on('resume', () => {
    void runPoll(true);
    if (prefs.globalResetMonitorEnabled !== false && (!runtime.resetState?.checkedAt || Date.now() - runtime.resetState.checkedAt > 5 * 60 * 1000)) {
      void resetMonitor.poll({ silent: true });
    }
  });
  powerMonitor.on('unlock-screen', () => {
    void runPoll(true);
    if (prefs.globalResetMonitorEnabled !== false && (!runtime.resetState?.checkedAt || Date.now() - runtime.resetState.checkedAt > 5 * 60 * 1000)) {
      void resetMonitor.poll({ silent: true });
    }
  });

  if (IS_SMOKE_TEST) {
    const errors = [];
    for (const [name, w] of [['pet', wm.petWindow], ['bubble', wm.bubbleWindow], ['panel', wm.panelWindow]]) {
      if (w && !w.isDestroyed()) {
        w.webContents.on('console-message', (ev) => {
          const level = typeof ev === 'object' && ev ? ev.level : 0;
          const message = typeof ev === 'object' && ev ? ev.message : '';
          if (level >= 3 || level === 'error') errors.push(`${name}: ${message}`);
        });
      }
    }
    setTimeout(async () => {
      try {
        const snap = await runPoll(true);
        console.log(JSON.stringify({
          smokeTest: 'PASS',
          electron: process.versions.electron,
          connectionState: snap.connectionState,
          conversationsCount: snap.conversations.length,
          counts: snap.counts,
          hasQuota: Boolean(snap.quota && snap.quota.groups && snap.quota.groups.length > 0),
          migratedFromPlugin: prefs.migratedFromPlugin,
          prefsPath: prefsStore.prefsPath,
          skin: prefs.skin,
          size: prefs.size,
          patCount: prefs.patCount,
          rendererErrors: errors
        }));
        wm.destroyAll();
        app.exit(errors.length > 0 ? 1 : 0);
      } catch (err) {
        console.error('SMOKE_TEST_FAIL:', err);
        wm.destroyAll();
        app.exit(1);
      }
    }, 1800);
    return;
  }

  fullscreenMonitor = new WindowsFullscreenMonitor((fsState) => {
    runtime.isFullscreen = Boolean(fsState && fsState.fullscreen);
    if (!runtime.isFullscreen) {
      runtime.fullscreenReviewOverride = false;
    }
    broadcastState();
  });
  fullscreenMonitor.start();

  void runPoll(true);
});

function prepareForQuit() {
  isQuitting = true;
  clearTimeout(pollTimer);
  pollTimer = null;
  clearBubbleTimer();
  clearTimeout(runtime.pokeTimer);
  clearTimeout(runtime.celebrateTimer);
  for (const t of runtime.turnSettleTimers) clearTimeout(t);
  runtime.turnSettleTimers.clear();
  if (fullscreenMonitor) fullscreenMonitor.stop();
  updater.stop();
  resetMonitor.stop();
  if (tray && !tray.isDestroyed()) tray.destroy();
  tray = null;
  if (wm) wm.destroyAll();
}

app.on('before-quit', prepareForQuit);

app.on('window-all-closed', (e) => {
  if (!isQuitting) e.preventDefault();
});
