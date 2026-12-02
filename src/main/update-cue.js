'use strict';

const PET_PAD_INNER_X = 8;
const PET_PAD_BADGE_Y = 22;

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function normalizeDismissedVersion(raw) {
  return String(raw ?? '').trim().replace(/^v/i, '').trim().slice(0, 48);
}

/**
 * Computes pet window dimensions and inner/outer padding for Plan A.
 * When `hasUpdateCue` is false, dimensions stay identical to the tight
 * edge-snapping layout (sz + 8, sz + 22).
 * When `hasUpdateCue` is true, padding expands ONLY on the inner desktop side
 * so the catgirl avatar remains anchored pixel-for-pixel against screen edges.
 */
function computePetWindowDims(petSize, hasUpdateCue = false) {
  const sz = clamp(Math.round(Number(petSize) || 112), 64, 200);
  const active = Boolean(hasUpdateCue);
  const cueSize = Math.round(clamp(sz * 0.42, 34, 60));
  const extraInnerX = active ? Math.round(clamp(sz * 0.28, 24, 40)) : 0;
  const extraOuterY = active ? Math.round(clamp(sz * 0.1, 8, 16)) : 0;
  const padInnerX = PET_PAD_INNER_X + extraInnerX;
  const padBadgeY = PET_PAD_BADGE_Y + extraOuterY;
  return {
    petSize: sz,
    width: sz + padInnerX,
    height: sz + padBadgeY,
    padInnerX,
    padBadgeY,
    cueSize,
    hasUpdateCue: active
  };
}

/**
 * Computes pet window bounds, orientation, and catgirl stage rectangle from an anchor.
 * Pure helper shared with WindowManager and unit tests to guarantee pixel-invariant
 * avatar placement across all four screen corners when the update cue toggles.
 */
function computePetBoundsForWorkArea(anchor, petSize, workArea, hasUpdateCue = false) {
  const dims = computePetWindowDims(petSize, hasUpdateCue);
  const wa = workArea || { x: 0, y: 0, width: 1920, height: 1080 };
  const a = anchor || { hAnchor: 'right', hDist: 0, vAnchor: 'bottom', vDist: 0 };
  const maxH = Math.max(0, wa.width - dims.width);
  const maxV = Math.max(0, wa.height - dims.height);
  const hDist = clamp(Number(a.hDist) || 0, 0, maxH);
  const vDist = clamp(Number(a.vDist) || 0, 0, maxV);
  const x = a.hAnchor === 'left'
    ? wa.x + hDist
    : wa.x + wa.width - dims.width - hDist;
  const y = a.vAnchor === 'top'
    ? wa.y + vDist
    : wa.y + wa.height - dims.height - vDist;

  const bounds = {
    x: Math.round(x),
    y: Math.round(y),
    width: dims.width,
    height: dims.height
  };
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  const orientation = {
    isLeft: cx < wa.x + wa.width * 0.5,
    isTop: cy < wa.y + wa.height * 0.42
  };
  const stageRect = {
    x: orientation.isLeft ? bounds.x : bounds.x + dims.padInnerX,
    y: orientation.isTop ? bounds.y : bounds.y + dims.padBadgeY,
    width: dims.petSize,
    height: dims.petSize
  };
  return { bounds, orientation, dims, stageRect };
}

/**
 * Resolves the pet-side RPG update cue state from updater state, dev preview override,
 * and dismissal flags. Returns null when no cue should be shown.
 */
function computeUpdateCueState({
  updateState,
  previewState = null,
  dismissedUpdateVersion = '',
  dismissedDownloadingVersion = '',
  dismissedDownloadedVersion = ''
} = {}) {
  const isPreview = Boolean(previewState && typeof previewState === 'object');
  const src = isPreview ? previewState : updateState;
  if (!src || typeof src !== 'object') return null;

  const stage = src.stage;
  if (stage !== 'available' && stage !== 'downloading' && stage !== 'downloaded') {
    return null;
  }

  const version = normalizeDismissedVersion(src.latestVersion);
  if (!isPreview && version) {
    if (stage === 'available' && normalizeDismissedVersion(dismissedUpdateVersion) === version) {
      return null;
    }
    if (stage === 'downloading' && normalizeDismissedVersion(dismissedDownloadingVersion) === version) {
      return null;
    }
    if (stage === 'downloaded' && normalizeDismissedVersion(dismissedDownloadedVersion) === version) {
      return null;
    }
  }

  return {
    visible: true,
    category: 'update',
    stage,
    version,
    percent: Math.max(0, Math.min(100, Math.round(Number(src.percent) || 0))),
    canAutoInstall: Boolean(src.canAutoInstall),
    mode: src.mode || 'dev',
    isPreview
  };
}

/**
 * Normalizes an active (unread) global quota reset / schedule alert into a cue item
 * compatible with the single-slot RPG priority queue.
 */
function computeResetCueState({ activeResetAlert = null, previewResetAlert = null } = {}) {
  const isPreview = Boolean(previewResetAlert && typeof previewResetAlert === 'object');
  const src = isPreview ? previewResetAlert : activeResetAlert;
  if (!src || typeof src !== 'object' || !src.id) return null;

  const kind = src.kind === 'reset_scheduled' ? 'reset_scheduled' : 'reset_completed';
  return {
    visible: true,
    category: 'reset',
    stage: kind,
    resetId: String(src.id),
    resetKind: kind,
    resetType: src.resetType === 'banked' ? 'banked' : 'global',
    resetSummary: String(src.summary || '').trim(),
    resetTimeLabel: String(src.timeLabel || '').trim(),
    isPreview
  };
}

const CUE_PRIORITY = {
  downloading: 0,
  reset_completed: 1,
  reset_scheduled: 1,
  downloaded: 2,
  available: 3
};

/**
 * Resolves the single-slot ear-side RPG cue from both app-update and global-reset signals.
 * Priority order:
 *   1. downloading (progress ring — never hide active download progress)
 *   2. global reset completed / scheduled (celestial violet-cyan ! — high time urgency)
 *   3. update downloaded ready to install (emerald !)
 *   4. update available (warm gold !)
 * When both signals coexist, exposes `queuedCount` and `nextCue` so the UI shows a subtle
 * stacked sparkle & combined tooltip, and consuming/dismissing top automatically promotes next.
 */
function computePetCueQueue({ updateCue = null, resetCue = null } = {}) {
  const items = [];
  if (updateCue && updateCue.visible) items.push({ category: 'update', ...updateCue });
  if (resetCue && resetCue.visible) items.push({ category: 'reset', ...resetCue });
  if (items.length === 0) return null;

  items.sort((a, b) => {
    const pa = Object.prototype.hasOwnProperty.call(CUE_PRIORITY, a.stage) ? CUE_PRIORITY[a.stage] : 99;
    const pb = Object.prototype.hasOwnProperty.call(CUE_PRIORITY, b.stage) ? CUE_PRIORITY[b.stage] : 99;
    return pa - pb;
  });

  const top = items[0];
  const queued = items.slice(1);
  const next = queued[0] || null;
  return {
    ...top,
    queuedCount: queued.length,
    nextCue: next
      ? {
        category: next.category,
        stage: next.stage,
        version: next.version || '',
        resetKind: next.resetKind || '',
        resetSummary: next.resetSummary || ''
      }
      : null
  };
}

module.exports = {
  PET_PAD_INNER_X,
  PET_PAD_BADGE_Y,
  normalizeDismissedVersion,
  computePetWindowDims,
  computePetBoundsForWorkArea,
  computeUpdateCueState,
  computeResetCueState,
  computePetCueQueue
};
