(function () {
  const api = window.nekoDesktop;
  const root = document.getElementById('pet-root');
  const avatarBtn = document.getElementById('avatar-btn');
  const badgeEl = document.getElementById('status-badge');
  const updateCueEl = document.getElementById('update-cue');
  const updateCueArc = document.getElementById('update-cue-arc');
  const frameEls = Array.from(document.querySelectorAll('.gn-frame'));
  const RING_CIRCUMFERENCE = 2 * Math.PI * 13.5;

  const PAT_CURSOR_SVG = encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 28 28"><path d="M12.5 4.2c-.9 0-1.6.7-1.6 1.6v6.7l-.9-.9c-.7-.7-1.8-.7-2.4 0-.7.7-.6 1.8.1 2.4l4.1 4.2c1.1 1.1 2.5 1.8 4.1 1.8h2.6c2.7 0 4.9-2.2 4.9-4.9V9.8c0-.8-.7-1.5-1.5-1.5s-1.5.7-1.5 1.5v1.6h-.5V7.1c0-.8-.7-1.5-1.5-1.5s-1.5.7-1.5 1.5v3.6h-.5V5.8c0-.9-.7-1.6-1.6-1.6s-1.6.7-1.6 1.6v4.9h-.5V5.8c0-.9-.7-1.6-1.6-1.6z" fill="#fff" stroke="#3b2d5e" stroke-width="1.5" stroke-linejoin="round"/></svg>`
  );
  avatarBtn.style.cursor = `url("data:image/svg+xml,${PAT_CURSOR_SVG}") 13 9, pointer`;

  const audio = new window.NekoAudioEngine();
  let curPrefs = { size: 112, opacity: 1 };
  let curAssets = { frames: {}, defaultFrames: {} };
  let lastCueKey = '';
  let popClearTimer = null;

  function applyMetrics(metrics) {
    if (!metrics || typeof metrics !== 'object') return;
    if (Number.isFinite(Number(metrics.padInnerX))) {
      root.style.setProperty('--gn-pad-x', `${Math.round(Number(metrics.padInnerX))}px`);
    }
    if (Number.isFinite(Number(metrics.padBadgeY))) {
      root.style.setProperty('--gn-pad-y', `${Math.round(Number(metrics.padBadgeY))}px`);
    }
    if (Number.isFinite(Number(metrics.cueSize))) {
      root.style.setProperty('--gn-cue-size', `${Math.round(Number(metrics.cueSize))}px`);
    }
  }

  function triggerUpdateCuePop() {
    if (!updateCueEl || !updateCueEl.classList.contains('is-visible')) return;
    updateCueEl.classList.remove('is-pop');
    void updateCueEl.offsetWidth;
    updateCueEl.classList.add('is-pop');
    if (popClearTimer) clearTimeout(popClearTimer);
    popClearTimer = setTimeout(() => {
      popClearTimer = null;
      updateCueEl.classList.remove('is-pop');
    }, 640);
  }

  function formatQueuedHint(nextCue) {
    if (!nextCue) return '';
    if (nextCue.category === 'reset') {
      return nextCue.resetKind === 'reset_scheduled'
        ? '（队列中另有官方重置预告）'
        : '（队列中另有官方全局重置）';
    }
    const nv = nextCue.version ? ` v${nextCue.version}` : '';
    if (nextCue.stage === 'downloaded') return `（队列中另有${nv || '新版本'}待安装）`;
    return `（队列中另有新版本${nv}）`;
  }

  function applyUpdateCue(cue) {
    if (!updateCueEl) return;
    if (!cue || !cue.visible) {
      lastCueKey = '';
      updateCueEl.hidden = true;
      updateCueEl.classList.remove('is-visible', 'is-pop');
      updateCueEl.removeAttribute('data-stage');
      updateCueEl.removeAttribute('data-category');
      updateCueEl.removeAttribute('data-has-queue');
      updateCueEl.removeAttribute('data-next-stage');
      return;
    }

    const stage = cue.stage || 'available';
    const category = cue.category || (stage.startsWith('reset_') ? 'reset' : 'update');
    const ver = cue.version ? `v${cue.version}` : '新版本';
    const suffix = cue.isPreview ? '（预览）' : '';
    const queueHint = cue.queuedCount > 0 ? formatQueuedHint(cue.nextCue) : '';
    let tip = `发现新版本 ${ver}！${queueHint} 左键查看更新 · 右键暂时忽略${suffix}`;
    if (stage === 'reset_completed') {
      const head = cue.resetSummary || '官方已确认全局重置';
      tip = `✨ ${head}！${queueHint} 左键查看额度并刷新 · 右键跳过${suffix}`;
    } else if (stage === 'reset_scheduled') {
      const head = cue.resetSummary || '官方预告全局重置';
      tip = `📢 ${head}！${queueHint} 左键查看详情 · 右键跳过${suffix}`;
    } else if (stage === 'downloading') {
      tip = `正在下载 ${ver} (${Math.round(Number(cue.percent) || 0)}%)${queueHint} · 左键查看进度${suffix}`;
    } else if (stage === 'downloaded') {
      tip = `${ver} 已下载就绪！${queueHint} 左键前往安装并重启 · 右键收起${suffix}`;
    }

    updateCueEl.hidden = false;
    updateCueEl.setAttribute('data-stage', stage);
    updateCueEl.setAttribute('data-category', category);
    updateCueEl.setAttribute('data-has-queue', cue.queuedCount > 0 ? 'true' : 'false');
    if (cue.nextCue && cue.nextCue.stage) {
      updateCueEl.setAttribute('data-next-stage', cue.nextCue.stage);
    } else {
      updateCueEl.removeAttribute('data-next-stage');
    }
    updateCueEl.setAttribute('title', tip);
    updateCueEl.setAttribute('aria-label', tip);
    updateCueEl.classList.add('is-visible');

    if (updateCueArc) {
      const pct = Math.max(0, Math.min(100, Number(cue.percent) || 0));
      const offset = RING_CIRCUMFERENCE * (1 - pct / 100);
      updateCueArc.style.strokeDasharray = RING_CIRCUMFERENCE.toFixed(2);
      updateCueArc.style.strokeDashoffset = offset.toFixed(2);
    }

    const key = `${cue.isPreview ? 'preview:' : ''}${category}:${stage}:${cue.resetId || cue.version || ''}`;
    if (key !== lastCueKey) {
      lastCueKey = key;
      if (stage === 'available' || stage === 'downloaded' || stage === 'reset_completed' || stage === 'reset_scheduled') {
        triggerUpdateCuePop();
      }
    }
  }

  function applyPrefs(prefs) {
    if (!prefs) return;
    curPrefs = { ...curPrefs, ...prefs };
    const sz = Math.max(64, Math.min(200, Number(curPrefs.size) || 112));
    root.style.setProperty('--gn-size', `${sz}px`);
    root.style.opacity = String(Math.max(0.35, Math.min(1, Number(curPrefs.opacity) ?? 1)));
    audio.updateConfig({ prefs: curPrefs });
  }

  function applyAssets(assets) {
    if (!assets) return;
    curAssets = assets;
    const frames = assets.frames || {};
    const defs = assets.defaultFrames || {};
    for (const img of frameEls) {
      const k = img.getAttribute('data-frame');
      const src = frames[k] || frames.idle || defs[k] || defs.idle || '';
      if (src && img.getAttribute('src') !== src) {
        img.setAttribute('src', src);
      }
    }
    audio.updateConfig({
      soundsB64: assets.sounds || {},
      customAudio: assets.customAudio || null
    });
  }

  function applyOrientation(ori) {
    if (!ori) return;
    root.classList.toggle('is-left', Boolean(ori.isLeft));
    root.classList.toggle('is-top', Boolean(ori.isTop));
    if (ori.metrics) applyMetrics(ori.metrics);
  }

  function applyState(state) {
    if (!state) return;
    const pose = state.pose || 'idle';
    if (root.getAttribute('data-pose') !== pose) {
      root.setAttribute('data-pose', pose);
      for (const img of frameEls) {
        img.classList.toggle('is-active', img.getAttribute('data-frame') === pose);
      }
    }
    if (state.petMetrics) applyMetrics(state.petMetrics);
    if (state.orientation) applyOrientation(state.orientation);
    if (Object.prototype.hasOwnProperty.call(state, 'updateCue')) {
      applyUpdateCue(state.updateCue);
    }

    const badge = state.snapshot && state.snapshot.badge;
    if (badge && badge.text) {
      badgeEl.className = `gn-status-badge is-visible ${badge.kind === 'wait' ? 'is-wait' : 'is-running'}`;
      badgeEl.innerHTML = `<span class="gn-badge-dot"></span><span>${badge.text}</span>`;
    } else {
      badgeEl.className = 'gn-status-badge';
      badgeEl.innerHTML = '';
    }
  }

  function spawnParticles(clientX, clientY, isCombo) {
    const glyphs = isCombo ? ['✦', '♥', '✨', '♪', '★'] : ['><', '✦', '♥'];
    const colors = ['#a78bfa', '#f472b6', '#60a5fa', '#fbbf24'];
    const count = isCombo ? 5 : 3;
    for (let i = 0; i < count; i++) {
      const el = document.createElement('span');
      el.className = 'gn-particle';
      el.textContent = glyphs[(i + Math.floor(Math.random() * glyphs.length)) % glyphs.length];
      el.style.color = colors[(i + Math.floor(Math.random() * colors.length)) % colors.length];
      el.style.left = `${Math.round(Math.max(18, Math.min(window.innerWidth - 18, clientX + (Math.random() - 0.5) * 34)))}px`;
      el.style.top = `${Math.round(Math.max(24, Math.min(window.innerHeight - 16, clientY - 8 + (Math.random() - 0.5) * 18)))}px`;
      document.body.appendChild(el);
      setTimeout(() => {
        try { el.remove(); } catch {}
      }, 920);
    }
  }

  // Pointer drag + left-click poke + right-click panel
  let drag = null;

  avatarBtn.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    void api.petRightClick();
  });

  avatarBtn.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    drag = {
      id: e.pointerId,
      sx: e.screenX,
      sy: e.screenY,
      cx: e.clientX,
      cy: e.clientY,
      moved: false,
      t: Date.now()
    };
    avatarBtn.classList.add('is-pressed');
    try { avatarBtn.setPointerCapture(e.pointerId); } catch {}
    audio.playPress();
  });

  avatarBtn.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.screenX - drag.sx;
    const dy = e.screenY - drag.sy;
    if (!drag.moved && dx * dx + dy * dy >= 81) {
      drag.moved = true;
      avatarBtn.classList.remove('is-pressed');
      root.classList.add('is-dragging');
      api.petDragStart();
    }
    if (!drag.moved) return;
    api.petDragMove();
  });

  async function finishPointer(e, canceled) {
    if (!drag || e.pointerId !== drag.id) return;
    const cur = drag;
    drag = null;
    avatarBtn.classList.remove('is-pressed');
    root.classList.remove('is-dragging');
    try { avatarBtn.releasePointerCapture(e.pointerId); } catch {}
    if (canceled) {
      if (cur.moved) api.petDragEnd();
      return;
    }

    if (!cur.moved && Date.now() - cur.t < 750) {
      const res = await api.petLeftClick();
      const isCombo = Boolean(res && res.isCombo);
      audio.playRelease(isCombo);
      spawnParticles(cur.cx || window.innerWidth * 0.5, cur.cy || window.innerHeight * 0.45, isCombo);
      return;
    }
    if (cur.moved) api.petDragEnd();
  }

  avatarBtn.addEventListener('pointerup', (e) => { void finishPointer(e, false); });
  avatarBtn.addEventListener('pointercancel', (e) => { void finishPointer(e, true); });

  if (updateCueEl) {
    updateCueEl.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    updateCueEl.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      void api.updateCueClick();
    });
    updateCueEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      void api.updateCueDismiss();
    });
  }

  api.onPrefs(applyPrefs);
  api.onAssets(applyAssets);
  api.onOrientation(applyOrientation);
  api.onState(applyState);

  api.onSoundCue((cue) => {
    if (!cue) return;
    if (cue.kind === 'review-alert') audio.playReviewAlert();
    else if (cue.kind === 'completion') audio.playCompletion();
    else if (cue.kind === 'update-alert') audio.playUpdateAlert();
    else if (cue.kind === 'poke') audio.playRelease(false);
  });

  api.onPetEffect((eff) => {
    if (!eff) return;
    if (eff.kind === 'alert-particles') {
      spawnParticles(window.innerWidth * 0.5, window.innerHeight * 0.38, true);
    } else if (eff.kind === 'update-pop') {
      triggerUpdateCuePop();
      if (updateCueEl && updateCueEl.classList.contains('is-visible')) {
        const r = updateCueEl.getBoundingClientRect();
        spawnParticles(r.left + r.width * 0.5, r.top + r.height * 0.4, false);
      }
    }
  });

  api.getBoot().then((boot) => {
    if (!boot || !boot.ok) return;
    applyPrefs(boot.prefs);
    applyAssets(boot.assets);
    applyState(boot.state);
  });
})();
