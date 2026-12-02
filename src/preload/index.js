'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function onChannel(channel, listener) {
  if (typeof listener !== 'function') return () => {};
  const wrapped = (_event, payload) => listener(payload);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

contextBridge.exposeInMainWorld('nekoDesktop', {
  getBoot: () => ipcRenderer.invoke('neko:get-boot'),
  refreshNow: () => ipcRenderer.invoke('neko:refresh-now'),
  savePrefs: (patch) => ipcRenderer.invoke('neko:save-prefs', patch),
  previewSize: (size) => ipcRenderer.send('neko:preview-size', size),
  previewOpacity: (opacity) => ipcRenderer.send('neko:preview-opacity', opacity),

  // App updates & global quota reset monitor
  checkUpdate: () => ipcRenderer.invoke('neko:check-update'),
  downloadUpdate: () => ipcRenderer.invoke('neko:download-update'),
  installUpdate: () => ipcRenderer.invoke('neko:install-update'),
  openReleasePage: () => ipcRenderer.invoke('neko:open-release-page'),
  updateCueClick: () => ipcRenderer.invoke('neko:update-cue-click'),
  updateCueDismiss: () => ipcRenderer.invoke('neko:update-cue-dismiss'),
  previewUpdateCue: (action) => ipcRenderer.invoke('neko:preview-update-cue', action || ''),
  refreshGlobalReset: () => ipcRenderer.invoke('neko:refresh-global-reset'),
  dismissResetAlert: () => ipcRenderer.invoke('neko:dismiss-reset-alert'),
  openResetUrl: (url) => ipcRenderer.invoke('neko:open-reset-url', url || ''),

  // Pet drag & clicks
  petDragStart: () => ipcRenderer.send('neko:pet-drag-start'),
  petDragMove: () => ipcRenderer.send('neko:pet-drag-move'),
  petDragEnd: () => ipcRenderer.send('neko:pet-drag-end'),
  petLeftClick: () => ipcRenderer.invoke('neko:pet-left-click'),
  petRightClick: () => ipcRenderer.invoke('neko:pet-right-click'),

  // Bubble interactions
  bubbleClick: () => ipcRenderer.invoke('neko:bubble-click'),
  bubbleClose: () => ipcRenderer.invoke('neko:bubble-close'),
  bubbleHover: (hovered) => ipcRenderer.send('neko:bubble-hover', Boolean(hovered)),

  // Panel & Observer interactions
  setPanelMode: (mode) => ipcRenderer.invoke('neko:set-panel-mode', mode),
  closePanel: () => ipcRenderer.invoke('neko:close-panel'),
  openObserver: (convId) => ipcRenderer.invoke('neko:open-observer', convId || ''),
  getBreakdown: (convId) => ipcRenderer.invoke('neko:get-breakdown', convId || ''),
  pinConversation: (convId) => ipcRenderer.invoke('neko:pin-conversation', convId || ''),
  focusAntigravity: () => ipcRenderer.invoke('neko:focus-antigravity'),

  // Custom media & sound preview
  pickAudio: () => ipcRenderer.invoke('neko:pick-audio'),
  pickFrame: (frameKey) => ipcRenderer.invoke('neko:pick-frame', frameKey),
  resetFrames: (frameKey) => ipcRenderer.invoke('neko:reset-frames', frameKey || ''),
  testSound: (kind) => ipcRenderer.send('neko:test-sound', kind || 'poke'),

  // Event subscriptions
  onState: (fn) => onChannel('neko:state', fn),
  onUpdateState: (fn) => onChannel('neko:update-state', fn),
  onPrefs: (fn) => onChannel('neko:prefs', fn),
  onAssets: (fn) => onChannel('neko:assets', fn),
  onOrientation: (fn) => onChannel('neko:orientation', fn),
  onSoundCue: (fn) => onChannel('neko:sound-cue', fn),
  onPetEffect: (fn) => onChannel('neko:pet-effect', fn),
  onObserverTarget: (fn) => onChannel('neko:observer-target', fn)
});
