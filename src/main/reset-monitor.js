'use strict';

const https = require('node:https');

const DEFAULT_API_BASE = 'https://agyreset.com/openapi/v1';
const DEFAULT_SITE_URL = 'https://agyreset.com/zh';
const DEFAULT_INITIAL_DELAY_MS = 6000;
const DEFAULT_POLL_INTERVAL_MS = 10 * 60 * 1000;
const DEFAULT_JITTER_MS = 45 * 1000;
const LOW_QUOTA_BACKOFF_MS = 25 * 60 * 1000;
const MIN_RATE_LIMIT_BACKOFF_MS = 5 * 60 * 1000;
const MAX_RATE_LIMIT_BACKOFF_MS = 65 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 8000;
const MAX_RESPONSE_BYTES = 512 * 1024;

function parseUrlSafe(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    return new URL(raw.trim());
  } catch {
    return null;
  }
}

function sanitizeExternalUrl(raw, allowedHosts = []) {
  const parsed = parseUrlSafe(raw);
  if (!parsed || parsed.protocol !== 'https:') return '';
  if (allowedHosts.length > 0) {
    const host = parsed.hostname.toLowerCase();
    const ok = allowedHosts.some((h) => host === h || host.endsWith('.' + h));
    if (!ok) return '';
  }
  return parsed.href;
}

function resolveLocalTimeZone() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && /^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)*$/.test(tz)) {
      return tz;
    }
  } catch {}
  return 'Asia/Shanghai';
}

function parseIsoMs(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function normalizeResetRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.signalId || raw.id || '').trim().slice(0, 128);
  if (!id) return null;

  const kind = raw.kind === 'reset_scheduled' ? 'reset_scheduled' : 'reset_completed';
  const resetType = raw.resetType === 'banked' ? 'banked' : 'global';
  const announcedAt = typeof raw.announcedAt === 'string' ? raw.announcedAt : null;
  const effectiveAt = typeof raw.effectiveAt === 'string' ? raw.effectiveAt : null;
  const text = String(raw.text || '').trim().slice(0, 1200);
  const translatedText = String(raw.translatedText || '').trim().slice(0, 1200);
  const displayText = translatedText || text;

  const swRaw = raw.scheduleWindow && typeof raw.scheduleWindow === 'object' ? raw.scheduleWindow : null;
  const scheduleWindow = swRaw && (swRaw.startAt || swRaw.endAt)
    ? {
      startAt: typeof swRaw.startAt === 'string' ? swRaw.startAt : null,
      endAt: typeof swRaw.endAt === 'string' ? swRaw.endAt : null
    }
    : null;

  const scopeRaw = raw.scope && typeof raw.scope === 'object' ? raw.scope : {};
  const modelScope = typeof scopeRaw.modelScope === 'string' ? scopeRaw.modelScope.trim() : '';
  const plans = Array.isArray(scopeRaw.plans)
    ? scopeRaw.plans.map((p) => String(p || '').trim()).filter(Boolean).slice(0, 8)
    : [];

  const detailUrl = sanitizeExternalUrl(raw.detailUrl, ['agyreset.com']) || DEFAULT_SITE_URL;
  const sourceUrl = sanitizeExternalUrl(raw.source && raw.source.url, ['x.com', 'twitter.com', 'agyreset.com']);

  return {
    id,
    postId: String(raw.id || (raw.source && raw.source.postId) || '').trim().slice(0, 64),
    kind,
    resetType,
    announcedAt,
    announcedMs: parseIsoMs(announcedAt),
    effectiveAt,
    effectiveMs: parseIsoMs(effectiveAt),
    scheduleWindow,
    schedulePrecision: typeof raw.schedulePrecision === 'string' ? raw.schedulePrecision : null,
    scheduleState: typeof raw.scheduleState === 'string' ? raw.scheduleState : null,
    text,
    translatedText,
    displayText,
    authorName: String((raw.author && (raw.author.displayName || raw.author.handle)) || '').trim().slice(0, 64),
    authorHandle: String((raw.author && raw.author.handle) || '').trim().slice(0, 64),
    modelScope,
    plans,
    confidence: Number.isFinite(Number(raw.confidence)) ? Number(raw.confidence) : null,
    detailUrl,
    sourceUrl
  };
}

function formatScopeLabel(modelScope) {
  const s = String(modelScope || '').trim().toLowerCase();
  if (!s || s === 'unknown') return '';
  if (s === 'all') return '全模型';
  if (s === 'gemini') return 'Gemini';
  if (s === 'claude') return 'Claude';
  return modelScope;
}

