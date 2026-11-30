(function () {
  const api = window.nekoDesktop;
  const root = document.getElementById('pet-root');
  const avatarBtn = document.getElementById('avatar-btn');
  const badgeEl = document.getElementById('status-badge');
  const frameEls = Array.from(document.querySelectorAll('.gn-frame'));

  const PAT_CURSOR_SVG = encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 28 28"><path d="M12.5 4.2c-.9 0-1.6.7-1.6 1.6v6.7l-.9-.9c-.7-.7-1.8-.7-2.4 0-.7.7-.6 1.8.1 2.4l4.1 4.2c1.1 1.1 2.5 1.8 4.1 1.8h2.6c2.7 0 4.9-2.2 4.9-4.9V9.8c0-.8-.7-1.5-1.5-1.5s-1.5.7-1.5 1.5v1.6h-.5V7.1c0-.8-.7-1.5-1.5-1.5s-1.5.7-1.5 1.5v3.6h-.5V5.8c0-.9-.7-1.6-1.6-1.6s-1.6.7-1.6 1.6v4.9h-.5V5.8c0-.9-.7-1.6-1.6-1.6z" fill="#fff" stroke="#3b2d5e" stroke-width="1.5" stroke-linejoin="round"/></svg>`
  );
  avatarBtn.style.cursor = `url("data:image/svg+xml,${PAT_CURSOR_SVG}") 13 9, pointer`;

  const audio = new window.NekoAudioEngine();
  let curPrefs = { size: 112, opacity: 1 };
  let curAssets = { frames: {}, defaultFrames: {} };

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
    if (state.orientation) applyOrientation(state.orientation);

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
    api.petDragStart();
  });

  avatarBtn.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.screenX - drag.sx;
    const dy = e.screenY - drag.sy;
    if (!drag.moved && dx * dx + dy * dy >= 81) {
      drag.moved = true;
      avatarBtn.classList.remove('is-pressed');
      root.classList.add('is-dragging');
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
    api.petDragEnd();
  }

  avatarBtn.addEventListener('pointerup', (e) => { void finishPointer(e, false); });
  avatarBtn.addEventListener('pointercancel', (e) => { void finishPointer(e, true); });

  api.onPrefs(applyPrefs);
  api.onAssets(applyAssets);
  api.onOrientation(applyOrientation);
  api.onState(applyState);

  api.onSoundCue((cue) => {
    if (!cue) return;
    if (cue.kind === 'review-alert') audio.playReviewAlert();
    else if (cue.kind === 'completion') audio.playCompletion();
    else if (cue.kind === 'poke') audio.playRelease(false);
  });

  api.onPetEffect((eff) => {
    if (eff && eff.kind === 'alert-particles') {
      spawnParticles(window.innerWidth * 0.5, window.innerHeight * 0.38, true);
    }
  });

  api.getBoot().then((boot) => {
    if (!boot || !boot.ok) return;
    applyPrefs(boot.prefs);
    applyAssets(boot.assets);
    applyState(boot.state);
  });
})();
