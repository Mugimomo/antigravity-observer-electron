'use strict';

const path = require('node:path');
const { BrowserWindow, screen } = require('electron');
const { computePetWindowDims, computePetBoundsForWorkArea } = require('./update-cue');

const TOPMOST_LEVEL = 'screen-saver';

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

class WindowManager {
  constructor(options = {}) {
    this.preloadPath = options.preloadPath;
    this.rendererRoot = options.rendererRoot;
    this.iconPath = options.iconPath || undefined;
    this.onAnchorChanged = options.onAnchorChanged || (() => {});
    this.onPanelClosed = options.onPanelClosed || (() => {});
    this.onPetReady = options.onPetReady || (() => {});
    this.onBubbleReady = options.onBubbleReady || (() => {});
    this.onPanelReady = options.onPanelReady || (() => {});
    this.onObserverReady = options.onObserverReady || (() => {});

    this.petWindow = null;
    this.bubbleWindow = null;
    this.panelWindow = null;
    this.observerWindow = null;

    this.dragState = null;
    this.suppressPanelBlur = false;
    this.lastPanelBlurHideAt = 0;
    this.isQuitting = false;
    this.orientation = { isLeft: false, isTop: false };
    this.currentSize = 112;
    this.currentBubbleScale = 1;
    this.hasUpdateCue = false;
    this.appliedUpdateCue = false;
    this.bubblePassthrough = null;
    this.isFullscreenHidden = false;
  }

  _resolveDisplay(displayId) {
    const displays = screen.getAllDisplays();
    if (displayId !== null && displayId !== undefined) {
      const hit = displays.find((d) => d.id === Number(displayId));
      if (hit) return hit;
    }
    return screen.getPrimaryDisplay();
  }

  _getPetWindowDims(petSize, hasUpdateCue = this.appliedUpdateCue) {
    return computePetWindowDims(petSize, hasUpdateCue);
  }

  getPetMetrics() {
    return this._getPetWindowDims(this.currentSize, this.appliedUpdateCue);
  }

  _getBubbleWindowDims(bubbleScale) {
    const sc = clamp(Number(bubbleScale) || 1, 0.65, 1.6);
    return {
      width: Math.round(236 * sc) + 18,
      height: Math.round(160 * sc) + 13
    };
  }

  _computePetBoundsFromAnchor(anchor, petSize, hasUpdateCue = this.appliedUpdateCue) {
    const disp = this._resolveDisplay(anchor && anchor.displayId);
    const { bounds, orientation } = computePetBoundsForWorkArea(
      anchor,
      petSize,
      disp.workArea,
      hasUpdateCue
    );
    return { bounds, orientation, display: disp };
  }

  _computeOrientation(bounds, workArea) {
    const cx = bounds.x + bounds.width / 2;
    const cy = bounds.y + bounds.height / 2;
    return {
      isLeft: cx < workArea.x + workArea.width * 0.5,
      isTop: cy < workArea.y + workArea.height * 0.42
    };
  }

  _computeAnchorFromBounds(bounds) {
    const disp = screen.getDisplayMatching(bounds);
    const wa = disp.workArea;
    const leftDist = Math.max(0, bounds.x - wa.x);
    const rightDist = Math.max(0, (wa.x + wa.width) - (bounds.x + bounds.width));
    const topDist = Math.max(0, bounds.y - wa.y);
    const bottomDist = Math.max(0, (wa.y + wa.height) - (bounds.y + bounds.height));
    return {
      v: 2,
      displayId: disp.id,
      hAnchor: leftDist <= rightDist ? 'left' : 'right',
      hDist: Math.round(Math.min(leftDist, rightDist)),
      vAnchor: topDist <= bottomDist ? 'top' : 'bottom',
      vDist: Math.round(Math.min(topDist, bottomDist))
    };
  }