function formatScheduleLabel(record, nowMs = Date.now()) {
  if (!record) return '';
  const targetMs = record.effectiveMs
    || parseIsoMs(record.scheduleWindow && record.scheduleWindow.startAt)
    || record.announcedMs;
  if (!targetMs) return '';
  const diffMin = Math.round((targetMs - nowMs) / 60000);
  if (diffMin > 0 && diffMin < 60) return `约 ${diffMin} 分钟后`;
  if (diffMin >= 60 && diffMin < 24 * 60) {
    const h = Math.floor(diffMin / 60);
    const m = diffMin % 60;
    return m > 0 ? `约 ${h}小时${m}分后` : `约 ${h} 小时后`;
  }
  const d = new Date(targetMs);
  if (Number.isNaN(d.getTime())) return '';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  if (record.schedulePrecision === 'date') return `${mm}-${dd}`;
  return `${mm}-${dd} ${hh}:${mi}`;
}

function parseRetryAfterMs(retryAfterHeader, rateLimitResetHeader, nowMs = Date.now()) {
  if (retryAfterHeader) {
    const secs = Number(retryAfterHeader);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.max(MIN_RATE_LIMIT_BACKOFF_MS, Math.min(MAX_RATE_LIMIT_BACKOFF_MS, Math.round(secs * 1000)));
    }
    const dateMs = Date.parse(retryAfterHeader);
    if (Number.isFinite(dateMs) && dateMs > nowMs) {
      return Math.max(MIN_RATE_LIMIT_BACKOFF_MS, Math.min(MAX_RATE_LIMIT_BACKOFF_MS, dateMs - nowMs));
    }
  }
  const resetMs = parseIsoMs(rateLimitResetHeader);
  if (resetMs && resetMs > nowMs) {
    return Math.max(MIN_RATE_LIMIT_BACKOFF_MS, Math.min(MAX_RATE_LIMIT_BACKOFF_MS, resetMs - nowMs + 5000));
  }
  return 15 * 60 * 1000;
}

function getHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return Array.isArray(v) ? v[0] : v;
  }
  return null;
}

function defaultHttpsGet(url, signal) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      signal,
      headers: { Accept: 'application/json', 'User-Agent': 'Antigravity-Neko' }
    }, (res) => {
      res.on('error', reject);
      const status = res.statusCode || 0;
      res.setEncoding('utf8');
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
        if (body.length > MAX_RESPONSE_BYTES) {
          req.destroy(new Error('agyreset 响应过大'));
        }
      });
      res.on('end', () => {
        resolve({ status, headers: res.headers || {}, body });
      });
    });
    req.on('error', reject);
  });
}

async function fetchJsonWithHeaders(url, fetchImpl) {
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  try {
    if (typeof fetchImpl === 'function') {
      const res = await fetchImpl(url, {
        method: 'GET',
        redirect: 'follow',
        signal,
        headers: { Accept: 'application/json', 'User-Agent': 'Antigravity-Neko' }
      });
      const status = Number(res && res.status) || 0;
      const body = typeof res.text === 'function' ? await res.text() : '';
      if (body.length > MAX_RESPONSE_BYTES) {
        throw new Error('agyreset 响应过大');
      }
      return { status, headers: res.headers || {}, body };
    }
    return await defaultHttpsGet(url, signal);
  } catch (err) {
    if (signal.aborted) throw new Error('agyreset request timeout', { cause: err });
    throw err;
  }
}

function isPendingSchedule(record) {
  if (!record || record.kind !== 'reset_scheduled') return false;
  const st = String(record.scheduleState || '').toLowerCase();
  return st !== 'fulfilled' && st !== 'cancelled' && st !== 'canceled' && st !== 'expired';
}

function buildRecordAlertSummary(record, nowMs = Date.now()) {
  if (!record) return '';
  const scope = formatScopeLabel(record.modelScope);
  const scopeBit = scope ? `（${scope}）` : '';
  if (record.kind === 'reset_scheduled') {
    const when = formatScheduleLabel(record, nowMs);
    return `官方预告全局重置${scopeBit}${when ? ` · 预计 ${when}` : ''}`;
  }
  if (record.resetType === 'banked') {
    return `官方已确认 Banked 额度重置${scopeBit}`;
  }
  return `官方已确认全局重置${scopeBit}`;
}

