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
    stage,
    version,
    percent: Math.max(0, Math.min(100, Math.round(Number(src.percent) || 0))),
    canAutoInstall: Boolean(src.canAutoInstall),
    mode: src.mode || 'dev',
    isPreview
  };
}

module.exports = {
  PET_PAD_INNER_X,
  PET_PAD_BADGE_Y,
  normalizeDismissedVersion,
  computePetWindowDims,
  computePetBoundsForWorkArea,
  computeUpdateCueState
};
