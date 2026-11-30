(function () {
  function fmtTok(n) {
    const v = Number(n) || 0;
    if (v <= 0) return '0';
    if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(v >= 10_000_000 ? 1 : 2).replace(/\.0+$/, '')}M`;
    if (v >= 1_000) return `${(v / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
    return String(Math.round(v));
  }

  function fmtResetCountdown(isoOrMs) {
    const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs || '');
    if (!ms || !Number.isFinite(ms)) return '';
    const diff = Math.max(0, ms - Date.now());
    if (diff <= 0) return '即将重置';
    const mins = Math.floor(diff / 60000);
    const hrs = Math.floor(mins / 60);
    const days = Math.floor(hrs / 24);
    if (days > 0) return `${days}天${hrs % 24}小时后重置`;
    if (hrs > 0) return `${hrs}小时${mins % 60}分后重置`;
    return `${Math.max(1, mins)}分钟后重置`;
  }

  function fmtResetCompact(isoOrMs) {
    const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs || '');
    if (!ms || !Number.isFinite(ms)) return '';
    const diff = Math.max(0, ms - Date.now());
    if (diff <= 0) return '即将重置';
    const mins = Math.floor(diff / 60000);
    const hrs = Math.floor(mins / 60);
    const days = Math.floor(hrs / 24);
    if (days > 0) return `${days}d${hrs % 24}h`;
    if (hrs > 0) return `${hrs}h${mins % 60}m`;
    return `${Math.max(1, mins)}m`;
  }

  function fmtResetClock(isoOrMs) {
    const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs || '');
    if (!ms || !Number.isFinite(ms)) return '';
    const d = new Date(ms);
    const now = new Date();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) return `${hh}:${mm}`;
    return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
  }

  function fmtRelativeAgo(ms) {
    const t = Number(ms) || 0;
    if (!t) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - t) / 1000));
    if (diffSec < 15) return '刚刚';
    if (diffSec < 60) return `${diffSec}秒前`;
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}分钟前`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}小时前`;
    return `${Math.floor(hrs / 24)}天前`;
  }

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function pctColor(pct, invertForRemaining = false) {
    const val = Number(pct) || 0;
    if (invertForRemaining) {
      if (val <= 15) return '#ef4444';
      if (val <= 35) return '#f59e0b';
      return '#10b981';
    }
    if (val >= 90) return '#ef4444';
    if (val >= 78) return '#f97316';
    if (val >= 62) return '#eab308';
    return '#10b981';
  }

  function selectQuotaMetrics(snapshot) {
    const conv = snapshot && snapshot.focusedConv;
    const quota = snapshot && snapshot.quota;
    const groups = (quota && Array.isArray(quota.groups)) ? quota.groups : [];
    const activeModel = (conv && conv.modelLabel) || '';
    const activeGrp = (activeModel && /claude|gpt|opus|sonnet|haiku/i.test(activeModel)
      ? groups.find((g) => /claude/i.test(g.label || g.key || ''))
      : groups.find((g) => /gemini/i.test(g.label || g.key || '') && !/argon/i.test(g.label || g.key || ''))) || groups[0] || null;
    const buckets = activeGrp && Array.isArray(activeGrp.buckets) ? activeGrp.buckets : [];
    const fiveH = buckets.find((b) => b.windowKind === '5h') || buckets[0] || null;
    const weekly = buckets.find((b) => b.windowKind === 'weekly') || null;
    return { conv, quota, groups, activeGrp, fiveH, weekly };
  }

  window.NekoFmt = {
    fmtTok,
    fmtResetCountdown,
    fmtResetCompact,
    fmtResetClock,
    fmtRelativeAgo,
    esc,
    pctColor,
    selectQuotaMetrics
  };
})();
