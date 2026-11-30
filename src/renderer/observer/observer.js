(function () {
  const api = window.nekoDesktop;
  const { fmtTok, fmtResetCountdown, esc, pctColor } = window.NekoFmt;

  const connPill = document.getElementById('conn-pill');
  const convSelect = document.getElementById('conv-select');
  const obsBody = document.getElementById('obs-body');
  const btnRefresh = document.getElementById('btn-refresh');
  const btnFocusAgy = document.getElementById('btn-focus-agy');

  let curState = null;
  let selectedConvId = '';
  let breakdown = null;

  async function loadBreakdown(convId) {
    if (!convId) {
      breakdown = null;
      render();
      return;
    }
    try {
      const bd = await api.getBreakdown(convId);
      if (selectedConvId === convId) {
        breakdown = bd;
        render();
      }
    } catch {}
  }

  function render() {
    if (!curState) return;
    const snap = curState.snapshot || {};
    const convs = Array.isArray(snap.conversations) ? snap.conversations : [];
    const isOffline = snap.connectionState === 'offline';

    connPill.className = `obs-pill ${isOffline ? 'is-offline' : ''}`;
    connPill.textContent = isOffline ? '离线 · 本地缓存与历史' : '在线 · Language Server';

    if (!selectedConvId && snap.focusedConv && snap.focusedConv.id) {
      selectedConvId = snap.focusedConv.id;
      void loadBreakdown(selectedConvId);
    }

    const optsHtml = convs.length > 0
      ? convs.map((c) => {
          const icon = c.phase === 'waiting' ? '⚠️ ' : (c.phase === 'running' ? '⚡ ' : '');
          const proj = c.projectName && c.projectName !== c.title ? `[${c.projectName}] ` : '';
          const pctStr = c.contextPct !== null && c.contextPct !== undefined ? ` · ${c.contextPct}%` : '';
          return `<option value="${esc(c.id)}" ${c.id === selectedConvId ? 'selected' : ''}>${icon}${esc(proj)}${esc(c.title)} (${c.rounds}轮 ${c.steps}步${pctStr})</option>`;
        }).join('')
      : `<option value="">暂无会话记录</option>`;

    if (convSelect.__optsHtml !== optsHtml) {
      convSelect.__optsHtml = optsHtml;
      convSelect.innerHTML = optsHtml;
    }
    if (convSelect.value !== selectedConvId && selectedConvId) {
      convSelect.value = selectedConvId;
    }

    const activeSummary = convs.find((c) => c.id === selectedConvId) || snap.focusedConv || null;
    const bd = (breakdown && (!selectedConvId || breakdown.id === selectedConvId)) ? breakdown : null;

    const curTok = (bd && bd.currentTokens) || (activeSummary && activeSummary.contextTokens) || 0;
    const maxTok = (bd && bd.observedCeiling) || (activeSummary && activeSummary.contextMaxTokens) || 0;
    const pct = maxTok > 0 ? Math.min(100, Math.round((curTok / maxTok) * 1000) / 10) : 0;
    const rounds = (bd && bd.rounds) ?? (activeSummary && activeSummary.rounds) ?? 0;
    const steps = (bd && bd.steps) ?? (activeSummary && activeSummary.steps) ?? 0;
    const hitRaw = (bd && bd.cacheHitPct !== undefined) ? bd.cacheHitPct : (activeSummary ? activeSummary.cacheHitPct : null);
    const hitStr = hitRaw !== null && hitRaw !== undefined ? `${hitRaw}%` : '—';
    const spd = (bd && bd.tokPerSec) || (activeSummary && activeSummary.tokPerSec) || 0;

    const srvGroups = (bd && bd.serverTokenBreakdown && bd.serverTokenBreakdown.groups) ||
      (activeSummary && activeSummary.tokenBreakdown && activeSummary.tokenBreakdown.groups) || [];
    const cats = (bd && Array.isArray(bd.categories)) ? bd.categories : [];
    const skills = (bd && Array.isArray(bd.activeSkills)) ? bd.activeSkills : [];
    const heavy = (bd && Array.isArray(bd.heaviestSteps)) ? bd.heaviestSteps : [];
    const topFiles = (bd && Array.isArray(bd.topFiles)) ? bd.topFiles : [];

    const quota = snap.quota;
    const groups = (quota && Array.isArray(quota.groups)) ? quota.groups : [];
    const isCachedQuota = Boolean(quota && quota.isCached);

    const usage = snap.usageStats || null;
    let usageHtml = '';
    if (usage && Array.isArray(usage.days)) {
      const maxDay = Math.max(1, ...usage.days.map((d) => d.tokens || 0));
      usageHtml = `
        <div class="gn-box">
          <div class="gn-box-title">
            <span>📈 本地 7 日 Token 用量统计（离线可用）</span>
            <span class="gn-mono" style="font-size:11px;opacity:.8;">
              今日 ${fmtTok(usage.todayTokens)} · 7日 ${fmtTok(usage.weekTokens)} · 累计 ${usage.sessionCount} 会话
            </span>
          </div>
          <div class="gn-chart-bars">
            ${usage.days.map((d) => {
              const hPct = Math.max(4, Math.round(((d.tokens || 0) / maxDay) * 100));
              return `
                <div class="gn-chart-col" title="${esc(d.date)}: ${fmtTok(d.tokens)} tok">
                  <div class="gn-chart-val gn-mono">${d.tokens > 0 ? fmtTok(d.tokens) : ''}</div>
                  <div class="gn-chart-bar" style="height:${d.tokens > 0 ? hPct : 4}%;opacity:${d.tokens > 0 ? 1 : 0.25};"></div>
                  <div class="gn-chart-day gn-mono">${esc(d.label)}</div>
                </div>`;
            }).join('')}
          </div>
        </div>`;
    }

    const html = `
      <div class="gn-stat-cards">
        <div class="gn-box">
          <div class="gn-kv-k">轮次 / 步数</div>
          <div class="gn-kv-v gn-mono">${rounds} 轮 ${steps} 步</div>
        </div>
        <div class="gn-box">
          <div class="gn-kv-k">上下文占用</div>
          <div class="gn-kv-v gn-mono" style="color:${pctColor(pct, false)};">${fmtTok(curTok)} / ${maxTok ? fmtTok(maxTok) : '?'} (${pct}%)</div>
        </div>
        <div class="gn-box">
          <div class="gn-kv-k">精准缓存命中率</div>
          <div class="gn-kv-v gn-mono" style="color:#38bdf8;">${hitStr}</div>
        </div>
        <div class="gn-box">
          <div class="gn-kv-k">实时生成速度</div>
          <div class="gn-kv-v gn-mono">${spd} tok/s</div>
        </div>
      </div>

      ${srvGroups.length > 0 ? `
        <div class="gn-box">
          <div class="gn-box-title"><span>🧠 服务端上下文精准构成 (Language Server)</span><span class="gn-mono">${fmtTok(curTok)} tok</span></div>
          ${srvGroups.map((g) => {
            const gp = curTok > 0 ? Math.min(100, Math.round((g.numTokens / curTok) * 1000) / 10) : 0;
            return `
              <div class="gn-bar-row">
                <div class="gn-bar-meta"><span>${esc(g.name)}</span><span class="gn-mono">${fmtTok(g.numTokens)} tok (${gp}%)</span></div>
                <div class="gn-bar-track"><div class="gn-bar-fill" style="width:${Math.max(2, gp)}%;background:#8b5cf6;"></div></div>
              </div>`;
          }).join('')}
        </div>
      ` : ''}

      ${groups.length > 0 ? `
        <div class="gn-box">
          <div class="gn-box-title">
            <span>⚡ 模型剩余额度与重置倒计时${isCachedQuota ? ' (离线缓存)' : ''}</span>
            <span style="font-size:11px;opacity:.75;">${esc((activeSummary && activeSummary.modelLabel) || '')}</span>
          </div>
          <div class="gn-quota-grid">
            ${groups.map((g) => `
              <div class="gn-quota-card">
                <div style="font-size:12px;font-weight:700;margin-bottom:6px;">${esc(g.label)}</div>
                ${(g.buckets || []).map((b) => {
                  const rem = b.remainingPct ?? 0;
                  const col = pctColor(rem, true);
                  return `
                    <div class="gn-bar-row">
                      <div class="gn-bar-meta"><span>${esc(b.windowLabel)}</span><span class="gn-mono" style="color:${col};font-weight:700;">剩 ${rem}%</span></div>
                      <div class="gn-bar-track"><div class="gn-bar-fill" style="width:${Math.max(2, rem)}%;background:${col};"></div></div>
                      <div style="font-size:10px;opacity:.65;text-align:right;margin-top:2px;">${esc(fmtResetCountdown(b.resetMs || b.resetAtIso || b.resetAtMs))}</div>
                    </div>`;
                }).join('')}
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}

      ${usageHtml}

      <div class="gn-grid-2">
        <div class="gn-box">
          <div class="gn-box-title"><span>🛠 活跃窗口工具消耗</span></div>
          ${cats.length > 0 ? cats.map((c) => `
            <div class="gn-row-line">
              <span>${esc(c.label)} (${c.count})</span>
              <span class="gn-mono" style="opacity:.85;">~${fmtTok(c.estTokens)} tok</span>
            </div>
          `).join('') : '<div style="font-size:11.5px;opacity:.6;">暂无活跃工具调用记录</div>'}
        </div>

        <div class="gn-box">
          <div class="gn-box-title"><span>📚 已加载技能与压缩状态</span><span>压缩 ${(bd && bd.compactCount) ?? (activeSummary && activeSummary.compactions) ?? 0} 次</span></div>
          ${skills.length > 0 ? skills.map((s) => `
            <div class="gn-row-line"><span>${esc(s.name)}</span><span class="gn-mono">~${fmtTok(s.estTokens)} tok</span></div>
          `).join('') : '<div style="font-size:11.5px;opacity:.6;">当前窗口未额外加载 SKILL.md</div>'}
        </div>
      </div>

      ${heavy.length > 0 ? `
        <div class="gn-box">
          <div class="gn-box-title"><span>🏋 最重步骤 Top 5</span></div>
          ${heavy.map((s, i) => `
            <div class="gn-row-line">
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">#${i + 1} [${esc(s.tool)}] ${esc(s.target)}</span>
              <span class="gn-mono" style="flex-shrink:0;">~${fmtTok(s.estTokens)} tok</span>
            </div>
          `).join('')}
        </div>
      ` : ''}

      ${topFiles.length > 0 ? `
        <div class="gn-box">
          <div class="gn-box-title"><span>📄 高频读写文件</span></div>
          ${topFiles.map((f) => `
            <div class="gn-row-line">
              <span class="gn-mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(f.label)} (读${f.readCount}/写${f.editCount})</span>
              <span class="gn-mono" style="flex-shrink:0;">~${fmtTok(f.estTokens)} tok</span>
            </div>
          `).join('')}
        </div>
      ` : ''}

      <div style="font-size:11px;opacity:.68;display:flex;justify-content:space-between;align-items:center;">
        <span>独立桌面版反重力观察窗口 · Antigravity 内原有输入框下方统计栏仍完整保留</span>
        <span class="gn-mono">总输入 ${fmtTok((bd && bd.totalInputTokens) ?? (activeSummary && activeSummary.inputTokens) ?? 0)} · 缓存 ${fmtTok((bd && bd.totalCacheReadTokens) ?? (activeSummary && activeSummary.cacheReadTokens) ?? 0)} · 输出 ${fmtTok((bd && bd.totalOutputTokens) ?? (activeSummary && activeSummary.outputTokens) ?? 0)}</span>
      </div>
    `;

    if (obsBody.__html !== html) {
      const prevScroll = obsBody.scrollTop || 0;
      obsBody.__html = html;
      obsBody.innerHTML = html;
      obsBody.scrollTop = prevScroll;
    }
  }

  convSelect.addEventListener('change', () => {
    selectedConvId = convSelect.value || '';
    breakdown = null;
    render();
    if (selectedConvId) void loadBreakdown(selectedConvId);
  });

  btnRefresh.addEventListener('click', async () => {
    await api.refreshNow();
    if (selectedConvId) await loadBreakdown(selectedConvId);
  });

  btnFocusAgy.addEventListener('click', () => {
    void api.focusAntigravity();
  });

  api.onState((st) => {
    curState = st;
    render();
  });

  api.onObserverTarget((target) => {
    if (target && target.convId) {
      selectedConvId = target.convId;
      breakdown = null;
      render();
      void loadBreakdown(selectedConvId);
    }
  });

  api.getBoot().then((boot) => {
    if (!boot || !boot.ok) return;
    curState = boot.state || null;
    render();
  });
})();
