(function () {
  const api = window.nekoDesktop;
  const { fmtTok, fmtResetCompact, esc, pctColor, selectQuotaMetrics } = window.NekoFmt;

  const root = document.getElementById('bubble-root');
  const hit = document.getElementById('thought-hit');

  let curState = null;
  let curPrefs = { bubbleScale: 1, bubbleStyle: 'bars', focusAntigravityOnReviewClick: true };
  let lastStage = 0;

  function applyPrefs(prefs) {
    if (!prefs) return;
    curPrefs = { ...curPrefs, ...prefs };
    const sc = Math.max(0.65, Math.min(1.6, Number(curPrefs.bubbleScale) || 1));
    root.style.setProperty('--gn-bubble-scale', String(sc));
    if (curState) render(curState, false);
  }

  function applyOrientation(ori) {
    if (!ori) return;
    root.classList.toggle('is-left', Boolean(ori.isLeft));
    root.classList.toggle('is-top', Boolean(ori.isTop));
  }

  function buildInnerHtml(state) {
    const stage = state.bubbleStage || 0;
    const snap = state.snapshot || {};
    const { conv, activeGrp, fiveH, weekly } = selectQuotaMetrics(snap);

    if (stage === 1) {
      const grpShort = activeGrp
        ? String(activeGrp.label || 'Gemini').replace(/\s*models?\s*/gi, '').trim()
        : 'Gemini';
      const isOffline = snap.connectionState === 'offline';
      const isCached = Boolean(snap.quota && snap.quota.isCached);
      const rem5 = fiveH && typeof fiveH.remainingPct === 'number' ? fiveH.remainingPct : null;
      const remWeek = weekly && typeof weekly.remainingPct === 'number' ? weekly.remainingPct : null;
      const reset5 = fiveH ? fmtResetCompact(fiveH.resetMs || fiveH.resetAtIso || fiveH.resetAtMs) : '';
      const resetWeek = weekly ? fmtResetCompact(weekly.resetMs || weekly.resetAtIso || weekly.resetAtMs) : '';
      const counts = snap.counts || { waiting: 0, running: 0 };

      if ((curPrefs.bubbleStyle || 'bars') !== 'text') {
        const renderBarRow = (label, pct, rightText, fillCol) => {
          const w = pct === null || pct === undefined ? 0 : Math.max(2, Math.min(100, Number(pct) || 0));
          return `
            <div class="gn-th-bar-row">
              <div class="gn-th-bar-meta">
                <span>${esc(label)}</span>
                <span class="gn-th-bar-val">${esc(rightText)}</span>
              </div>
              <div class="gn-th-bar-track">
                <div class="gn-th-bar-fill" style="width:${w}%;background:${fillCol};"></div>
              </div>
            </div>
          `;
        };

        const col5h = rem5 !== null ? pctColor(rem5, true) : '#94a3b8';
        const text5h = rem5 !== null
          ? `剩 ${rem5}%${reset5 ? ` · ${reset5}` : ''}`
          : (isOffline ? '离线缓存' : '同步中…');
        const colWeek = remWeek !== null ? pctColor(remWeek, true) : '#94a3b8';
        const textWeek = remWeek !== null
          ? `剩 ${remWeek}%${resetWeek ? ` · ${resetWeek}` : ''}`
          : '--';

        let ctxPctVal = conv && conv.contextPct !== null && conv.contextPct !== undefined ? conv.contextPct : null;
        let colCtx = ctxPctVal === null ? '#94a3b8' : pctColor(ctxPctVal, false);
        let textCtx = '暂无对话';
        if (counts.waiting > 0) {
          const w0 = (snap.waitingProjects && snap.waitingProjects[0]) || null;
          ctxPctVal = 100;
          colCtx = '#f59e0b';
          textCtx = `⚠️ ${counts.waiting}待确认${w0 ? ` · ${w0.projectName.slice(0, 8)}` : ''}`;
        } else if (conv && ctxPctVal !== null) {
          const runPrefix = counts.running > 0 ? '⚡ ' : (conv.isPinned ? '📌 ' : '');
          textCtx = `${runPrefix}${ctxPctVal}% (${fmtTok(conv.contextTokens)}/${conv.contextMaxTokens ? fmtTok(conv.contextMaxTokens) : '?'})`;
        } else if (conv) {
          const runPrefix = counts.running > 0 ? '⚡ ' : (conv.isPinned ? '📌 ' : '');
          textCtx = `${runPrefix}${fmtTok(conv.contextTokens)}`;
        } else if (isOffline) {
          textCtx = '等待启动';
        }

        let footText = '';
        if (conv && conv.totalTokens > 0) {
          footText = `已用 ${fmtTok(conv.totalTokens)} tok${isOffline || isCached ? ' · 缓存' : ''}`;
        } else if (snap.usageStats && snap.usageStats.todayTokens > 0) {
          footText = `今日 ${fmtTok(snap.usageStats.todayTokens)} tok${isOffline ? ' · 离线' : ''}`;
        } else {
          footText = isOffline ? '离线模式' : grpShort;
        }

        return `
          <div class="gn-th-bars">
            ${renderBarRow('5h 额度', rem5, text5h, col5h)}
            ${renderBarRow('周额度', remWeek, textWeek, colWeek)}
            ${renderBarRow('上下文', ctxPctVal, textCtx, colCtx)}
          </div>
          <div class="gn-th-hint">${esc(footText)}</div>
        `;
      }

      const remCol = rem5 !== null ? pctColor(rem5, true) : '#3b4b8c';
      const heroStr = rem5 !== null
        ? `剩 ${rem5}%`
        : (conv && conv.contextPct !== null ? `${conv.contextPct}%` : (isOffline ? '离线模式' : '同步中…'));
      const weekStr = remWeek !== null
        ? `周剩 ${remWeek}%${resetWeek ? ` (${resetWeek})` : ''}`
        : '';

      const shortTitle = conv
        ? String(conv.title || conv.projectName || conv.id.slice(0, 6)).slice(0, 10)
        : '';
      let line2 = '';
      if (counts.waiting > 0) {
        const w0 = (snap.waitingProjects && snap.waitingProjects[0]) || null;
        line2 = `⚠️ ${counts.waiting}个待确认${w0 ? ` · ${w0.projectName}` : ''}`;
      } else if (counts.running > 0) {
        const ctxBit = conv && conv.contextPct !== null ? `上下文 ${conv.contextPct}%` : (conv ? `${fmtTok(conv.contextTokens)}` : '');
        line2 = `⚡ ${counts.running}思考中${ctxBit ? ` · ${ctxBit}` : ''}`;
      } else if (conv) {
        const ctxBit = conv.contextPct !== null
          ? `上下文 ${conv.contextPct}%`
          : `上下文 ${fmtTok(conv.contextTokens)}`;
        const tag = conv.isPinned ? '📌 ' : '';
        line2 = `${tag}${shortTitle || '对话'} · ${ctxBit}`;
      } else if (snap.usageStats && snap.usageStats.todayTokens > 0) {
        line2 = `今日 ${fmtTok(snap.usageStats.todayTokens)} tok`;
      } else {
        line2 = isOffline ? '等待 Antigravity 启动' : '暂无活跃对话';
      }

      const subLine1 = [reset5 ? `5h ${reset5}重置` : '', weekStr, isCached ? '缓存' : ''].filter(Boolean).join(' · ');
      return `
        <div class="gn-th-label">${esc(grpShort)} 5h 额度${isOffline ? ' (离线)' : ''}</div>
        <div class="gn-th-hero" style="color:${remCol};">${esc(heroStr)}</div>
        ${subLine1 ? `<div class="gn-th-sub">${esc(subLine1)}</div>` : ''}
        <div class="gn-th-sub">${esc(line2)}</div>
      `;
    }

    if (stage === 3 && state.turnSummary) {
      const ts = state.turnSummary;
      let heroText = '额度 <0.1%';
      let heroCol = '#10b981';
      if (typeof ts.delta5h === 'number' && ts.delta5h > 0) {
        heroText = `5h -${ts.delta5h}%`;
        heroCol = ts.delta5h >= 5 ? '#ef4444' : '#7c3aed';
      } else if (typeof ts.deltaWeek === 'number' && ts.deltaWeek > 0) {
        heroText = `周 -${ts.deltaWeek}%`;
        heroCol = ts.deltaWeek >= 5 ? '#ef4444' : '#7c3aed';
      }
      const who = ts.projectName && ts.projectName !== '通用对话'
        ? `【${ts.projectName}】完成`
        : `对话完成 · ${ts.groupShort || 'Gemini'}`;
      const remParts = [];
      if (ts.rem5h !== null) remParts.push(`5h 剩 ${ts.rem5h}%`);
      if (ts.remWeek !== null) remParts.push(`周剩 ${ts.remWeek}%`);
      const tokParts = [];
      if (ts.deltaTokens > 0) tokParts.push(`本轮 +${fmtTok(ts.deltaTokens)}`);
      if (ts.ctxPct !== null) tokParts.push(`上下文 ${ts.ctxPct}%`);
      return `
        <div class="gn-th-label">${esc(who)}</div>
        <div class="gn-th-hero" style="color:${heroCol};">${esc(heroText)}</div>
        ${remParts.length ? `<div class="gn-th-sub">${esc(remParts.join(' · '))}</div>` : ''}
        ${tokParts.length ? `<div class="gn-th-sub">${esc(tokParts.join(' · '))}</div>` : ''}
      `;
    }

    if (stage === 4 && state.activeReviewAlert) {
      const r = state.activeReviewAlert;
      const headText = r.extraCount > 0 ? `⚠️ 待确认 (${r.extraCount + 1}个项目)` : '⚠️ 审查确认提醒';
      const detailParts = [r.label || '审查需求待确认'];
      if (r.convTitle && r.convTitle !== r.projectName) {
        detailParts.push(r.convTitle.slice(0, 16));
      }
      return `
        <div class="gn-th-label" style="color:#d97706;">${esc(headText)}</div>
        <div class="gn-th-proj" title="${esc(r.projectName)}">【${esc(r.projectName || '当前项目')}】</div>
        <div class="gn-th-sub" style="color:#1e293b;font-weight:800;">请求主人确认啦！</div>
        <div class="gn-th-sub">${esc(detailParts.join(' · '))}</div>
      `;
    }

    if (stage === 5 && state.bubbleResetAlert) {
      const ra = state.bubbleResetAlert;
      const isSched = ra.kind === 'reset_scheduled';
      const head = isSched ? '📢 官方预告全局重置' : '✨ 官方已确认全局重置';
      const headCol = isSched ? '#7e22ce' : '#0284c7';
      const rec = ra.record || {};
      const snippet = String(rec.displayText || rec.translatedText || rec.text || ra.summary || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 46);
      const subText = isSched
        ? (ra.timeLabel ? `预计 ${ra.timeLabel} · 快用完快过期额度` : '快把快过期的额度用掉喵！')
        : '已自动刷新本地额度，点我核对 ↗';
      return `
        <div class="gn-th-label" style="color:${headCol};">${esc(head)}</div>
        <div class="gn-th-line" style="font-size:calc(11.5px * var(--gn-bubble-scale, 1));margin:2px 0;">${esc(snippet || subText)}</div>
        <div class="gn-th-hint">${esc(subText)}</div>
      `;
    }

    const text = state.currentDialogue || '好猫猫... ♥';
    return `<div class="gn-th-line">${esc(text)}</div>`;
  }

  function render(state, allowFade = true) {
    curState = state;
    if (!state) return;
    if (state.orientation) applyOrientation(state.orientation);
    const stage = state.bubbleStage || 0;
    const isReset = stage === 5 && Boolean(state.bubbleResetAlert);
    const isSched = isReset && state.bubbleResetAlert.kind === 'reset_scheduled';
    root.classList.toggle('is-review-alert', stage === 4);
    root.classList.toggle('is-reset-alert', isReset && !isSched);
    root.classList.toggle('is-reset-scheduled', isSched);
    if (stage === 0) {
      lastStage = 0;
      return;
    }

    const nextHtml = buildInnerHtml(state);
    const stageChanged = allowFade && lastStage > 0 && lastStage !== stage;
    lastStage = stage;

    hit.classList.remove('is-fading');
    if (hit.__html !== nextHtml) {
      hit.__html = nextHtml;
      hit.innerHTML = nextHtml;
      if (stageChanged) {
        hit.classList.add('is-fading');
        void hit.offsetWidth;
        hit.classList.remove('is-fading');
      }
    }
  }

  let lastClickAt = 0;
  function triggerBubbleClick(e) {
    if (e.type === 'pointerdown' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const now = Date.now();
    if (now - lastClickAt < 80) return;
    lastClickAt = now;
    void api.bubbleClick();
  }

  hit.addEventListener('pointerdown', triggerBubbleClick);
  hit.addEventListener('click', triggerBubbleClick);
  hit.addEventListener('mouseenter', () => {
    if (api.bubbleHover) api.bubbleHover(true);
  });
  hit.addEventListener('mouseleave', () => {
    if (api.bubbleHover) api.bubbleHover(false);
  });

  api.onPrefs(applyPrefs);
  api.onOrientation(applyOrientation);
  api.onState((st) => render(st, true));

  api.getBoot().then((boot) => {
    if (!boot || !boot.ok) return;
    applyPrefs(boot.prefs);
    render(boot.state, false);
  });
})();
