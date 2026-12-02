'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  PET_PAD_INNER_X,
  PET_PAD_BADGE_Y,
  computePetWindowDims,
  computePetBoundsForWorkArea,
  computeUpdateCueState,
  computeResetCueState,
  computePetCueQueue
} = require('../src/main/update-cue');
const { PrefsStore } = require('../src/main/prefs-store');

test('computePetWindowDims preserves exact tight edge-snapping bounds when cue is inactive and expands cleanly when active', () => {
  for (const sz of [64, 112, 200]) {
    const normal = computePetWindowDims(sz, false);
    assert.equal(normal.width, sz + PET_PAD_INNER_X);
    assert.equal(normal.height, sz + PET_PAD_BADGE_Y);
    assert.equal(normal.padInnerX, PET_PAD_INNER_X);
    assert.equal(normal.padBadgeY, PET_PAD_BADGE_Y);
    assert.equal(normal.hasUpdateCue, false);

    const expanded = computePetWindowDims(sz, true);
    assert.equal(expanded.hasUpdateCue, true);
    assert.ok(expanded.padInnerX > normal.padInnerX);
    assert.ok(expanded.padBadgeY > normal.padBadgeY);
    assert.equal(expanded.width, sz + expanded.padInnerX);
    assert.equal(expanded.height, sz + expanded.padBadgeY);
    assert.ok(expanded.cueSize >= 34 && expanded.cueSize <= 60);
  }
});

test('toggling update cue keeps catgirl avatar stageRect pixel-identical across all 4 corners and mid-screen anchors', () => {
  const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
  const anchors = [
    { hAnchor: 'right', hDist: 0, vAnchor: 'bottom', vDist: 0 },
    { hAnchor: 'left', hDist: 0, vAnchor: 'bottom', vDist: 0 },
    { hAnchor: 'right', hDist: 0, vAnchor: 'top', vDist: 0 },
    { hAnchor: 'left', hDist: 0, vAnchor: 'top', vDist: 0 },
    { hAnchor: 'right', hDist: 240, vAnchor: 'bottom', vDist: 160 },
    { hAnchor: 'left', hDist: 180, vAnchor: 'top', vDist: 90 }
  ];

  for (const petSize of [64, 112, 156, 200]) {
    for (const anchor of anchors) {
      const off = computePetBoundsForWorkArea(anchor, petSize, workArea, false);
      const on = computePetBoundsForWorkArea(anchor, petSize, workArea, true);

      assert.deepEqual(
        on.stageRect,
        off.stageRect,
        `Avatar stage shifted for size=${petSize} anchor=${JSON.stringify(anchor)}`
      );
      assert.deepEqual(on.orientation, off.orientation);
      assert.ok(on.bounds.x >= workArea.x && on.bounds.x + on.bounds.width <= workArea.x + workArea.width);
      assert.ok(on.bounds.y >= workArea.y && on.bounds.y + on.bounds.height <= workArea.y + workArea.height);
    }
  }
});

test('computeUpdateCueState handles update stages, version dismissal, newer releases, and dev preview', () => {
  assert.equal(computeUpdateCueState({ updateState: { stage: 'idle', latestVersion: '' } }), null);
  assert.equal(computeUpdateCueState({ updateState: { stage: 'checking', latestVersion: '' } }), null);
  assert.equal(computeUpdateCueState({ updateState: { stage: 'not-available', latestVersion: '0.3.0' } }), null);
  assert.equal(computeUpdateCueState({ updateState: { stage: 'error', latestVersion: '' } }), null);

  // Available shows RPG exclamation cue
  const avail = computeUpdateCueState({
    updateState: { stage: 'available', latestVersion: '0.4.0', canAutoInstall: true, mode: 'nsis' }
  });
  assert.deepEqual(avail, {
    visible: true,
    category: 'update',
    stage: 'available',
    version: '0.4.0',
    percent: 0,
    canAutoInstall: true,
    mode: 'nsis',
    isPreview: false
  });

  // Dismissing v0.4.0 hides cue for v0.4.0, but v0.5.0 re-triggers it
  assert.equal(
    computeUpdateCueState({
      updateState: { stage: 'available', latestVersion: '0.4.0' },
      dismissedUpdateVersion: 'v0.4.0'
    }),
    null
  );
  const newer = computeUpdateCueState({
    updateState: { stage: 'available', latestVersion: '0.5.0' },
    dismissedUpdateVersion: '0.4.0'
  });
  assert.equal(newer.visible, true);
  assert.equal(newer.version, '0.5.0');

  // Downloading and downloaded bypass available-stage dismissal unless explicitly dismissed
  const dl = computeUpdateCueState({
    updateState: { stage: 'downloading', latestVersion: '0.4.0', percent: 63.7, canAutoInstall: true, mode: 'nsis' },
    dismissedUpdateVersion: '0.4.0'
  });
  assert.equal(dl.stage, 'downloading');
  assert.equal(dl.percent, 64);

  const ready = computeUpdateCueState({
    updateState: { stage: 'downloaded', latestVersion: '0.4.0', percent: 100, canAutoInstall: true, mode: 'nsis' },
    dismissedUpdateVersion: '0.4.0'
  });
  assert.equal(ready.stage, 'downloaded');

  assert.equal(
    computeUpdateCueState({
      updateState: { stage: 'downloaded', latestVersion: '0.4.0', percent: 100 },
      dismissedDownloadedVersion: '0.4.0'
    }),
    null
  );

  // Preview override takes precedence in dev mode
  const preview = computeUpdateCueState({
    updateState: { stage: 'not-available', latestVersion: '0.3.0' },
    previewState: { stage: 'available', latestVersion: '9.9.0', mode: 'dev' },
    dismissedUpdateVersion: '9.9.0'
  });
  assert.equal(preview.visible, true);
  assert.equal(preview.isPreview, true);
  assert.equal(preview.version, '9.9.0');
});

test('PrefsStore defaults updateCueSound to true and persists mute + dismissedUpdateVersion cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neko-update-cue-prefs-'));
  try {
    const store = new PrefsStore({
      configDir: path.join(tmpDir, 'desktop'),
      pluginDir: path.join(tmpDir, 'plugin-missing')
    });
    const init = store.load();
    assert.equal(init.updateCueSound, true);
    assert.equal(init.dismissedUpdateVersion, '');

    const saved = store.save({ updateCueSound: false, dismissedUpdateVersion: ' v0.4.0 ' });
    assert.equal(saved.updateCueSound, false);
    assert.equal(saved.dismissedUpdateVersion, '0.4.0');

    const reloaded = new PrefsStore({
      configDir: path.join(tmpDir, 'desktop'),
      pluginDir: path.join(tmpDir, 'plugin-missing')
    }).load();
    assert.equal(reloaded.updateCueSound, false);
    assert.equal(reloaded.dismissedUpdateVersion, '0.4.0');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