class GlobalResetMonitor {
  constructor({
    apiBase = DEFAULT_API_BASE,
    timeZone = resolveLocalTimeZone(),
    fetchImpl = null,
    now = () => Date.now(),
    random = () => Math.random(),
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    initialDelayMs = DEFAULT_INITIAL_DELAY_MS,
    jitterMs = DEFAULT_JITTER_MS,
    onUpdate = () => {}
  } = {}) {
    this.apiBase = String(apiBase || DEFAULT_API_BASE).replace(/\/+$/, '');
    this.timeZone = timeZone || 'Asia/Shanghai';
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.random = random;
    this.pollIntervalMs = pollIntervalMs;
    this.initialDelayMs = initialDelayMs;
    this.jitterMs = jitterMs;
    this.onUpdate = onUpdate;

    this.enabled = true;
    this.timer = null;
    this.inFlight = null;
    this.rateLimitedUntilMs = 0;
    this.lowQuotaBackoff = false;
    this.lastManualCheckMs = 0;

    this.state = {
      status: 'idle', // 'idle' | 'ok' | 'rate-limited' | 'error'
      latestGlobal: null,
      latestBanked: null,
      nextScheduled: null,
      checkedAt: null,
      error: '',
      rateLimitRemaining: null,
      rateLimitResetAt: null,
      siteUrl: DEFAULT_SITE_URL
    };
  }

  getState() {
    return { ...this.state };
  }

  getStatusUrl() {
    const qs = new URLSearchParams({
      lang: 'zh-CN',
      timeZone: this.timeZone
    });
    return `${this.apiBase}/status?${qs.toString()}`;
  }

  setEnabled(enabled) {
    const next = enabled !== false;
    if (this.enabled === next) return;
    this.enabled = next;
    if (!next) {
      this.stop();
    } else {
      this.start();
    }
  }

  start() {
    if (!this.enabled) return;
    this.stop();
    const delay = Math.max(0, Number(this.initialDelayMs) || 0);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.poll({ silent: true });
    }, delay);
    if (this.timer && typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  _scheduleNext(delayMs) {
    this.stop();
    if (!this.enabled) return;
    const base = Number.isFinite(delayMs) ? delayMs : this.pollIntervalMs;
    const jitter = this.jitterMs > 0 ? Math.round(this.random() * this.jitterMs) : 0;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.poll({ silent: true });
    }, Math.max(1000, base + jitter));
    if (this.timer && typeof this.timer.unref === 'function') this.timer.unref();
  }

  async poll({ silent = true, force = false } = {}) {
    if (!this.enabled && !force) return { ok: false, skipped: true, state: this.getState() };
    if (this.inFlight) return this.inFlight;

    const nowMs = this.now();
    if (nowMs < this.rateLimitedUntilMs) {
      const waitMs = this.rateLimitedUntilMs - nowMs;
      this._scheduleNext(waitMs);
      return { ok: false, rateLimited: true, state: this.getState() };
    }
    if (!silent && !force && this.lastManualCheckMs > 0 && nowMs - this.lastManualCheckMs < 15_000) {
      return { ok: true, cached: true, state: this.getState() };
    }
    if (!silent) this.lastManualCheckMs = nowMs;

    this.inFlight = (async () => {
      let nextDelay = this.pollIntervalMs;
      try {
        const { status, headers, body } = await fetchJsonWithHeaders(this.getStatusUrl(), this.fetchImpl);
        const remRaw = getHeader(headers, 'x-ratelimit-remaining');
        const resetHeader = getHeader(headers, 'x-ratelimit-reset');
        const retryHeader = getHeader(headers, 'retry-after');
        const rateLimitRemaining = remRaw !== null && Number.isFinite(Number(remRaw)) ? Number(remRaw) : null;

        if (status === 429) {
          const backoffMs = parseRetryAfterMs(retryHeader, resetHeader, this.now());
          this.rateLimitedUntilMs = this.now() + backoffMs;
          nextDelay = backoffMs;
          this.state = {
            ...this.state,
            status: 'rate-limited',
            checkedAt: this.now(),
            error: 'agyreset 请求频次受限，稍后自动重试',
            rateLimitRemaining: 0,
            rateLimitResetAt: resetHeader || new Date(this.rateLimitedUntilMs).toISOString()
          };
          this.onUpdate(this.getState(), { silent, ok: false });
          return { ok: false, rateLimited: true, state: this.getState() };
        }

        if (status !== 200) {
          throw new Error(`agyreset HTTP ${status}`);
        }

        let parsed = null;
        try {
          parsed = body ? JSON.parse(body) : null;
        } catch {
          throw new Error('agyreset 返回 JSON 无效');
        }
        if (!parsed || parsed.ok !== true || !parsed.data || typeof parsed.data !== 'object') {
          throw new Error('agyreset 返回结构无效');
        }

        const data = parsed.data;
        const latestGlobal = normalizeResetRecord(data.latestGlobal);
        const latestBanked = normalizeResetRecord(data.latestBanked);
        const rawScheduled = normalizeResetRecord(data.nextScheduled);
        const nextScheduled = isPendingSchedule(rawScheduled) ? rawScheduled : null;

        this.rateLimitedUntilMs = 0;
        this.lowQuotaBackoff = rateLimitRemaining !== null && rateLimitRemaining <= 5;
        if (this.lowQuotaBackoff) {
          nextDelay = Math.max(this.pollIntervalMs, LOW_QUOTA_BACKOFF_MS);
        }

        this.state = {
          ...this.state,
          status: 'ok',
          latestGlobal,
          latestBanked,
          nextScheduled,
          checkedAt: this.now(),
          error: '',
          rateLimitRemaining,
          rateLimitResetAt: resetHeader || null
        };
        this.onUpdate(this.getState(), { silent, ok: true });
        return { ok: true, state: this.getState() };
      } catch (err) {
        this.state = {
          ...this.state,
          status: 'error',
          checkedAt: this.now(),
          error: err && err.message ? String(err.message).slice(0, 80) : '无法连接 agyreset.com'
        };
        this.onUpdate(this.getState(), { silent, ok: false });
        return { ok: false, error: this.state.error, state: this.getState() };
      } finally {
        this.inFlight = null;
        if (this.enabled) this._scheduleNext(nextDelay);
      }
    })();

    return this.inFlight;
  }
}