  createPetWindow(prefs) {
    if (this.petWindow && !this.petWindow.isDestroyed()) return this.petWindow;
    this.currentSize = prefs.size || 112;
    this.currentBubbleScale = prefs.bubbleScale || 1;
    this.appliedUpdateCue = this.hasUpdateCue;
    const { bounds, orientation } = this._computePetBoundsFromAnchor(prefs.anchor, this.currentSize, this.appliedUpdateCue);
    this.orientation = orientation;

    const win = new BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      thickFrame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      autoHideMenuBar: true,
      icon: this.iconPath,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false
      }
    });

    win.setAlwaysOnTop(true, TOPMOST_LEVEL);
    win.on('close', (e) => {
      if (!this.isQuitting) {
        e.preventDefault();
        win.hide();
      }
    });
    win.webContents.once('did-finish-load', () => {
      this.onPetReady();
      if (prefs.enabled !== false && !this.isFullscreenHidden) {
        win.showInactive();
        win.setAlwaysOnTop(true, TOPMOST_LEVEL);
      }
    });

    win.loadFile(path.join(this.rendererRoot, 'pet', 'index.html'));
    this.petWindow = win;
    return win;
  }

  createBubbleWindow(prefs) {
    if (this.bubbleWindow && !this.bubbleWindow.isDestroyed()) return this.bubbleWindow;
    this.currentBubbleScale = prefs.bubbleScale || 1;
    const dims = this._getBubbleWindowDims(this.currentBubbleScale);

    const win = new BrowserWindow({
      width: dims.width,
      height: dims.height,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      thickFrame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      autoHideMenuBar: true,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        backgroundThrottling: false
      }
    });

    win.setAlwaysOnTop(true, TOPMOST_LEVEL);
    win.on('close', (e) => {
      if (!this.isQuitting) {
        e.preventDefault();
        win.hide();
      }
    });
    win.webContents.once('did-finish-load', () => {
      this.onBubbleReady();
    });

    win.loadFile(path.join(this.rendererRoot, 'bubble', 'index.html'));
    this.bubbleWindow = win;
    return win;
  }

  createPanelWindow() {
    if (this.panelWindow && !this.panelWindow.isDestroyed()) return this.panelWindow;
    const win = new BrowserWindow({
      width: 372,
      height: 596,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      thickFrame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      autoHideMenuBar: true,
      icon: this.iconPath,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });

    win.setAlwaysOnTop(true, TOPMOST_LEVEL);
    win.on('blur', () => {
      if (this.suppressPanelBlur) return;
      if (win.isVisible()) {
        this.lastPanelBlurHideAt = Date.now();
        win.hide();
        this.onPanelClosed();
      }
    });
    win.on('close', (e) => {
      if (!this.isQuitting) {
        e.preventDefault();
        win.hide();
        this.onPanelClosed();
      }
    });
    win.webContents.once('did-finish-load', () => {
      this.onPanelReady();
    });

    win.loadFile(path.join(this.rendererRoot, 'panel', 'index.html'));
    this.panelWindow = win;
    return win;
  }

  openObserverWindow() {
    if (this.observerWindow && !this.observerWindow.isDestroyed()) {
      if (this.observerWindow.isMinimized()) this.observerWindow.restore();
      this.observerWindow.show();
      this.observerWindow.focus();
      return this.observerWindow;
    }

    const win = new BrowserWindow({
      width: 840,
      height: 680,
      minWidth: 640,
      minHeight: 480,
      show: false,
      title: '反重力上下文观察窗口 · Antigravity Neko',
      backgroundColor: '#10131e',
      autoHideMenuBar: true,
      icon: this.iconPath,
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });

    win.once('ready-to-show', () => {
      win.show();
      win.focus();
    });
    win.on('closed', () => {
      this.observerWindow = null;
    });
    win.webContents.once('did-finish-load', () => {
      this.onObserverReady();
    });

    win.loadFile(path.join(this.rendererRoot, 'observer', 'index.html'));
    this.observerWindow = win;
    return win;
  }

  applyPetPrefs(prefs) {
    this.currentSize = prefs.size || 112;
    this.currentBubbleScale = prefs.bubbleScale || 1;
    if (!this.petWindow || this.petWindow.isDestroyed()) return;
    if (!this.dragState) this.appliedUpdateCue = this.hasUpdateCue;

    const { bounds, orientation } = this._computePetBoundsFromAnchor(prefs.anchor, this.currentSize, this.appliedUpdateCue);
    this.orientation = orientation;
    this.petWindow.setBounds(bounds);
    this.repositionBubbleWindow();
    if (this.panelWindow && !this.panelWindow.isDestroyed() && this.panelWindow.isVisible()) {
      this.positionPanelWindow();
    }
    this._broadcastOrientation();
  }

  setPetSizeLive(size, anchor) {
    this.currentSize = clamp(Math.round(Number(size) || 112), 64, 200);
    if (!this.petWindow || this.petWindow.isDestroyed()) return;
    if (!this.dragState) this.appliedUpdateCue = this.hasUpdateCue;
    const { bounds, orientation } = this._computePetBoundsFromAnchor(anchor, this.currentSize, this.appliedUpdateCue);
    this.orientation = orientation;
    this.petWindow.setBounds(bounds);
    this.repositionBubbleWindow();
    this._broadcastOrientation();
  }

  setPetUpdateCue(visible, anchor) {
    const next = Boolean(visible);
    this.hasUpdateCue = next;
    if (!this.petWindow || this.petWindow.isDestroyed()) {
      this.appliedUpdateCue = next;
      return true;
    }
    // Defer window resize while actively dragging; keep appliedUpdateCue in sync with actual bounds
    if (this.dragState) return false;
    if (this.appliedUpdateCue === next) return false;
    this.appliedUpdateCue = next;
    const { bounds, orientation } = this._computePetBoundsFromAnchor(anchor, this.currentSize, this.appliedUpdateCue);
    this.orientation = orientation;
    this.petWindow.setBounds(bounds);
    this.repositionBubbleWindow();
    if (this.panelWindow && !this.panelWindow.isDestroyed() && this.panelWindow.isVisible()) {
      this.positionPanelWindow();
    }
    this._broadcastOrientation();
    return true;
  }

  startPetDrag() {
    if (!this.petWindow || this.petWindow.isDestroyed()) return;
    this.dragState = {
      cursorStart: screen.getCursorScreenPoint(),
      winStart: this.petWindow.getBounds()
    };
  }

  movePetDrag() {
    if (!this.dragState || !this.petWindow || this.petWindow.isDestroyed()) return;
    const cur = screen.getCursorScreenPoint();
    const rawX = this.dragState.winStart.x + (cur.x - this.dragState.cursorStart.x);
    const rawY = this.dragState.winStart.y + (cur.y - this.dragState.cursorStart.y);
    const w = this.dragState.winStart.width;
    const h = this.dragState.winStart.height;
    const disp = screen.getDisplayNearestPoint({ x: Math.round(rawX + w / 2), y: Math.round(rawY + h / 2) });
    const wa = disp.workArea;
    const x = Math.round(clamp(rawX, wa.x, wa.x + wa.width - w));
    const y = Math.round(clamp(rawY, wa.y, wa.y + wa.height - h));
    this.petWindow.setBounds({ x, y, width: w, height: h });
    this.orientation = this._computeOrientation({ x, y, width: w, height: h }, wa);
    this.repositionBubbleWindow();
    this._broadcastOrientation();
  }

  endPetDrag() {
    if (!this.dragState || !this.petWindow || this.petWindow.isDestroyed()) {
      this.dragState = null;
      return null;
    }
    this.dragState = null;
    const b = this.petWindow.getBounds();
    const disp = screen.getDisplayMatching(b);
    const wa = disp.workArea;
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;

    let targetX = b.x;
    let targetY = b.y;
    if (cx < wa.x + wa.width * 0.25) targetX = wa.x;
    else if (cx > wa.x + wa.width * 0.75) targetX = wa.x + wa.width - b.width;

    if (cy < wa.y + wa.height * 0.25) targetY = wa.y;
    else if (cy > wa.y + wa.height * 0.75) targetY = wa.y + wa.height - b.height;

    const snapped = {
      x: Math.round(clamp(targetX, wa.x, wa.x + wa.width - b.width)),
      y: Math.round(clamp(targetY, wa.y, wa.y + wa.height - b.height)),
      width: b.width,
      height: b.height
    };
    const anchor = this._computeAnchorFromBounds(snapped);
    this.appliedUpdateCue = this.hasUpdateCue;
    const { bounds: finalBounds, orientation: finalOri } = this._computePetBoundsFromAnchor(anchor, this.currentSize, this.appliedUpdateCue);
    this.petWindow.setBounds(finalBounds);
    this.orientation = finalOri;
    this.repositionBubbleWindow();
    this._broadcastOrientation();

    this.onAnchorChanged(anchor);
    return anchor;
  }

  repositionBubbleWindow() {
    if (!this.bubbleWindow || this.bubbleWindow.isDestroyed()) return;
    if (!this.petWindow || this.petWindow.isDestroyed()) return;
    const pet = this.petWindow.getBounds();
    const disp = screen.getDisplayMatching(pet);
    const wa = disp.workArea;
    const petDims = this._getPetWindowDims(this.currentSize, this.appliedUpdateCue);
    const dims = this._getBubbleWindowDims(this.currentBubbleScale);
    const ori = this._computeOrientation(pet, wa);
    this.orientation = ori;

    const sc = clamp(Number(this.currentBubbleScale) || 1, 0.65, 1.6);
    const topOverlap = petDims.padBadgeY + Math.round(this.currentSize * 0.11) - Math.round(9 * sc);
    const bottomOverlap = petDims.padBadgeY + Math.round(4 * sc);

    const rawX = ori.isLeft
      ? pet.x + 2
      : (pet.x + pet.width) - dims.width - 2;
    const rawY = ori.isTop
      ? pet.y + pet.height - bottomOverlap
      : pet.y - dims.height + topOverlap;

    const x = Math.round(clamp(rawX, wa.x + 4, wa.x + wa.width - dims.width - 4));
    const y = Math.round(clamp(rawY, wa.y + 4, wa.y + wa.height - dims.height - 4));
    const cur = this.bubbleWindow.getBounds();
    if (cur.x !== x || cur.y !== y || cur.width !== dims.width || cur.height !== dims.height) {
      this.bubbleWindow.setBounds({ x, y, width: dims.width, height: dims.height });
    }
  }

  setBubbleVisible(visible, { passthrough = false } = {}) {
    if (!this.bubbleWindow || this.bubbleWindow.isDestroyed()) return;
    if (!visible) {
      if (this.bubbleWindow.isVisible()) this.bubbleWindow.hide();
      return;
    }
    const wasVisible = this.bubbleWindow.isVisible();
    const nextPassthrough = Boolean(passthrough);
    if (!wasVisible) {
      this.repositionBubbleWindow();
    }
    if (this.bubblePassthrough !== nextPassthrough) {
      this.bubblePassthrough = nextPassthrough;
      this.bubbleWindow.setIgnoreMouseEvents(nextPassthrough);
    }
    if (!wasVisible) {
      this.bubbleWindow.showInactive();
      this.bubbleWindow.setAlwaysOnTop(true, TOPMOST_LEVEL);
    }
  }

  positionPanelWindow(preferredHeight = 596) {
    if (!this.panelWindow || this.panelWindow.isDestroyed()) return;
    const pet = (this.petWindow && !this.petWindow.isDestroyed())
      ? this.petWindow.getBounds()
      : null;
    const disp = pet ? screen.getDisplayMatching(pet) : screen.getPrimaryDisplay();
    const wa = disp.workArea;
    const width = 372;
    const height = Math.min(preferredHeight, Math.max(380, wa.height - 40));

    let rawX = wa.x + wa.width - width - 16;
    let rawY = wa.y + wa.height - height - 16;
    if (pet) {
      const ori = this._computeOrientation(pet, wa);
      rawX = ori.isLeft ? pet.x + 6 : (pet.x + pet.width - width - 6);
      rawY = ori.isTop ? (pet.y + pet.height + 8) : (pet.y - height - 6);
      // If vertical space near pet is tight, place horizontally beside pet
      if (rawY < wa.y + 8 || rawY + height > wa.y + wa.height - 8) {
        rawY = clamp(pet.y + pet.height - height, wa.y + 12, wa.y + wa.height - height - 12);
        rawX = ori.isLeft ? (pet.x + pet.width + 8) : (pet.x - width - 8);
      }
    }

    const x = Math.round(clamp(rawX, wa.x + 8, wa.x + wa.width - width - 8));
    const y = Math.round(clamp(rawY, wa.y + 8, wa.y + wa.height - height - 8));
    this.panelWindow.setBounds({ x, y, width, height });
  }

  showPanelWindow() {
    const win = this.createPanelWindow();
    this.positionPanelWindow();
    win.setAlwaysOnTop(true, TOPMOST_LEVEL);
    if (!win.isVisible()) {
      win.setOpacity(0);
      win.show();
      win.focus();
      setTimeout(() => {
        if (win && !win.isDestroyed() && win.isVisible()) {
          win.setOpacity(1);
        }
      }, 18);
    } else {
      win.focus();
    }
  }

  hidePanelWindow() {
    if (this.panelWindow && !this.panelWindow.isDestroyed() && this.panelWindow.isVisible()) {
      this.panelWindow.hide();
    }
  }

  setPetVisible(visible) {
    if (!this.petWindow || this.petWindow.isDestroyed()) return;
    if (visible) {
      if (!this.petWindow.isVisible()) {
        this.petWindow.showInactive();
        this.petWindow.setAlwaysOnTop(true, TOPMOST_LEVEL);
      }
    } else {
      if (this.petWindow.isVisible()) this.petWindow.hide();
      this.setBubbleVisible(false);
    }
  }

  _broadcastOrientation() {
    this.sendToPet('neko:orientation', { ...this.orientation, metrics: this.getPetMetrics() });
    this.sendToBubble('neko:orientation', this.orientation);
  }

  sendToPet(channel, payload) {
    if (this.petWindow && !this.petWindow.isDestroyed() && !this.petWindow.webContents.isDestroyed()) {
      this.petWindow.webContents.send(channel, payload);
    }
  }

  sendToBubble(channel, payload) {
    if (this.bubbleWindow && !this.bubbleWindow.isDestroyed() && !this.bubbleWindow.webContents.isDestroyed()) {
      this.bubbleWindow.webContents.send(channel, payload);
    }
  }

  sendToPanel(channel, payload) {
    if (this.panelWindow && !this.panelWindow.isDestroyed() && !this.panelWindow.webContents.isDestroyed()) {
      this.panelWindow.webContents.send(channel, payload);
    }
  }

  sendToObserver(channel, payload) {
    if (this.observerWindow && !this.observerWindow.isDestroyed() && !this.observerWindow.webContents.isDestroyed()) {
      this.observerWindow.webContents.send(channel, payload);
    }
  }

  broadcastAll(channel, payload) {
    this.sendToPet(channel, payload);
    this.sendToBubble(channel, payload);
    this.sendToPanel(channel, payload);
    this.sendToObserver(channel, payload);
  }

  destroyAll() {
    this.isQuitting = true;
    for (const w of [this.bubbleWindow, this.panelWindow, this.observerWindow, this.petWindow]) {
      if (w && !w.isDestroyed()) {
        try { w.destroy(); } catch {}
      }
    }
  }
}

module.exports = {
  WindowManager
};
