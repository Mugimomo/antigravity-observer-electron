(function () {
  const api = window.nekoDesktop;
  const { fmtTok, fmtResetCountdown, fmtResetClock, fmtRelativeAgo, esc, pctColor } = window.NekoFmt;

  const bodyEl = document.getElementById('panel-body');
  const tabEls = Array.from(document.querySelectorAll('.cs-tab'));
  const tabQuotaBadge = document.getElementById('tab-quota-badge');
  const tabConvBadge = document.getElementById('tab-conv-badge');
  const tabSettingsBadge = document.getElementById('tab-settings-badge');
  const footerStatusBtn = document.getElementById('footer-status');
  const footerDot = document.getElementById('footer-dot');
  const footerText = document.getElementById('footer-text');
  const footerRefreshBtn = document.getElementById('footer-refresh');
  const footerRefreshLbl = document.getElementById('footer-refresh-lbl');
  const footerCloseBtn = document.getElementById('footer-close');

  let curPrefs = {};
  let curAssets = {};
  let curState = null;
  let curUpdateState = null;
  let isManualRefreshing = false;

  const BUILTIN_SKIN_LIST = [
    { id: 'purple', name: '经典紫瞳', chip: '💜 经典紫瞳' },
    { id: 'heterochromia', name: '粉金异瞳', chip: '💗💛 粉金异瞳' },
    { id: 'sleepwear', name: '星夜睡衣', chip: '🌙 星夜睡衣' },
    { id: 'maid', name: '星语女仆', chip: '🎀 星语女仆' },
    { id: 'swimsuit', name: '星海泳装', chip: '🌊 星海泳装' },
    { id: 'rainbow', name: '极光幻彩', chip: '🌈 极光幻彩' },
    { id: 'winter', name: '冬日星语', chip: '❄️ 冬日星语' }
  ];

  // Local panel UI state (does NOT alter catgirl bubble pin!)
  let activeTab = 'quota'; // 'quota' | 'conversations' | 'settings'
  let selectedGroupKey = '';
  let usageRange = '7d'; // '1d' | '7d' | '30d'
  let selectedConvId = '';
  let lastRenderedBars = [];
  // Locked placement of #update-card during the current Settings visit (null = recompute on next entry/refresh)
  let settingsUpdateCardPinnedTop = null;
  let resetIntelExpanded = false;
  let isResetRefreshing = false;

  function normalizeTab(mode) {
    if (mode === 'conversations') return 'conversations';
    if (mode === 'settings') return 'settings';
    return 'quota';
  }

  function updateHeaderAndFooter() {
    for (const el of tabEls) {
      el.classList.toggle('is-active', el.getAttribute('data-tab') === activeTab);
    }
    const snap = (curState && curState.snapshot) || {};
    const counts = snap.counts || { waiting: 0, running: 0 };
    if (counts.waiting > 0) {
      tabConvBadge.className = 'cs-tab-badge is-wait';
      tabConvBadge.textContent = `!${counts.waiting}`;
    } else if (counts.running > 0) {
      tabConvBadge.className = 'cs-tab-badge is-running';
      tabConvBadge.textContent = String(counts.running);
    } else {
      tabConvBadge.className = 'cs-tab-badge';
      tabConvBadge.textContent = '';
    }

    const updateStage = curUpdateState?.stage;
    const hasUpdate = updateStage === 'available' || updateStage === 'downloaded';
    tabSettingsBadge.classList.toggle('is-update', hasUpdate);
    tabSettingsBadge.textContent = updateStage === 'downloaded' ? '!' : hasUpdate ? 'NEW' : '';

    if (tabQuotaBadge) {
      const ra = curState && curState.activeResetAlert;
      const isSched = Boolean(ra && ra.kind === 'reset_scheduled');
      const hasReset = Boolean(ra && ra.id);
      tabQuotaBadge.className = hasReset
        ? (isSched ? 'cs-tab-badge is-reset-scheduled' : 'cs-tab-badge is-reset')
        : 'cs-tab-badge';
      tabQuotaBadge.textContent = hasReset ? (isSched ? '预告' : '重置') : '';
    }
    const isOffline = snap.connectionState === 'offline';
    footerDot.className = `cs-footer-dot ${isOffline ? 'is-offline' : ''}`;
    const ago = snap.ts ? fmtRelativeAgo(snap.ts) : '刚刚';
    const planName = (snap.plan && snap.plan.planName) ? ` · ${snap.plan.planName}` : '';
    footerText.textContent = isOffline
      ? `离线缓存 · ${ago}`
      : `Antigravity${planName} · ${ago}`;
  }

  function renderQuotaTab() {
    const snap = curState.snapshot || {};
    const quota = snap.quota;
    const groups = (quota && Array.isArray(quota.groups)) ? quota.groups : [];
    const isOffline = snap.connectionState === 'offline';
    const isCached = Boolean(quota && quota.isCached);
    const counts = snap.counts || { waiting: 0, running: 0, total: 0 };

    if (!selectedGroupKey || !groups.some((g) => g.key === selectedGroupKey)) {
      const defGrp = groups.find((g) => /gemini/i.test(g.label || g.key || '') && !/argon/i.test(g.label || g.key || '')) || groups[0];
      selectedGroupKey = defGrp ? defGrp.key : '';
    }
    const activeGrp = groups.find((g) => g.key === selectedGroupKey) || groups[0] || null;
    const buckets = activeGrp && Array.isArray(activeGrp.buckets) ? activeGrp.buckets : [];
    const fiveH = buckets.find((b) => b.windowKind === '5h') || buckets[0] || null;
    const weekly = buckets.find((b) => b.windowKind === 'weekly') || (buckets.length > 1 ? buckets[1] : null);

    const groupSwitcherHtml = groups.length > 1
      ? `<div class="cs-mini-seg">
          ${groups.map((g) => {
            const short = String(g.label || g.key || 'Quota')
              .replace(/Google\s+|Anthropic\s+|\s*models?\s*/gi, '')
              .replace(/\s+and\s+/gi, '/')
              .trim();
            const b0 = (g.buckets && g.buckets[0]) || null;
            const pStr = b0 && typeof b0.remainingPct === 'number' ? ` ${Math.round(b0.remainingPct)}%` : '';
            return `<button type="button" class="cs-mini-btn ${g.key === selectedGroupKey ? 'is-active' : ''}" data-grp="${esc(g.key)}">${esc(short)}${pStr}</button>`;
          }).join('')}
        </div>`
      : (isCached ? `<span style="font-size:10.5px;color:#64748b;">离线缓存</span>` : '');

    const renderQuotaCard = (title, bucket) => {
      if (!bucket) {
        return `
          <div class="cs-quota-card">
            <div class="cs-quota-top">
              <span class="cs-quota-win">${esc(title)}</span>
              <span class="cs-quota-lbl">剩余</span>
            </div>
            <div class="cs-quota-pct gn-mono" style="color:#64748b;">—</div>
            <div class="cs-bar-track"><div class="cs-bar-fill" style="width:0%;"></div></div>
            <div class="cs-quota-reset" style="color:#64748b;">${isOffline ? '等待连接' : '暂无窗口'}</div>
          </div>`;
      }
      const rem = typeof bucket.remainingPct === 'number' ? bucket.remainingPct : 0;
      const col = pctColor(rem, true);
      const resetIn = fmtResetCountdown(bucket.resetMs || bucket.resetAtIso || bucket.resetAtMs);
      const resetClock = fmtResetClock(bucket.resetMs || bucket.resetAtIso || bucket.resetAtMs);
      return `
        <div class="cs-quota-card">
          <div class="cs-quota-top">
            <span class="cs-quota-win">${esc(title)}</span>
            <span class="cs-quota-lbl">${isCached ? '缓存' : '剩余'}</span>
          </div>
          <div class="cs-quota-pct gn-mono" style="color:${col};">${rem}%</div>
          <div class="cs-bar-track"><div class="cs-bar-fill" style="width:${Math.max(2, rem)}%;background:${col};"></div></div>
          <div class="cs-quota-reset">${esc(resetIn || '等待刷新')}</div>
          ${resetClock ? `<div class="cs-quota-clock gn-mono">到期时间: ${esc(resetClock)}</div>` : ''}
        </div>`;
    };

    // Usage statistics card (1d / 7d / 30d)
    const usage = snap.usageStats || null;
    const rangeObj = (usage && usage.ranges && usage.ranges[usageRange]) || null;
    const bars = rangeObj && Array.isArray(rangeObj.bars) ? rangeObj.bars : [];
    lastRenderedBars = bars;
    const maxTok = Math.max(1, ...bars.map((b) => b.tokens || 0));
    const isDense = bars.length > 12;

    const chartHtml = bars.length > 0
      ? `<div class="cs-chart-wrap" id="usage-chart-wrap">
          <div class="cs-tooltip" id="usage-tooltip"></div>
          <div class="cs-chart-bars ${isDense ? 'is-dense' : ''}">
            ${bars.map((b, idx) => {
              const hasVal = (b.tokens || 0) > 0;
              const hPct = hasVal ? Math.max(8, Math.round((b.tokens / maxTok) * 100)) : 4;
              const showLabel = !isDense || idx === 0 || idx === bars.length - 1 || idx % 6 === 0;
              return `
                <div class="cs-chart-col" data-bar-idx="${idx}">
                  <div class="cs-chart-bar-wrap">
                    <div class="cs-chart-bar ${hasVal ? '' : 'is-empty'}" style="height:${hPct}%;"></div>
                  </div>
                  <div class="cs-chart-day gn-mono">${showLabel ? esc(b.label) : ''}</div>
                </div>`;
            }).join('')}
          </div>
        </div>`
      : `<div style="font-size:11px;color:#64748b;padding:10px 0;text-align:center;">暂无本地用量记录</div>`;

    const rTotal = rangeObj ? rangeObj.totalTokens : 0;
    const rHit = rangeObj && rangeObj.cacheHitPct !== null && rangeObj.cacheHitPct !== undefined ? `${rangeObj.cacheHitPct}%` : '—';
    const rOut = rangeObj ? rangeObj.outputTokens : 0;

    // Live status summary row
    let statusIcoCls = 'is-green';
    let statusIco = '●';
    let statusRight = isOffline ? `离线 · ${counts.total} 条记录` : `待机中 · ${counts.total} 对话`;
    if (counts.waiting > 0) {
      const w0 = (snap.waitingProjects && snap.waitingProjects[0]) || null;
      statusIcoCls = 'is-amber';
      statusIco = '!';
      statusRight = `${counts.waiting} 待确认${w0 ? ` · ${w0.projectName}` : ''}`;
    } else if (counts.running > 0) {
      statusIcoCls = 'is-purple';
      statusIco = '⚡';
      statusRight = `${counts.running} 个对话思考中`;
    }

    // Official global quota reset intelligence bar / alert card (agyreset.com)
    function renderResetIntelHtml() {
      const activeAlert = curState && curState.activeResetAlert;
      if (curPrefs.globalResetMonitorEnabled === false && !activeAlert) return '';

      const rs = (curState && curState.resetState) || null;
      const featured = activeAlert || (rs && rs.nextScheduled ? {
        id: rs.nextScheduled.id,
        kind: 'reset_scheduled',
        record: rs.nextScheduled,
        summary: '官方预告全局重置',
        isUnread: false
      } : null);

      const fmtScope = (s) => {
        const k = String(s || '').trim().toLowerCase();
        if (!k || k === 'unknown') return '';
        if (k === 'all') return '全模型';
        if (k === 'gemini') return 'Gemini';
        if (k === 'claude') return 'Claude';
        return s;
      };

      if (featured && featured.record) {
        const rec = featured.record;
        const isSched = featured.kind === 'reset_scheduled';
        const scope = fmtScope(rec.modelScope);
        const title = isSched
          ? `📢 官方预告全局重置${scope ? ` · ${scope}` : ''}`
          : `✨ 官方已确认全局重置${scope ? ` · ${scope}` : ''}`;
        const metaTime = isSched
          ? (featured.timeLabel ? `预计 ${featured.timeLabel}` : (rec.announcedMs ? fmtRelativeAgo(rec.announcedMs) : '待执行'))
          : (rec.announcedMs ? fmtRelativeAgo(rec.announcedMs) : '刚刚');
        const bodyText = rec.displayText || rec.translatedText || rec.text || featured.summary || '';
        const openUrl = rec.detailUrl || rec.sourceUrl || (rs && rs.siteUrl) || 'https://agyreset.com/zh';
        const isUnread = Boolean(activeAlert);

        return `
          <div class="cs-reset-card ${isSched ? 'is-scheduled' : 'is-completed'}">
            <div class="cs-reset-head">
              <span class="cs-reset-title">${esc(title)}</span>
              <span class="cs-reset-meta gn-mono">${esc(metaTime)}${rec.authorName ? ` · ${esc(rec.authorName)}` : ''}</span>
            </div>
            ${bodyText ? `<div class="cs-reset-body">${esc(bodyText)}</div>` : ''}
            <div class="cs-chip-row">
              <button type="button" class="cs-chip is-reset-cta" data-act="refresh-quota-after-reset">↻ 刷新本地额度</button>
              <button type="button" class="cs-chip" data-open-reset-url="${esc(openUrl)}">查看公告 ↗</button>
              ${isUnread ? '<button type="button" class="cs-chip" data-act="dismiss-reset-alert">✓ 已读</button>' : ''}
            </div>
          </div>`;
      }

      const lg = rs && rs.latestGlobal;
      const siteUrl = (lg && (lg.detailUrl || lg.sourceUrl)) || (rs && rs.siteUrl) || 'https://agyreset.com/zh';
      if (lg) {
        const scope = fmtScope(lg.modelScope);
        const ago = lg.announcedMs ? fmtRelativeAgo(lg.announcedMs) : '';
        const bodyText = lg.displayText || lg.translatedText || lg.text || '';
        return `
          <div class="cs-reset-bar">
            <div class="cs-reset-bar-top" data-act="toggle-reset-expand" title="点击展开/收起最近一次官方全局重置详情">
              <span class="cs-reset-bar-left">
                <span style="color:#38bdf8;">✦</span>
                <strong>官方全局重置</strong>
                <span>${esc([ago ? `上次 ${ago}` : '已连接', scope].filter(Boolean).join(' · '))}</span>
              </span>
              <span class="cs-reset-bar-actions">
                <button type="button" class="cs-reset-mini-btn" data-act="refresh-global-reset" title="立即检查 agyreset.com">${isResetRefreshing ? '…' : '↻'}</button>
                <button type="button" class="cs-reset-mini-btn" data-open-reset-url="${esc(siteUrl)}" title="打开 agyreset.com">↗</button>
              </span>
            </div>
            ${resetIntelExpanded && bodyText ? `<div class="cs-reset-body">${esc(bodyText)}</div>` : ''}
          </div>`;
      }

      const fallbackText = rs && rs.status === 'rate-limited'
        ? '频次受限，稍后自动重试'
        : rs && rs.status === 'error'
          ? '暂未连接 agyreset'
          : '监测中…';
      return `
        <div class="cs-reset-bar">
          <div class="cs-reset-bar-top">
            <span class="cs-reset-bar-left">
              <span style="color:#64748b;">✦</span>
              <strong>官方全局重置</strong>
              <span>${esc(fallbackText)}</span>
            </span>
            <span class="cs-reset-bar-actions">
              <button type="button" class="cs-reset-mini-btn" data-act="refresh-global-reset" title="立即检查 agyreset.com">${isResetRefreshing ? '…' : '↻'}</button>
              <button type="button" class="cs-reset-mini-btn" data-open-reset-url="${esc(siteUrl)}" title="打开 agyreset.com">↗</button>
            </span>
          </div>
        </div>`;
    }

    const html = `
      <div class="cs-head-row">
        <div class="cs-page-title">额度</div>
        ${groupSwitcherHtml}
      </div>

      <div class="cs-twin-grid">
        ${renderQuotaCard('5h', fiveH)}
        ${renderQuotaCard('1周', weekly)}
      </div>

      ${renderResetIntelHtml()}

      <div class="cs-card">
        <div class="cs-card-head">
          <span class="cs-card-title">用量统计</span>
          <div class="cs-mini-seg">
            ${[['1d', '1天'], ['7d', '7天'], ['30d', '30天']].map(([k, lbl]) =>
              `<button type="button" class="cs-mini-btn ${usageRange === k ? 'is-active' : ''}" data-usage-range="${k}">${lbl}</button>`
            ).join('')}
          </div>
        </div>
        <div class="cs-kpi-grid">
          <div class="cs-kpi">
            <div class="cs-kpi-v gn-mono">${fmtTok(rTotal)}</div>
            <div class="cs-kpi-k">总 Token</div>
          </div>
          <div class="cs-kpi">
            <div class="cs-kpi-v gn-mono" style="color:#60a5fa;">${rHit}</div>
            <div class="cs-kpi-k">缓存命中</div>
          </div>
          <div class="cs-kpi">
            <div class="cs-kpi-v gn-mono" style="color:#c4b5fd;">${fmtTok(rOut)}</div>
            <div class="cs-kpi-k">输出</div>
          </div>
        </div>
        ${chartHtml}
      </div>

      <div class="cs-action-row" data-act="go-conversations">
        <div class="cs-action-left">
          <span class="cs-ico-badge ${statusIcoCls}">${statusIco}</span>
          <span class="cs-action-title">跨对话状态</span>
        </div>
        <span class="cs-action-right">${esc(statusRight)} ›</span>
      </div>

      <div class="cs-action-row" data-act="open-observer">
        <div class="cs-action-left">
          <span class="cs-ico-badge is-purple">✦</span>
          <span class="cs-action-title">反重力上下文观察窗口</span>
        </div>
        <span class="cs-action-right">打开 ↗</span>
      </div>
    `;

    setBodyHtml('quota', html);
  }

  function renderConversationsTab() {
    const snap = curState.snapshot || {};
    const rawConvs = Array.isArray(snap.conversations) ? snap.conversations : [];
    const convs = rawConvs.slice(0, 6);
    if (snap.pinnedConvId && !convs.some((c) => c.id === snap.pinnedConvId)) {
      const pinnedItem = rawConvs.find((c) => c.id === snap.pinnedConvId);
      if (pinnedItem) convs.push(pinnedItem);
    }

    if (!selectedConvId || !rawConvs.some((c) => c.id === selectedConvId)) {
      selectedConvId = (snap.focusedConv && snap.focusedConv.id) || (convs[0] && convs[0].id) || '';
    }
    const selConv = rawConvs.find((c) => c.id === selectedConvId) || snap.focusedConv || null;

    const listHtml = convs.length > 0
      ? convs.map((c) => {
          const isSel = selConv && selConv.id === c.id;
          const dotCls = c.phase === 'waiting' ? 'is-waiting' : (c.phase === 'running' ? 'is-running' : '');
          const rowCls = `${isSel ? 'is-selected' : ''} ${c.phase === 'waiting' ? 'is-waiting' : ''}`;
          const statusTag = c.phase === 'waiting'
            ? `<span class="cs-conv-tag" style="color:#fbbf24;font-weight:700;">待确认</span>`
            : (c.phase === 'running'
                ? `<span class="cs-conv-tag" style="color:#c4b5fd;font-weight:700;">思考中</span>`
                : `<span class="cs-conv-tag">${esc(fmtRelativeAgo(c.lastActiveMs))}</span>`);
          const subBits = [
            c.projectName && c.projectName !== c.title ? c.projectName : '',
            c.contextPct !== null && c.contextPct !== undefined ? `上下文 ${c.contextPct}%` : '',
            c.totalTokens > 0 ? fmtTok(c.totalTokens) : ''
          ].filter(Boolean).join(' · ');

          return `
            <div class="cs-conv-row ${rowCls}" data-select-conv="${esc(c.id)}">
              <div class="cs-conv-left">
                <span class="cs-dot ${dotCls}"></span>
                <div class="cs-conv-meta">
                  <div class="cs-conv-name">${esc(c.title || c.id.slice(0, 8))}</div>
                  ${subBits ? `<div class="cs-conv-sub">${esc(subBits)}</div>` : ''}
                </div>
              </div>
              <div class="cs-conv-right">
                ${statusTag}
                <button
                  type="button"
                  class="cs-pin-btn ${c.isPinned ? 'is-pinned' : ''}"
                  data-pin-btn="${esc(c.id)}"
                  title="${c.isPinned ? '取消固定气泡（恢复自动追踪）' : '固定到猫娘气泡显示'}"
                >📌</button>
              </div>
            </div>`;
        }).join('')
      : `<div style="font-size:11.5px;color:#64748b;padding:12px 0;text-align:center;">暂无会话记录</div>`;

    let detailHtml = '';
    if (selConv) {
      const ctxTok = selConv.contextTokens || 0;
      const ctxMax = selConv.contextMaxTokens || 0;
      const ctxPct = selConv.contextPct !== null && selConv.contextPct !== undefined ? selConv.contextPct : 0;
      const ctxCol = pctColor(ctxPct, false);
      const srvGroups = (selConv.tokenBreakdown && Array.isArray(selConv.tokenBreakdown.groups))
        ? selConv.tokenBreakdown.groups
        : [];
      const hitStr = selConv.cacheHitPct !== null && selConv.cacheHitPct !== undefined ? `${selConv.cacheHitPct}%` : '—';
      const spdText = selConv.tokPerSec > 0 ? `${selConv.tokPerSec} tok/s` : `${selConv.rounds || 0}轮 ${selConv.steps || 0}步`;

      detailHtml = `
        <div class="cs-card">
          <div class="cs-card-head">
            <span class="cs-card-title" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
              <span>${esc(selConv.title || '对话')}</span>
            </span>
            <button type="button" class="cs-link-btn" data-open-obs-id="${esc(selConv.id)}">观察窗 ↗</button>
          </div>

          <div>
            <div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:4px;">
              <span style="color:#94a3b8;">上下文${selConv.modelLabel ? ` · ${esc(selConv.modelLabel)}` : ''}</span>
              <span class="gn-mono" style="color:${ctxCol};font-weight:700;">${fmtTok(ctxTok)} / ${ctxMax ? fmtTok(ctxMax) : '?'} (${ctxPct}%)</span>
            </div>
            <div class="cs-bar-track" style="height:6px;">
              <div class="cs-bar-fill" style="width:${Math.max(2, ctxPct)}%;background:${ctxCol};"></div>
            </div>
          </div>

          ${srvGroups.length > 0 || selConv.compactions > 0 ? `
            <div class="cs-sub-breakdown">
              ${srvGroups.slice(0, 3).map((g) => `<span>${esc(g.name.replace('System Prompt', '系统').replace('Chat Messages', '对话').replace('Tools', '工具'))} ${fmtTok(g.numTokens)}</span>`).join('')}
              ${selConv.compactions > 0 ? `<span style="color:#fbbf24;font-weight:700;">压缩 ${selConv.compactions}次</span>` : ''}
            </div>
          ` : ''}

          <div class="cs-kpi-grid">
            <div class="cs-kpi">
              <div class="cs-kpi-v gn-mono">${fmtTok(selConv.totalTokens)}</div>
              <div class="cs-kpi-k">累计 Token</div>
            </div>
            <div class="cs-kpi">
              <div class="cs-kpi-v gn-mono" style="color:#60a5fa;">${hitStr}</div>
              <div class="cs-kpi-k">缓存命中</div>
            </div>
            <div class="cs-kpi">
              <div class="cs-kpi-v gn-mono" style="font-size:12.5px;">${esc(spdText)}</div>
              <div class="cs-kpi-k">${selConv.tokPerSec > 0 ? `${selConv.rounds || 0}轮 ${selConv.steps || 0}步` : '轮次步数'}</div>
            </div>
          </div>

          <div class="cs-sub-breakdown gn-mono" style="font-size:10px;">
            <span>输入 ${fmtTok(selConv.inputTokens)}</span>
            <span>· 缓存读 ${fmtTok(selConv.cacheReadTokens)}</span>
            <span>· 输出 ${fmtTok(selConv.outputTokens)}</span>
          </div>
        </div>`;
    }

    const html = `
      <div class="cs-head-row">
        <div class="cs-page-title">对话</div>
        <div style="display:flex;align-items:center;gap:6px;">
          ${snap.pinnedConvId
            ? `<button type="button" class="cs-chip is-active" data-act="unpin" style="padding:3px 8px;">📌 恢复自动</button>`
            : `<span style="font-size:10.5px;color:#34d399;font-weight:600;">自动追踪</span>`}
          <button type="button" class="cs-chip" data-act="focus-agy" style="padding:3px 8px;">置前窗口</button>
        </div>
      </div>

      <div class="cs-conv-list">${listHtml}</div>

      ${detailHtml}
    `;

    setBodyHtml('conversations', html);
  }

  function isPriorityUpdate(u) {
    return ['available', 'downloading', 'downloaded'].includes(u?.stage);
  }

  function renderUpdateCardInner(u = {}) {
    const { stage = 'idle', mode, currentVersion, latestVersion, canAutoInstall, releaseNotes } = u;
    const modeLabel = { nsis: '安装版', portable: '便携版', dev: '开发态' }[mode] || '开发态';
    const percent = Math.max(0, Math.min(100, Number(u.percent) || 0));
    const speed = Number(u.bytesPerSecond) || 0;
    const speedLabel = speed >= 1024 * 1024 ? `${(speed / (1024 * 1024)).toFixed(1)} MB/s`
      : speed >= 1024 ? `${(speed / 1024).toFixed(1)} KB/s` : `${Math.round(speed)} B/s`;
    const versionText = esc(latestVersion);
    const releaseChip = '<button type="button" class="cs-chip" data-act="open-release">Release ↗</button>';
    const previewChip = mode === 'dev'
      ? `<button type="button" class="cs-chip${u.isPreview ? ' is-active' : ''}" data-act="preview-update-cue">${u.isPreview ? '切换预览态' : '✨ 预览队列'}</button>`
      : '';
    let status = u.message || '可手动检查 GitHub 上的新版本';
    let actions = `<button type="button" class="cs-chip" data-act="check-update">检查更新</button>${previewChip}${releaseChip}`;

    if (stage === 'checking') {
      actions = `<button type="button" class="cs-chip" disabled>检查中…</button>${releaseChip}`;
    } else if (u.isPreview) {
      actions = `<button type="button" class="cs-chip is-active" data-act="preview-update-cue">切换下一预览态</button><button type="button" class="cs-chip" data-act="dismiss-update-cue">关闭预览</button>`;
    } else if (stage === 'available') {
      actions = canAutoInstall
        ? `<button type="button" class="cs-chip is-active" data-act="download-update">⬇ 下载 v${versionText}</button>${releaseChip}`
        : `<button type="button" class="cs-chip is-active" data-act="open-release">前往下载 v${versionText} ↗</button>`;
    } else if (stage === 'downloading') {
      status = `正在下载安装包${speed > 0 ? ' · ' + speedLabel : '…'}`;
      actions = `<button type="button" class="cs-chip" disabled>下载中 ${Math.round(percent)}%…</button>${releaseChip}`;
    } else if (stage === 'downloaded') {
      actions = '<button type="button" class="cs-chip is-success" data-act="install-update">↻ 立即安装并重启</button>';
    }

    return `
      <div class="cs-card-head">
        <span class="cs-card-title">版本与更新</span>
        <span class="cs-update-ver-tag gn-mono">${currentVersion ? 'v' + esc(currentVersion) : '—'} · ${modeLabel}</span>
      </div>
      <div class="cs-update-status${stage === 'error' ? ' is-error' : stage === 'downloaded' ? ' is-ready' : ''}">${esc(status)}</div>
      ${stage === 'downloading' ? `<div class="cs-update-progress" role="progressbar" aria-label="安装包下载进度" aria-valuenow="${Math.round(percent)}"><span style="width:${percent}%"></span></div>` : ''}
      ${releaseNotes && isPriorityUpdate(u) ? `<div class="cs-update-notes" tabindex="0" role="region" aria-label="更新说明">${esc(releaseNotes)}</div>` : ''}
      <div class="cs-chip-row">${actions}</div>`;
  }

  function applyUpdateState(next) {
    if (
      !next ||
      (
        Boolean(curUpdateState?.isPreview) === Boolean(next.isPreview) &&
        Object.keys(next).every((key) => curUpdateState?.[key] === next[key])
      )
    ) return;
    curUpdateState = next;
    updateHeaderAndFooter();
    if (activeTab !== 'settings') return;
    const card = document.getElementById('update-card');
    if (!card) return;

    const top = bodyEl.scrollTop;
    const notesTop = card.querySelector('.cs-update-notes')?.scrollTop;
    const bodyRectBefore = bodyEl.getBoundingClientRect();
    const cardRectBefore = card.getBoundingClientRect();
    const wasVisible = cardRectBefore.bottom > bodyRectBefore.top + 8 && cardRectBefore.top < bodyRectBefore.bottom - 8;

    card.classList.toggle('is-highlight', isPriorityUpdate(next));
    card.innerHTML = renderUpdateCardInner(next);
    bodyEl.scrollTop = top;
    const notes = card.querySelector('.cs-update-notes');
    if (notes && notesTop) notes.scrollTop = notesTop;

    // If the user is currently looking at the card and new content (notes/download button) overflows, nudge smoothly into view
    if (wasVisible) {
      const bodyRectAfter = bodyEl.getBoundingClientRect();
      const cardRectAfter = card.getBoundingClientRect();
      if (cardRectAfter.bottom > bodyRectAfter.bottom - 4 || cardRectAfter.top < bodyRectAfter.top + 4) {
        card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
  }

  function renderSettingsTab({ resetScroll = false } = {}) {
    const curSize = curPrefs.size || 112;
    const curBubbleScale = Math.max(0.65, Math.min(1.6, Number(curPrefs.bubbleScale) || 1));
    const curBubblePct = Math.round(curBubbleScale * 100);
    const curOpacity = Math.round((curPrefs.opacity ?? 1) * 100);
    const curVol = Math.round((curPrefs.volume ?? 0.78) * 100);
    const curSet = curPrefs.soundSet || 'boing';
    const a = curPrefs.anchor || { hAnchor: 'right', vAnchor: 'bottom' };
    const curCorner = `${a.vAnchor}-${a.hAnchor}`;
    const customLabel = curAssets.customAudio && curAssets.customAudio.name
      ? curAssets.customAudio.name
      : (curPrefs.customAudioPath ? curPrefs.customAudioPath.split(/[\\/]/).pop() : '未选择');
    const customDialogues = Array.isArray(curPrefs.customDialogues) ? curPrefs.customDialogues : [];
    const cf = curPrefs.customFrames || {};
    const hasCustomFrame = Boolean(cf.idle || cf.eat || cf.xd || cf.grin || cf.wait);
    const curSkinObj = BUILTIN_SKIN_LIST.find((s) => s.id === curPrefs.skin) || BUILTIN_SKIN_LIST[0];
    const curSkin = curSkinObj.id;
    const curBubbleStyle = curPrefs.bubbleStyle === 'text' ? 'text' : 'bars';
    const curAutoHideSec = Number.isFinite(Number(curPrefs.bubbleAutoHideSec)) ? Number(curPrefs.bubbleAutoHideSec) : 8;

    const priorityUpdate = isPriorityUpdate(curUpdateState);
    if (settingsUpdateCardPinnedTop === null) {
      settingsUpdateCardPinnedTop = priorityUpdate;
    }
    const pinUpdateTop = settingsUpdateCardPinnedTop;
    const updateCard = `<div class="cs-card cs-update-card${priorityUpdate ? ' is-highlight' : ''}" id="update-card">${renderUpdateCardInner(curUpdateState || undefined)}</div>`;

    const toggleLine = (label, act, on) => `
      <div class="cs-set-line">
        <span>${label}</span>
        <button type="button" class="cs-chip ${on ? 'is-active' : ''}" data-act="${act}">${on ? '开启' : '关闭'}</button>
      </div>`;

    const html = `
      <div class="cs-head-row">
        <div class="cs-page-title">设置</div>
        <span style="font-size:11px;color:#64748b;">已戳 ${curPrefs.patCount || 0} 次</span>
      </div>
      ${pinUpdateTop ? updateCard : ''}

      <div class="cs-card">
        <div class="cs-card-head"><span class="cs-card-title">外观与立绘</span></div>

        <div class="cs-set-row">
          <div class="cs-set-line"><span>默认皮肤</span><span style="font-size:10.5px;color:#94a3b8;">${esc(curSkinObj.name)}</span></div>
          <div class="cs-chip-row">
            ${BUILTIN_SKIN_LIST.map((s) =>
              `<button type="button" class="cs-chip ${curSkin === s.id ? 'is-active' : ''}" data-skin="${s.id}">${s.chip}</button>`
            ).join('')}
          </div>
        </div>

        <div class="cs-set-row">
          <div class="cs-set-line"><span>挂件大小</span><span class="gn-mono" data-val="size">${curSize}px</span></div>
          <input type="range" class="cs-range" min="64" max="200" step="2" value="${curSize}" data-range="size" />
        </div>

        <div class="cs-set-row">
          <div class="cs-set-line"><span>气泡大小</span><span class="gn-mono">${curBubblePct}%</span></div>
          <div class="cs-chip-row">
            <button type="button" class="cs-chip" data-bubble-step="-0.1">－</button>
            ${[[0.8, '小'], [1, '默认'], [1.2, '大'], [1.45, '超大']].map(([sc, lbl]) =>
              `<button type="button" class="cs-chip ${Math.abs(curBubbleScale - sc) < 0.03 ? 'is-active' : ''}" data-bubble-size="${sc}">${lbl}</button>`
            ).join('')}
            <button type="button" class="cs-chip" data-bubble-step="0.1">＋</button>
          </div>
        </div>

        <div class="cs-set-line">
          <span>气泡样式</span>
          <div class="cs-chip-row">
            <button type="button" class="cs-chip ${curBubbleStyle === 'bars' ? 'is-active' : ''}" data-bubble-style="bars">进度条</button>
            <button type="button" class="cs-chip ${curBubbleStyle === 'text' ? 'is-active' : ''}" data-bubble-style="text">文字描述</button>
          </div>
        </div>

        <div class="cs-set-row">
          <div class="cs-set-line"><span>互动气泡自动收起</span><span class="gn-mono" style="color:#94a3b8;">${curAutoHideSec > 0 ? `${curAutoHideSec}s` : '关闭'}</span></div>
          <div class="cs-chip-row">
            ${[[0, '关闭'], [5, '5秒'], [8, '8秒'], [15, '15秒'], [30, '30秒']].map(([sec, lbl]) =>
              `<button type="button" class="cs-chip ${curAutoHideSec === sec ? 'is-active' : ''}" data-bubble-autohide="${sec}">${lbl}</button>`
            ).join('')}
          </div>
        </div>

        <div class="cs-set-row">
          <div class="cs-set-line"><span>透明度</span><span class="gn-mono" data-val="opacity">${curOpacity}%</span></div>
          <input type="range" class="cs-range" min="35" max="100" step="5" value="${curOpacity}" data-range="opacity" />
        </div>

        <div class="cs-set-row">
          <div class="cs-set-line"><span>停靠角落</span></div>
          <div class="cs-chip-row">
            ${[['bottom-right', '右下'], ['bottom-left', '左下'], ['top-right', '右上'], ['top-left', '左上']].map(([k, lbl]) =>
              `<button type="button" class="cs-chip ${curCorner === k ? 'is-active' : ''}" data-corner="${k}">${lbl}</button>`
            ).join('')}
          </div>
        </div>

        <div class="cs-set-row">
          <div class="cs-set-line">
            <span>自定义 5 帧</span>
            ${hasCustomFrame ? `<button type="button" class="cs-chip" data-act="reset-frames">恢复默认</button>` : ''}
          </div>
          <div class="cs-chip-row">
            <button type="button" class="cs-chip ${cf.idle ? 'is-active' : ''}" data-pick-frame="idle">待机${cf.idle ? ' ✓' : ''}</button>
            <button type="button" class="cs-chip ${cf.eat ? 'is-active' : ''}" data-pick-frame="eat">思考${cf.eat ? ' ✓' : ''}</button>
            <button type="button" class="cs-chip ${cf.xd ? 'is-active' : ''}" data-pick-frame="xd">戳戳${cf.xd ? ' ✓' : ''}</button>
            <button type="button" class="cs-chip ${cf.grin ? 'is-active' : ''}" data-pick-frame="grin">彩蛋${cf.grin ? ' ✓' : ''}</button>
            <button type="button" class="cs-chip ${cf.wait ? 'is-active' : ''}" data-pick-frame="wait">确认${cf.wait ? ' ✓' : ''}</button>
          </div>
        </div>
      </div>

      <div class="cs-card">
        <div class="cs-card-head"><span class="cs-card-title">提醒与音效</span></div>
        ${toggleLine('跨对话审查 / 确认提醒', 'toggle-review-alert', curPrefs.reviewAlertEnabled !== false)}
        ${toggleLine('确认提醒音效', 'toggle-review-sound', curPrefs.reviewAlertSound !== false)}
        ${toggleLine('点击提醒置前 Antigravity', 'toggle-focus-agy', curPrefs.focusAntigravityOnReviewClick !== false)}
        ${toggleLine('后台完成 10s 额度播报', 'toggle-turn-bubble', curPrefs.turnCostBubble !== false)}
        ${toggleLine('完成呲牙笑彩蛋', 'toggle-easter', curPrefs.completionEasterEgg !== false)}
        ${toggleLine('完成提示音', 'toggle-done-sound', Boolean(curPrefs.completionSound))}
        ${toggleLine('发现更新提示音', 'toggle-update-sound', curPrefs.updateCueSound !== false)}
        ${toggleLine('官方全局重置监测 (agyreset)', 'toggle-reset-monitor', curPrefs.globalResetMonitorEnabled !== false)}
        ${toggleLine('全局重置提示音', 'toggle-reset-sound', curPrefs.globalResetSound !== false)}
        ${toggleLine('全屏应用自动隐藏', 'toggle-fs-hide', curPrefs.fullscreenHide !== false)}
        ${toggleLine('全屏时放行待确认提醒', 'toggle-fs-review', curPrefs.allowReviewInFullscreen !== false)}

        <div class="cs-set-row" style="padding-top:4px;border-top:1px solid rgba(255,255,255,0.06);">
          ${toggleLine('音效总开关', 'toggle-sound', curPrefs.soundEnabled !== false)}
          <div class="cs-chip-row">
            ${[['boing', 'Q弹叮咚'], ['nya', '软萌喵呜'], ['duck', '小黄鸭'], ['custom', '自定义']].map(([id, lbl]) =>
              `<button type="button" class="cs-chip ${curSet === id ? 'is-active' : ''}" data-soundset="${id}">${lbl}</button>`
            ).join('')}
          </div>
          <div class="cs-set-line"><span style="color:#94a3b8;">音量</span><span class="gn-mono" data-val="volume">${curVol}%</span></div>
          <input type="range" class="cs-range" min="0" max="100" step="5" value="${curVol}" data-range="volume" />
          <div class="cs-chip-row">
            <button type="button" class="cs-chip" data-act="test-sound">▶ 试听</button>
            <button type="button" class="cs-chip" data-act="pick-audio">🎵 本地音频</button>
            ${curSet === 'custom' ? `<span style="font-size:10px;color:#94a3b8;align-self:center;max-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(customLabel)}</span>` : ''}
          </div>
        </div>
      </div>

      <div class="cs-card">
        <div class="cs-card-head"><span class="cs-card-title">台词与系统</span></div>
        <div class="cs-input-row">
          <input id="gn-dialogue-input" type="text" class="cs-text-input" maxlength="120" placeholder="添加台词（支持 {quota_5h} {ctx_pct}）" />
          <button type="button" class="cs-chip is-active" data-act="add-dialogue">+ 添加</button>
        </div>
        ${customDialogues.length > 0 ? `
          <div class="cs-dialogue-list">
            ${customDialogues.map((line, i) => `
              <div class="cs-dialogue-item">
                <span title="${esc(line)}">${esc(line)}</span>
                <button type="button" class="cs-del-btn" data-del-dialogue="${i}">×</button>
              </div>
            `).join('')}
          </div>
        ` : ''}
        <div style="padding-top:4px;border-top:1px solid rgba(255,255,255,0.06);">
          ${toggleLine('开机自动启动', 'toggle-autolaunch', Boolean(curPrefs.autoLaunch))}
        </div>
      </div>
      ${pinUpdateTop ? '' : updateCard}
    `;

    setBodyHtml('settings', html, true);
    if (resetScroll) {
      bodyEl.scrollTop = 0;
    }
  }

  function setBodyHtml(tabName, html, forceReplace = false) {
    if (!forceReplace && bodyEl.__html === html && bodyEl.getAttribute('data-tab') === tabName) {
      return;
    }
    const sameTab = bodyEl.getAttribute('data-tab') === tabName;
    const prevTop = sameTab ? (bodyEl.scrollTop || 0) : 0;
    const oldList = sameTab ? bodyEl.querySelector('.cs-conv-list') : null;
    const prevListTop = oldList ? oldList.scrollTop : 0;

    bodyEl.setAttribute('data-tab', tabName);
    bodyEl.__html = html;
    bodyEl.innerHTML = html;
    bodyEl.scrollTop = prevTop;

    const newList = bodyEl.querySelector('.cs-conv-list');
    if (newList && sameTab) newList.scrollTop = prevListTop;
  }

  function render(options = {}) {
    if (!curState) return;
    updateHeaderAndFooter();
    if (activeTab === 'conversations') renderConversationsTab();
    else if (activeTab === 'settings') renderSettingsTab(options);
    else renderQuotaTab();
  }

  async function savePatch(patch, reRenderSettings = false) {
    const saved = await api.savePrefs(patch);
    if (saved) curPrefs = saved;
    if (reRenderSettings && activeTab === 'settings') renderSettingsTab();
  }

  function addDialogue() {
    const inp = document.getElementById('gn-dialogue-input');
    if (!inp) return;
    const text = String(inp.value || '').trim().slice(0, 120);
    if (!text) return;
    const prev = Array.isArray(curPrefs.customDialogues) ? curPrefs.customDialogues : [];
    if (prev.includes(text)) {
      inp.value = '';
      return;
    }
    void savePatch({ customDialogues: [text, ...prev].slice(0, 60) }, true);
  }

  // Topbar tab switching
  for (const btn of tabEls) {
    btn.addEventListener('click', () => {
      const next = normalizeTab(btn.getAttribute('data-tab'));
      if (next === activeTab) return;
      settingsUpdateCardPinnedTop = null;
      activeTab = next;
      render({ resetScroll: next === 'settings' });
      void api.setPanelMode(next);
    });
  }

  async function triggerManualRefresh() {
    if (isManualRefreshing) return;
    isManualRefreshing = true;
    if (footerRefreshBtn) {
      footerRefreshBtn.disabled = true;
      footerRefreshBtn.classList.add('is-spinning');
    }
    if (footerRefreshLbl) footerRefreshLbl.textContent = '刷新中';
    const started = Date.now();
    try {
      const nextState = await api.refreshNow();
      if (nextState) {
        if (activeTab === 'settings') {
          const wantTop = isPriorityUpdate(nextState.updateState || curUpdateState);
          const movedToTop = wantTop && settingsUpdateCardPinnedTop === false;
          settingsUpdateCardPinnedTop = wantTop;
          curState = nextState;
          curUpdateState = nextState.updateState || curUpdateState;
          render({ resetScroll: movedToTop });
        } else {
          applyPanelState(nextState);
        }
      }
    } catch {}
    const remain = Math.max(0, 380 - (Date.now() - started));
    setTimeout(() => {
      isManualRefreshing = false;
      if (footerRefreshBtn) {
        footerRefreshBtn.disabled = false;
        footerRefreshBtn.classList.remove('is-spinning');
      }
      if (footerRefreshLbl) footerRefreshLbl.textContent = '刷新';
      updateHeaderAndFooter();
    }, remain);
  }

  footerStatusBtn.addEventListener('click', () => {
    void triggerManualRefresh();
  });

  if (footerRefreshBtn) {
    footerRefreshBtn.addEventListener('click', () => {
      void triggerManualRefresh();
    });
  }

  footerCloseBtn.addEventListener('click', () => {
    void api.closePanel();
  });

  // Hover tooltip on usage bar chart
  bodyEl.addEventListener('mouseover', (e) => {
    const col = e.target.closest('[data-bar-idx]');
    const tip = document.getElementById('usage-tooltip');
    if (!tip) return;
    if (!col) return;
    const idx = Number(col.getAttribute('data-bar-idx'));
    const bar = lastRenderedBars[idx];
    if (!bar) return;
    const hitStr = bar.cacheHitPct !== null && bar.cacheHitPct !== undefined ? `${bar.cacheHitPct}%` : '—';
    tip.innerHTML = `
      <div class="cs-tip-title gn-mono">${esc(bar.date)}</div>
      <div class="cs-tip-row"><span>总 Token</span><strong class="gn-mono">${fmtTok(bar.tokens)}</strong></div>
      <div class="cs-tip-row"><span>新输入</span><strong class="gn-mono">${fmtTok(bar.input)}</strong></div>
      <div class="cs-tip-row"><span>缓存读取</span><strong class="gn-mono">${fmtTok(bar.cache)}</strong></div>
      <div class="cs-tip-row"><span>缓存命中</span><strong class="gn-mono" style="color:#60a5fa;">${hitStr}</strong></div>
      <div class="cs-tip-row"><span>输出</span><strong class="gn-mono" style="color:#c4b5fd;">${fmtTok(bar.output)}</strong></div>
    `;
    const wrap = document.getElementById('usage-chart-wrap');
    if (wrap) {
      const wr = wrap.getBoundingClientRect();
      const cr = col.getBoundingClientRect();
      const center = cr.left - wr.left + cr.width / 2;
      const clamped = Math.max(96, Math.min(wr.width - 96, center));
      tip.style.left = `${Math.round(clamped)}px`;
    }
    tip.classList.add('is-visible');
  });

  bodyEl.addEventListener('mouseleave', () => {
    const tip = document.getElementById('usage-tooltip');
    if (tip) tip.classList.remove('is-visible');
  });

  bodyEl.addEventListener('mouseout', (e) => {
    const fromCol = e.target.closest('[data-bar-idx]');
    if (!fromCol) return;
    const toCol = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest('[data-bar-idx]') : null;
    if (!toCol) {
      const tip = document.getElementById('usage-tooltip');
      if (tip) tip.classList.remove('is-visible');
    }
  });

  // Main body click delegation
  bodyEl.addEventListener('click', (e) => {
    // 1. Dedicated pin button (pins/unpins catgirl bubble ONLY)
    const pinBtn = e.target.closest('[data-pin-btn]');
    if (pinBtn) {
      e.stopPropagation();
      const cid = pinBtn.getAttribute('data-pin-btn');
      const curPinned = curState && curState.snapshot && curState.snapshot.pinnedConvId;
      void api.pinConversation(curPinned === cid ? '' : cid);
      return;
    }

    // 2. Conversation row click (inspects details in panel ONLY)
    const selRow = e.target.closest('[data-select-conv]');
    if (selRow) {
      selectedConvId = selRow.getAttribute('data-select-conv') || '';
      renderConversationsTab();
      return;
    }

    // 3. Model group switcher
    const grpBtn = e.target.closest('[data-grp]');
    if (grpBtn) {
      selectedGroupKey = grpBtn.getAttribute('data-grp') || '';
      renderQuotaTab();
      return;
    }

    // 4. Usage range switcher (1d / 7d / 30d)
    const rangeBtn = e.target.closest('[data-usage-range]');
    if (rangeBtn) {
      usageRange = rangeBtn.getAttribute('data-usage-range') || '7d';
      renderQuotaTab();
      return;
    }

    // 5. Open observer for specific conversation
    const obsBtn = e.target.closest('[data-open-obs-id]');
    if (obsBtn) {
      void api.openObserver(obsBtn.getAttribute('data-open-obs-id') || '');
      return;
    }

    // 5b. Open validated agyreset / X announcement URL
    const resetUrlBtn = e.target.closest('[data-open-reset-url]');
    if (resetUrlBtn) {
      e.stopPropagation();
      void api.openResetUrl(resetUrlBtn.getAttribute('data-open-reset-url') || '');
      return;
    }

    // 6. Named actions
    const actEl = e.target.closest('[data-act]');
    if (actEl) {
      const act = actEl.getAttribute('data-act');
      if (act === 'go-conversations') {
        settingsUpdateCardPinnedTop = null;
        activeTab = 'conversations';
        render();
        void api.setPanelMode('conversations');
      } else if (act === 'open-observer') {
        const focusedId = curState && curState.snapshot && curState.snapshot.focusedConv ? curState.snapshot.focusedConv.id : '';
        void api.openObserver(focusedId);
      } else if (act === 'focus-agy') void api.focusAntigravity();
      else if (act === 'unpin') void api.pinConversation('');
      else if (act === 'check-update') void api.checkUpdate();
      else if (act === 'download-update') void api.downloadUpdate();
      else if (act === 'install-update') void api.installUpdate();
      else if (act === 'open-release') void api.openReleasePage();
      else if (act === 'preview-update-cue') void api.previewUpdateCue();
      else if (act === 'dismiss-update-cue') void api.previewUpdateCue('clear');
      else if (act === 'dismiss-reset-alert') void api.dismissResetAlert();
      else if (act === 'toggle-reset-expand') {
        resetIntelExpanded = !resetIntelExpanded;
        renderQuotaTab();
      } else if (act === 'refresh-quota-after-reset') {
        void triggerManualRefresh();
      } else if (act === 'refresh-global-reset') {
        e.stopPropagation();
        if (isResetRefreshing) return;
        isResetRefreshing = true;
        renderQuotaTab();
        void api.refreshGlobalReset().finally(() => {
          isResetRefreshing = false;
          if (activeTab === 'quota') renderQuotaTab();
        });
      }
      else if (act === 'add-dialogue') addDialogue();
      else if (act === 'reset-frames') void api.resetFrames('').then((r) => { if (r && r.prefs) { curPrefs = r.prefs; renderSettingsTab(); } });
      else if (act === 'toggle-sound') void savePatch({ soundEnabled: !curPrefs.soundEnabled }, true);
      else if (act === 'test-sound') api.testSound('poke');
      else if (act === 'pick-audio') void api.pickAudio().then((r) => { if (r && r.ok && r.prefs) { curPrefs = r.prefs; curAssets.customAudio = r.customAudio; renderSettingsTab(); } });
      else if (act === 'toggle-review-alert') void savePatch({ reviewAlertEnabled: curPrefs.reviewAlertEnabled === false }, true);
      else if (act === 'toggle-review-sound') {
        const next = curPrefs.reviewAlertSound === false;
        void savePatch({ reviewAlertSound: next }, true);
        if (next) api.testSound('review-alert');
      }
      else if (act === 'toggle-focus-agy') void savePatch({ focusAntigravityOnReviewClick: curPrefs.focusAntigravityOnReviewClick === false }, true);
      else if (act === 'toggle-turn-bubble') void savePatch({ turnCostBubble: curPrefs.turnCostBubble === false }, true);
      else if (act === 'toggle-easter') void savePatch({ completionEasterEgg: curPrefs.completionEasterEgg === false }, true);
      else if (act === 'toggle-done-sound') void savePatch({ completionSound: !curPrefs.completionSound }, true);
      else if (act === 'toggle-update-sound') {
        const next = curPrefs.updateCueSound === false;
        void savePatch({ updateCueSound: next }, true);
        if (next) api.testSound('update-alert');
      }
      else if (act === 'toggle-reset-monitor') void savePatch({ globalResetMonitorEnabled: curPrefs.globalResetMonitorEnabled === false }, true);
      else if (act === 'toggle-reset-sound') {
        const next = curPrefs.globalResetSound === false;
        void savePatch({ globalResetSound: next }, true);
        if (next) api.testSound('update-alert');
      }
      else if (act === 'toggle-fs-hide') void savePatch({ fullscreenHide: curPrefs.fullscreenHide === false }, true);
      else if (act === 'toggle-fs-review') void savePatch({ allowReviewInFullscreen: curPrefs.allowReviewInFullscreen === false }, true);
      else if (act === 'toggle-autolaunch') void savePatch({ autoLaunch: !curPrefs.autoLaunch }, true);
      return;
    }

    // 7. Settings chips
    const bsEl = e.target.closest('[data-bubble-size]');
    if (bsEl) {
      void savePatch({ bubbleScale: Number(bsEl.getAttribute('data-bubble-size')) }, true);
      return;
    }

    const bStepEl = e.target.closest('[data-bubble-step]');
    if (bStepEl) {
      const cur = Number(curPrefs.bubbleScale) || 1;
      const next = Math.max(0.65, Math.min(1.6, Math.round((cur + Number(bStepEl.getAttribute('data-bubble-step'))) * 100) / 100));
      void savePatch({ bubbleScale: next }, true);
      return;
    }

    const bStyleEl = e.target.closest('[data-bubble-style]');
    if (bStyleEl) {
      const st = bStyleEl.getAttribute('data-bubble-style') === 'text' ? 'text' : 'bars';
      void savePatch({ bubbleStyle: st }, true);
      return;
    }

    const bAutoEl = e.target.closest('[data-bubble-autohide]');
    if (bAutoEl) {
      void savePatch({ bubbleAutoHideSec: Number(bAutoEl.getAttribute('data-bubble-autohide')) }, true);
      return;
    }

    const skinEl = e.target.closest('[data-skin]');
    if (skinEl) {
      void savePatch({ skin: skinEl.getAttribute('data-skin') }, true);
      return;
    }

    const pfEl = e.target.closest('[data-pick-frame]');
    if (pfEl) {
      void api.pickFrame(pfEl.getAttribute('data-pick-frame')).then((r) => {
        if (r && r.ok && r.prefs) {
          curPrefs = r.prefs;
          renderSettingsTab();
        }
      });
      return;
    }

    const delEl = e.target.closest('[data-del-dialogue]');
    if (delEl) {
      const idx = Number(delEl.getAttribute('data-del-dialogue'));
      const prev = Array.isArray(curPrefs.customDialogues) ? curPrefs.customDialogues : [];
      if (Number.isInteger(idx) && idx >= 0 && idx < prev.length) {
        void savePatch({ customDialogues: prev.filter((_, i) => i !== idx) }, true);
      }
      return;
    }

    const ssEl = e.target.closest('[data-soundset]');
    if (ssEl) {
      void savePatch({ soundSet: ssEl.getAttribute('data-soundset'), soundEnabled: true }, true).then(() => {
        api.testSound('poke');
      });
      return;
    }

    const cornerEl = e.target.closest('[data-corner]');
    if (cornerEl) {
      const [vAnchor, hAnchor] = cornerEl.getAttribute('data-corner').split('-');
      void savePatch({
        anchor: {
          v: 2,
          displayId: null,
          hAnchor: hAnchor === 'left' ? 'left' : 'right',
          hDist: 0,
          vAnchor: vAnchor === 'top' ? 'top' : 'bottom',
          vDist: 0
        }
      }, true);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.target && e.target.id === 'gn-dialogue-input' && e.key === 'Enter') {
      e.preventDefault();
      addDialogue();
    } else if (e.key === 'Escape') {
      void api.closePanel();
    }
  });

  bodyEl.addEventListener('input', (e) => {
    const r = e.target.closest('[data-range]');
    if (!r) return;
    const kind = r.getAttribute('data-range');
    const val = Number(r.value);
    if (kind === 'size') {
      const lbl = bodyEl.querySelector('[data-val="size"]');
      if (lbl) lbl.textContent = `${val}px`;
      api.previewSize(val);
    } else if (kind === 'opacity') {
      const lbl = bodyEl.querySelector('[data-val="opacity"]');
      if (lbl) lbl.textContent = `${val}%`;
      api.previewOpacity(Math.round(val) / 100);
    } else if (kind === 'volume') {
      const lbl = bodyEl.querySelector('[data-val="volume"]');
      if (lbl) lbl.textContent = `${val}%`;
    }
  });

  bodyEl.addEventListener('change', (e) => {
    const r = e.target.closest('[data-range]');
    if (!r) return;
    const kind = r.getAttribute('data-range');
    const val = Number(r.value);
    if (kind === 'size') void savePatch({ size: val }, false);
    else if (kind === 'opacity') void savePatch({ opacity: Math.round(val) / 100 }, false);
    else if (kind === 'volume') void savePatch({ volume: Math.round(val) / 100 }, false);
  });

  api.onPrefs((p) => {
    curPrefs = p || curPrefs;
    updateHeaderAndFooter();
  });

  api.onAssets((a) => {
    curAssets = a || curAssets;
  });

  function applyPanelState(st) {
    const prevMode = curState && curState.panelMode;
    const prevTab = activeTab;
    curState = st;
    if (st && !st.panelMode) {
      // Panel closed/hidden: reset update-card placement lock so next entry into Settings re-evaluates top pinning
      settingsUpdateCardPinnedTop = null;
      curUpdateState = st.updateState || curUpdateState;
      updateHeaderAndFooter();
      return;
    }
    if (st && st.panelMode && st.panelMode !== prevMode) {
      activeTab = normalizeTab(st.panelMode);
    }
    const enteringSettings = activeTab === 'settings' && (prevTab !== 'settings' || prevMode !== 'settings');
    if (enteringSettings) {
      settingsUpdateCardPinnedTop = null;
    } else if (activeTab !== 'settings') {
      settingsUpdateCardPinnedTop = null;
    }
    if (st && (activeTab !== 'settings' || enteringSettings)) {
      curUpdateState = st.updateState || curUpdateState;
      render({ resetScroll: enteringSettings });
    } else {
      applyUpdateState(st?.updateState);
      updateHeaderAndFooter();
    }
  }

  api.onState(applyPanelState);
  api.onUpdateState(applyUpdateState);

  api.getBoot().then((boot) => {
    if (!boot || !boot.ok) return;
    curPrefs = boot.prefs || {};
    curAssets = boot.assets || {};
    curState = curState || boot.state || null;
    curUpdateState = curUpdateState || curState?.updateState || null;
    if (curState && curState.panelMode) {
      activeTab = normalizeTab(curState.panelMode);
    }
    render();
  });
})();