/**
 * Evaluates a freshly fetched agyreset status against persisted seen/baseline IDs.
 * - First successful fetch silently baselines historical completed resets so old events
 *   never jump-scare the user, while still surfacing an active upcoming `nextScheduled`!
 * - Subsequent fetches surface any newly seen `nextScheduled`, `latestGlobal`, or `latestBanked`.
 */
function evaluateResetNotifications(resetState, {
  baselineInit = false,
  lastSeenGlobalResetId = '',
  lastSeenScheduledResetId = '',
  lastSeenBankedResetId = ''
} = {}, nowMs = Date.now()) {
  const result = {
    prefsPatch: null,
    newAlert: null
  };
  if (!resetState || resetState.status !== 'ok') return result;

  const lg = resetState.latestGlobal;
  const lb = resetState.latestBanked;
  const ns = resetState.nextScheduled;

  if (!baselineInit) {
    const patch = {
      globalResetBaselineInit: true,
      lastSeenGlobalResetId: lg ? lg.id : lastSeenGlobalResetId,
      lastSeenBankedResetId: lb ? lb.id : lastSeenBankedResetId
    };
    result.prefsPatch = patch;
    if (ns && ns.id !== lastSeenScheduledResetId) {
      result.newAlert = {
        id: ns.id,
        kind: 'reset_scheduled',
        resetType: ns.resetType || 'global',
        record: ns,
        summary: buildRecordAlertSummary(ns, nowMs),
        timeLabel: formatScheduleLabel(ns, nowMs),
        detectedAtMs: nowMs,
        isPreview: false
      };
    }
    return result;
  }

  // After baseline: newly confirmed global reset has highest urgency, then new schedule, then banked
  if (lg && lg.id !== lastSeenGlobalResetId) {
    result.newAlert = {
      id: lg.id,
      kind: 'reset_completed',
      resetType: 'global',
      record: lg,
      summary: buildRecordAlertSummary(lg, nowMs),
      timeLabel: '',
      detectedAtMs: nowMs,
      isPreview: false
    };
    return result;
  }

  if (ns && ns.id !== lastSeenScheduledResetId) {
    result.newAlert = {
      id: ns.id,
      kind: 'reset_scheduled',
      resetType: ns.resetType || 'global',
      record: ns,
      summary: buildRecordAlertSummary(ns, nowMs),
      timeLabel: formatScheduleLabel(ns, nowMs),
      detectedAtMs: nowMs,
      isPreview: false
    };
    return result;
  }

  if (lb && lb.id !== lastSeenBankedResetId) {
    result.newAlert = {
      id: lb.id,
      kind: 'reset_completed',
      resetType: 'banked',
      record: lb,
      summary: buildRecordAlertSummary(lb, nowMs),
      timeLabel: '',
      detectedAtMs: nowMs,
      isPreview: false
    };
    return result;
  }

  return result;
}

module.exports = {
  DEFAULT_API_BASE,
  DEFAULT_SITE_URL,
  DEFAULT_INITIAL_DELAY_MS,
  DEFAULT_POLL_INTERVAL_MS,
  GlobalResetMonitor,
  normalizeResetRecord,
  formatScopeLabel,
  formatScheduleLabel,
  buildRecordAlertSummary,
  parseRetryAfterMs,
  evaluateResetNotifications,
  sanitizeExternalUrl
};
