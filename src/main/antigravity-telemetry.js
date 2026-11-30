'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { readJsonSafe } = require('./prefs-store');
const { calcExactCacheHitPct, buildContextBreakdownForTranscript, cleanUserPrompt } = require('./context-breakdown');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SENDER_UUID_RE = /\bsender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?![/a-z0-9_-])/i;

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (e) {
    return Boolean(e && e.code === 'EPERM');
  }
}

function httpJsonRequest({
  host = '127.0.0.1',
  port,
  path: reqPath,
  method = 'GET',
  headers = {},
  body = null,
  useHttps = false,
  timeoutMs = 2000
}) {
  return new Promise((resolve) => {
    const mod = useHttps ? https : http;
    const opts = {
      hostname: host,
      port: Number(port),
      path: reqPath,
      method,
      headers: { Accept: 'application/json', ...headers },
      timeout: timeoutMs,
      ...(useHttps ? { rejectUnauthorized: false } : {})
    };
    const req = mod.request(opts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (res.statusCode < 200 || res.statusCode >= 300) {
          resolve({ ok: false, status: res.statusCode, error: raw || `HTTP ${res.statusCode}` });
          return;
        }
        try {
          resolve({ ok: true, status: res.statusCode, data: raw ? JSON.parse(raw) : {} });
        } catch {
          resolve({ ok: false, status: res.statusCode, error: 'Invalid JSON' });
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, status: 0, error: 'Timeout' });
    });
    req.on('error', (err) => resolve({ ok: false, status: 0, error: err.message }));
    if (body !== null) {
      req.write(typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.end();
  });
}

function parseDurationMs(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val !== 'string') return 0;
  const m = /^([\d.]+)s$/i.exec(val.trim());
  if (!m) return 0;
  const sec = parseFloat(m[1]);
  return Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : 0;
}

function extractLabelFromWorkspaceUri(uri) {
  if (!uri || typeof uri !== 'string') return '';
  let p = uri.trim();
  if (!p) return '';
  try {
    if (/^file:\/\//i.test(p)) {
      const u = new URL(p);
      p = decodeURIComponent(u.pathname || '');
      if (/^\/[a-zA-Z]:/.test(p)) p = p.slice(1);
    } else {
      p = decodeURIComponent(p);
    }
  } catch {}
  p = p.replace(/[\\/]+$/, '');
  if (!p) return '';
  return path.basename(p) || p;
}

function collectTrajectoryWorkspaceUris(summary) {
  const uris = [];
  if (!summary || typeof summary !== 'object') return uris;
  if (Array.isArray(summary.workspaces)) {
    for (const w of summary.workspaces) {
      if (w && typeof w.workspaceFolderAbsoluteUri === 'string') uris.push(w.workspaceFolderAbsoluteUri);
    }
  }
  const tm = summary.trajectoryMetadata;
  if (tm && typeof tm === 'object') {
    if (Array.isArray(tm.workspaceUris)) {
      for (const u of tm.workspaceUris) {
        if (typeof u === 'string') uris.push(u);
      }
    }
    if (Array.isArray(tm.workspaces)) {
      for (const w of tm.workspaces) {
        if (w && typeof w.workspaceFolderAbsoluteUri === 'string') uris.push(w.workspaceFolderAbsoluteUri);
      }
    }
  }
  return uris;
}

function classifyWaitingStep(ws) {
  const stepObj = (ws && ws.step && typeof ws.step === 'object') ? ws.step : {};
  if (stepObj.case === 'askQuestion' || stepObj.askQuestion) {
    return { kind: 'question', label: '提问等待主人回答' };
  }
  if (stepObj.case === 'runCommand' || stepObj.runCommand) {
    return { kind: 'command', label: '终端命令待确认' };
  }
  if (stepObj.case === 'openBrowserUrl' || stepObj.openBrowserUrl) {
    return { kind: 'browser', label: '打开网页待确认' };
  }
  const ri =
    stepObj.requestedInteraction ||
    (stepObj.value && stepObj.value.requestedInteraction) ||
    (ws && ws.requestedInteraction);
  const inter = (ri && ri.interaction) || ri;
  if (inter && (inter.case === 'permission' || inter.permission)) {
    return { kind: 'permission', label: '权限请求待确认' };
  }
  return { kind: 'review', label: '审查需求待确认' };
}

function classifyQuotaWindow(windowText, ...hints) {
  const raw = String(windowText || '').trim().toLowerCase();
  if (raw === '5h' || /5\s*-?\s*h/i.test(raw)) return { kind: '5h', label: '5-hour' };
  if (raw === 'weekly' || raw === '7d' || /week|7\s*-?\s*d/i.test(raw)) return { kind: 'weekly', label: 'Weekly' };
  if (raw === 'daily' || raw === '24h' || /daily|24\s*-?\s*h/i.test(raw)) return { kind: 'daily', label: 'Daily' };
  const joined = [windowText, ...hints].filter(Boolean).join(' ').toLowerCase();
  if (/week|7\s*-?\s*d|168\s*h/.test(joined)) return { kind: 'weekly', label: 'Weekly' };
  if (/5\s*-?\s*h|five[\s_-]*hour/.test(joined)) return { kind: '5h', label: '5-hour' };
  if (/daily|24\s*-?\s*h/.test(joined)) return { kind: 'daily', label: 'Daily' };
  return { kind: 'other', label: windowText || 'Quota' };
}

function parseQuotaSummaryResponse(qRes, nowMs = Date.now()) {
  const root = qRes && qRes.response && typeof qRes.response === 'object' ? qRes.response : qRes;
  const rawGroups = root && Array.isArray(root.groups) ? root.groups : [];
  if (rawGroups.length === 0) return null;

  const groups = rawGroups.map((g, idx) => {
    const label = typeof g.displayName === 'string' && g.displayName.trim() ? g.displayName.trim() : `Group ${idx + 1}`;
    const lower = label.toLowerCase();
    const key = lower.includes('claude')
      ? 'claude'
      : (lower.includes('argon') ? 'argon' : (lower.includes('openai') || lower.includes('gpt') ? 'openai' : 'gemini'));
    const buckets = (Array.isArray(g.buckets) ? g.buckets : []).map((b) => {
      const rem = typeof b.remainingFraction === 'number' && Number.isFinite(b.remainingFraction)
        ? Math.max(0, Math.min(1, b.remainingFraction))
        : 0;
      const win = classifyQuotaWindow(b.window, b.bucketId, b.displayName);
      const resetMs = b.resetTime ? (Date.parse(b.resetTime) || 0) : 0;
      return {
        bucketId: b.bucketId || '',
        windowKind: win.kind,
        windowLabel: win.label,
        remainingPct: Math.round(rem * 1000) / 10,
        usedPct: Math.round((1 - rem) * 1000) / 10,
        resetMs,
        resetAtIso: b.resetTime || '',
        resetAtMs: resetMs
      };
    }).sort((a, b) => {
      const ord = { '5h': 0, daily: 1, weekly: 2, other: 3 };
      return (ord[a.windowKind] ?? 9) - (ord[b.windowKind] ?? 9);
    });
    return {
      key,
      label,
      description: g.description || '',
      buckets
    };
  });

  return {
    source: 'quota_summary',
    groups,
    fetchedAtMs: nowMs,
    isCached: false
  };
}

function localDayKey(ms) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseTranscriptFile(convId, transcriptPath, stat) {
  const out = {
    id: convId,
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    firstPrompt: '',
    rounds: 0,
    steps: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    contextTokens: 0,
    compactions: 0,
    cacheHitPct: null,
    tokPerSec: 0,
    isThinkingByFile: false,
    isSubagent: false,
    isBtwSide: false,
    lastActiveMs: stat.mtimeMs,
    dailyTokens: {}, // YYYY-MM-DD -> totalTokens (backward-compatible)
    dailyBreakdown: {}, // YYYY-MM-DD -> { input, cache, output, total }
    hourlyBreakdown: {} // YYYY-MM-DD|HH -> { input, cache, output, total }
  };

  try {
    const raw = fs.readFileSync(transcriptPath, 'utf8');
    const lines = raw.split('\n');
    let lastStepType = '';
    let lastStepStatus = '';
    let lastHasTools = false;
    let lastPlannerCreatedMs = 0;
    let lastOut = 0;
    let seenFirstLine = false;

    for (const ln of lines) {
      const s = ln.trim();
      if (!s) continue;
      try {
        const obj = JSON.parse(s);
        if (!obj || typeof obj !== 'object') continue;
        const isFirst = !seenFirstLine;
        seenFirstLine = true;
        if (typeof obj.step_index === 'number' && obj.step_index + 1 > out.steps) {
          out.steps = obj.step_index + 1;
        }
        const t = obj.type || '';
        const content = typeof obj.content === 'string' ? obj.content : '';
        if (
          !out.isSubagent &&
          out.rounds === 0 &&
          (t === 'SYSTEM_MESSAGE' || (isFirst && content.startsWith('The following is a <SYSTEM_MESSAGE>'))) &&
          SENDER_UUID_RE.test(content)
        ) {
          out.isSubagent = true;
        }
        if (
          !out.isBtwSide &&
          (obj.is_side_conversation === true ||
            obj.is_btw === true ||
            obj.ephemeral === true ||
            obj.conversation_kind === 'SIDE' ||
            obj.conversation_kind === 'BTW')
        ) {
          out.isBtwSide = true;
        }
        lastStepType = t;
        lastStepStatus = obj.status || '';
        lastHasTools = Array.isArray(obj.tool_calls) && obj.tool_calls.length > 0;
        if (t === 'USER_INPUT') {
          out.rounds += 1;
          if (!out.firstPrompt && content) {
            const cleaned = cleanUserPrompt(content).replace(/\s+/g, ' ').trim();
            if (cleaned) out.firstPrompt = cleaned.slice(0, 60);
          }
        } else if (t === 'CHECKPOINT') {
          out.compactions += 1;
        } else if (t === 'PLANNER_RESPONSE') {
          const i = Number(obj.input_tokens) || 0;
          const c = Number(obj.cache_read_tokens) || 0;
          const o = Number(obj.output_tokens) || 0;
          out.inputTokens += i;
          out.cacheReadTokens += c;
          out.outputTokens += o;
          if (i + c > 0) out.contextTokens = i + c;
          let stepMs = stat.mtimeMs;
          if (obj.created_at) {
            const parsedMs = Date.parse(obj.created_at);
            if (parsedMs > 0) {
              stepMs = parsedMs;
              lastPlannerCreatedMs = parsedMs;
            }
          }
          const stepSum = i + c + o;
          if (stepSum > 0) {
            const dk = localDayKey(stepMs);
            out.dailyTokens[dk] = (out.dailyTokens[dk] || 0) + stepSum;
            if (!out.dailyBreakdown[dk]) out.dailyBreakdown[dk] = { input: 0, cache: 0, output: 0, total: 0 };
            out.dailyBreakdown[dk].input += i;
            out.dailyBreakdown[dk].cache += c;
            out.dailyBreakdown[dk].output += o;
            out.dailyBreakdown[dk].total += stepSum;

            const hr = new Date(stepMs).getHours();
            const hk = `${dk}|${String(hr).padStart(2, '0')}`;
            if (!out.hourlyBreakdown[hk]) out.hourlyBreakdown[hk] = { input: 0, cache: 0, output: 0, total: 0 };
            out.hourlyBreakdown[hk].input += i;
            out.hourlyBreakdown[hk].cache += c;
            out.hourlyBreakdown[hk].output += o;
            out.hourlyBreakdown[hk].total += stepSum;
          }
          if (o > 0) lastOut = o;
        }
      } catch {}
    }

    out.totalTokens = out.inputTokens + out.cacheReadTokens + out.outputTokens;
    out.cacheHitPct = calcExactCacheHitPct(out.inputTokens, out.cacheReadTokens);
    if (out.rounds === 0 && out.steps > 0) out.rounds = 1;
    out.isThinkingByFile =
      Date.now() - stat.mtimeMs < 180000 &&
      (lastStepStatus === 'RUNNING' ||
        lastStepType === 'USER_INPUT' ||
        lastStepType === 'GENERIC' ||
        (lastStepType === 'PLANNER_RESPONSE' && lastHasTools));
  } catch {}
  return out;
}

class AntigravityTelemetry {
  constructor(options = {}) {
    const home = options.homeDir || os.homedir();
    this.appDataDir = options.appDataDir || path.join(home, '.gemini', 'antigravity');
    this.daemonDir = options.daemonDir || path.join(this.appDataDir, 'daemon');
    this.brainDir = options.brainDir || path.join(this.appDataDir, 'brain');
    this.projectsDir = options.projectsDir || path.join(home, '.gemini', 'config', 'projects');
    this.pluginDir = options.pluginDir || path.join(home, '.gemini', 'config', 'plugins', 'gemini-neko-cockpit');
    this.prefsStore = options.prefsStore || null;
    this.httpRequest = options.httpRequest || httpJsonRequest;

    this.cachedHub = { info: null, checkedAt: 0 };
    this.projectsRegistry = new Map();
    this.projectsScan = { dirMtimeMs: -1, checkedAt: 0 };
    this.transcriptCache = new Map(); // convId -> parsed transcript
    this.genMetaCache = new Map(); // convId -> { ts, steps, data }
    this.modelMapCache = { map: new Map(), fetchedAt: 0 };
    this.quotaCache = { data: null, fetchedAt: 0 };
    this.planCache = { data: null, fetchedAt: 0 };
    this.brainDirScanAt = 0;
    this.brainConvIds = [];
    this.lastSnapshotConvs = new Map();
    this.topLevelListCache = { ids: null, byId: new Map(), fetchedAt: 0 };

    // Seed offline cache from persisted quota_cache.json
    if (this.prefsStore) {
      const saved = this.prefsStore.loadQuotaCache();
      if (saved.quota) {
        this.quotaCache = {
          data: { ...saved.quota, isCached: true },
          fetchedAt: 0
        };
      }
      if (saved.plan) {
        this.planCache = { data: saved.plan, fetchedAt: 0 };
      }
    }
  }

  listAliveHubDaemons() {
    const alive = [];
    try {
      if (!fs.existsSync(this.daemonDir)) return alive;
      const files = fs.readdirSync(this.daemonDir)
        .filter((n) => n.startsWith('hub_') && n.endsWith('.json'))
        .map((n) => {
          const fp = path.join(this.daemonDir, n);
          try {
            return { fp, mtimeMs: fs.statSync(fp).mtimeMs };
          } catch {
            return null;
          }
        })
        .filter(Boolean)
        .sort((a, b) => b.mtimeMs - a.mtimeMs);

      for (const f of files) {
        const info = readJsonSafe(f.fp);
        if (info && info.csrfToken && (info.httpPort || info.httpsPort) && isPidAlive(info.pid)) {
          alive.push(info);
        }
      }
    } catch {}
    return alive;
  }

  discoverLiveHubDaemon(force = false) {
    const now = Date.now();
    if (!force && this.cachedHub.info && now - this.cachedHub.checkedAt < 8000 && isPidAlive(this.cachedHub.info.pid)) {
      return this.cachedHub.info;
    }
    this.cachedHub.checkedAt = now;
    const alive = this.listAliveHubDaemons();
    if (alive.length > 0) {
      this.cachedHub = { info: alive[0], checkedAt: now };
      return alive[0];
    }
    this.cachedHub.info = null;
    return null;
  }

  findSidecarServerInfo() {
    const candidates = [
      path.join(this.pluginDir, 'runtime_server.json'),
      path.join(this.appDataDir, 'sidecar_data', 'gemini-neko-cockpit', 'neko-cockpit', 'data', 'server_info.json')
    ];
    for (const p of candidates) {
      const info = readJsonSafe(p);
      if (info && info.port && (!info.pid || isPidAlive(info.pid))) {
        return info;
      }
    }
    return null;
  }

  async sendHubRpc(hub, reqPath, bodyObj, timeoutMs, buildHeaders) {
    const headers = buildHeaders(hub);
    let lastStatus = 0;
    if (hub.httpPort) {
      const res = await this.httpRequest({
        port: hub.httpPort,
        path: reqPath,
        method: 'POST',
        headers,
        body: bodyObj,
        useHttps: false,
        timeoutMs
      });
      if (res.ok) return { ok: true, data: res.data, status: res.status || 200 };
      lastStatus = res.status || 0;
    }
    if (hub.httpsPort) {
      const res = await this.httpRequest({
        port: hub.httpsPort,
        path: reqPath,
        method: 'POST',
        headers,
        body: bodyObj,
        useHttps: true,
        timeoutMs
      });
      if (res.ok) return { ok: true, data: res.data, status: res.status || 200 };
      lastStatus = res.status || lastStatus;
    }
    return { ok: false, status: lastStatus };
  }

  async callHubRpc(reqPath, bodyObj = {}, timeoutMs = 2500, buildHeaders) {
    const primary = this.discoverLiveHubDaemon(false);
    if (!primary) return null;

    const first = await this.sendHubRpc(primary, reqPath, bodyObj, timeoutMs, buildHeaders);
    if (first.ok) return first.data;

    // Only invalidate cached hub & try backup alive hubs on transport/auth failures (not app-level 4xx/5xx)
    const isTransportOrAuthError = first.status === 0 || first.status === 401 || first.status === 403;
    if (!isTransportOrAuthError) return null;

    this.cachedHub.info = null;
    const candidates = this.listAliveHubDaemons().filter(
      (h) => h.pid !== primary.pid || h.httpPort !== primary.httpPort || h.httpsPort !== primary.httpsPort
    );
    for (const alt of candidates) {
      const res = await this.sendHubRpc(alt, reqPath, bodyObj, timeoutMs, buildHeaders);
      if (res.ok) {
        this.cachedHub = { info: alt, checkedAt: Date.now() };
        return res.data;
      }
    }
    return null;
  }

  async callLanguageServer(method, bodyObj = {}, timeoutMs = 2500) {
    return this.callHubRpc(
      `/exa.language_server_pb.LanguageServerService/${method}`,
      bodyObj,
      timeoutMs,
      (hub) => ({
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-codeium-csrf-token': hub.csrfToken
      })
    );
  }

  async callConversationService(method, bodyObj = {}, timeoutMs = 2500) {
    return this.callHubRpc(
      `/product.v1.ConversationService/${method}`,
      bodyObj,
      timeoutMs,
      (hub) => ({
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': hub.csrfToken,
        'x-codeium-csrf-token': hub.csrfToken
      })
    );
  }

  async fetchTopLevelConversations(force = false) {
    const now = Date.now();
    if (!force && this.topLevelListCache.ids && now - this.topLevelListCache.fetchedAt < 3500) {
      return { ...this.topLevelListCache, liveOk: false };
    }
    const res = await this.callConversationService('ListConversations', {
      pageSize: 100,
      parentConversationId: '',
      includeArchived: false
    }, 2500);
    if (res && typeof res === 'object') {
      const convList = Array.isArray(res.conversations) ? res.conversations : [];
      const ids = new Set();
      const byId = new Map();
      for (const c of convList) {
        if (!c || typeof c.id !== 'string') continue;
        const cid = c.id.trim().toLowerCase();
        if (!UUID_RE.test(cid)) continue;
        // Double-check it is top-level (no parentConversationId) and not archived
        const parentId = c.metadata && typeof c.metadata.parentConversationId === 'string'
          ? c.metadata.parentConversationId.trim()
          : '';
        if (parentId) continue;
        if (c.annotations && c.annotations.archived) continue;
        ids.add(cid);
        byId.set(cid, c);
      }
      this.topLevelListCache = { ids, byId, fetchedAt: now };
      return { ...this.topLevelListCache, liveOk: true };
    }
    return { ...this.topLevelListCache, liveOk: false };
  }

  loadProjectsRegistry() {
    const now = Date.now();
    if (now - this.projectsScan.checkedAt < 3000 && this.projectsRegistry.size > 0) {
      return this.projectsRegistry;
    }
    this.projectsScan.checkedAt = now;
    try {
      if (!fs.existsSync(this.projectsDir)) return this.projectsRegistry;
      const dirStat = fs.statSync(this.projectsDir);
      if (dirStat.mtimeMs === this.projectsScan.dirMtimeMs && this.projectsRegistry.size > 0) {
        return this.projectsRegistry;
      }
      this.projectsScan.dirMtimeMs = dirStat.mtimeMs;
      const next = new Map();
      for (const f of fs.readdirSync(this.projectsDir)) {
        if (!f.toLowerCase().endsWith('.json')) continue;
        const projId = f.slice(0, -5).toLowerCase();
        if (!UUID_RE.test(projId)) continue;
        const raw = readJsonSafe(path.join(this.projectsDir, f));
        if (!raw || typeof raw !== 'object') continue;
        let fallbackLabel = '';
        const resources = raw.projectResources && Array.isArray(raw.projectResources.resources)
          ? raw.projectResources.resources
          : [];
        for (const r of resources) {
          if (!r || typeof r !== 'object') continue;
          fallbackLabel = extractLabelFromWorkspaceUri(r.folderUri || (r.gitFolder && r.gitFolder.folderUri) || '');
          if (fallbackLabel) break;
        }
        const name = (typeof raw.name === 'string' && raw.name.trim()) || fallbackLabel || '';
        next.set(projId, { id: projId, name });
      }
      this.projectsRegistry = next;
    } catch {}
    return this.projectsRegistry;
  }

  resolveProjectName(projectId, workspaceUris, fallbackTitle) {
    const cleanProj = typeof projectId === 'string' ? projectId.trim().toLowerCase() : '';
    if (cleanProj) {
      const reg = this.loadProjectsRegistry();
      const hit = reg.get(cleanProj);
      if (hit && hit.name) return hit.name;
    }
    if (Array.isArray(workspaceUris)) {
      for (const u of workspaceUris) {
        const lbl = extractLabelFromWorkspaceUri(u);
        if (lbl) return lbl;
      }
    }
    const fb = typeof fallbackTitle === 'string' ? fallbackTitle.trim() : '';
    return fb || '通用对话';
  }

  scanLocalTranscripts(forceRescan = false) {
    const now = Date.now();
    if (forceRescan || now - this.brainDirScanAt > 6000 || this.brainConvIds.length === 0) {
      this.brainDirScanAt = now;
      const found = [];
      try {
        if (fs.existsSync(this.brainDir)) {
          for (const name of fs.readdirSync(this.brainDir)) {
            const cid = name.trim().toLowerCase();
            if (!UUID_RE.test(cid)) continue;
            const tp = path.join(this.brainDir, name, '.system_generated', 'logs', 'transcript.jsonl');
            try {
              const st = fs.statSync(tp);
              if (st.isFile()) found.push({ id: cid, tp, st });
            } catch {}
          }
        }
      } catch {}
      found.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
      this.brainConvIds = found.slice(0, 120);
    }

    const parsedList = [];
    for (const item of this.brainConvIds) {
      let st = item.st;
      try {
        st = fs.statSync(item.tp);
        item.st = st;
      } catch {
        continue;
      }
      const cached = this.transcriptCache.get(item.id);
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
        parsedList.push(cached);
      } else {
        const parsed = parseTranscriptFile(item.id, item.tp, st);
        this.transcriptCache.set(item.id, parsed);
        parsedList.push(parsed);
      }
    }
    return parsedList;
  }

  computeLocalUsageStats(parsedList) {
    const now = Date.now();
    const todayKey = localDayKey(now);
    const makeKeys = (n) => {
      const arr = [];
      for (let i = n - 1; i >= 0; i--) arr.push(localDayKey(now - i * 86400000));
      return arr;
    };
    const last7Keys = makeKeys(7);
    const last30Keys = makeKeys(30);

    const dailyMap = Object.create(null);
    const todayHours = Array.from({ length: 24 }, () => ({ input: 0, cache: 0, output: 0, total: 0 }));
    let totalAllTokens = 0;
    let totalInput = 0;
    let totalCache = 0;
    let totalOutput = 0;

    for (const p of parsedList) {
      totalAllTokens += p.totalTokens || 0;
      totalInput += p.inputTokens || 0;
      totalCache += p.cacheReadTokens || 0;
      totalOutput += p.outputTokens || 0;
      for (const [dk, bd] of Object.entries(p.dailyBreakdown || {})) {
        if (!dailyMap[dk]) dailyMap[dk] = { input: 0, cache: 0, output: 0, total: 0 };
        dailyMap[dk].input += bd.input || 0;
        dailyMap[dk].cache += bd.cache || 0;
        dailyMap[dk].output += bd.output || 0;
        dailyMap[dk].total += bd.total || 0;
      }
      for (const [hk, bd] of Object.entries(p.hourlyBreakdown || {})) {
        if (!hk.startsWith(`${todayKey}|`)) continue;
        const hr = parseInt(hk.slice(todayKey.length + 1), 10);
        if (hr >= 0 && hr < 24) {
          todayHours[hr].input += bd.input || 0;
          todayHours[hr].cache += bd.cache || 0;
          todayHours[hr].output += bd.output || 0;
          todayHours[hr].total += bd.total || 0;
        }
      }
    }

    const buildDailyRange = (keys) => {
      let input = 0;
      let cache = 0;
      let output = 0;
      let total = 0;
      const bars = keys.map((dk) => {
        const b = dailyMap[dk] || { input: 0, cache: 0, output: 0, total: 0 };
        input += b.input;
        cache += b.cache;
        output += b.output;
        total += b.total;
        return {
          key: dk,
          date: dk,
          label: dk.slice(5),
          input: b.input,
          cache: b.cache,
          output: b.output,
          tokens: b.total,
          cacheHitPct: calcExactCacheHitPct(b.input, b.cache)
        };
      });
      return {
        totalTokens: total,
        inputTokens: input,
        cacheReadTokens: cache,
        outputTokens: output,
        cacheHitPct: calcExactCacheHitPct(input, cache),
        bars
      };
    };

    // 1-day range: 8 clean 3-hour buckets for today
    let d1Input = 0;
    let d1Cache = 0;
    let d1Output = 0;
    let d1Total = 0;
    const d1Bars = [];
    for (let block = 0; block < 8; block++) {
      const startHr = block * 3;
      const endHr = startHr + 3;
      let bi = 0, bc = 0, bo = 0, bt = 0;
      for (let h = startHr; h < endHr; h++) {
        bi += todayHours[h].input;
        bc += todayHours[h].cache;
        bo += todayHours[h].output;
        bt += todayHours[h].total;
      }
      d1Input += bi;
      d1Cache += bc;
      d1Output += bo;
      d1Total += bt;
      d1Bars.push({
        key: `${todayKey} ${String(startHr).padStart(2, '0')}:00-${String(endHr).padStart(2, '0')}:00`,
        date: `${todayKey} ${String(startHr).padStart(2, '0')}:00–${String(endHr).padStart(2, '0')}:00`,
        label: `${String(startHr).padStart(2, '0')}时`,
        input: bi,
        cache: bc,
        output: bo,
        tokens: bt,
        cacheHitPct: calcExactCacheHitPct(bi, bc)
      });
    }

    const range1d = {
      totalTokens: d1Total,
      inputTokens: d1Input,
      cacheReadTokens: d1Cache,
      outputTokens: d1Output,
      cacheHitPct: calcExactCacheHitPct(d1Input, d1Cache),
      bars: d1Bars
    };
    const range7d = buildDailyRange(last7Keys);
    const range30d = buildDailyRange(last30Keys);

    return {
      todayTokens: range1d.totalTokens,
      weekTokens: range7d.totalTokens,
      monthTokens: range30d.totalTokens,
      totalAllTokens,
      sessionCount: parsedList.length,
      overallCacheHitPct: calcExactCacheHitPct(totalInput, totalCache),
      totalInput,
      totalCache,
      totalOutput,
      days: range7d.bars,
      ranges: {
        '1d': range1d,
        '7d': range7d,
        '30d': range30d
      }
    };
  }

  async getModelLabelMap(force = false) {
    const now = Date.now();
    if (!force && this.modelMapCache.map.size > 0 && now - this.modelMapCache.fetchedAt < 300000) {
      return this.modelMapCache.map;
    }
    const mcRes = await this.callLanguageServer('GetCascadeModelConfigData', {});
    const configs = mcRes && Array.isArray(mcRes.clientModelConfigs) ? mcRes.clientModelConfigs : [];
    if (configs.length > 0) {
      const nextMap = new Map();
      for (const cfg of configs) {
        if (!cfg || !cfg.label) continue;
        const label = String(cfg.label).trim();
        const mId = cfg.modelOrAlias && (cfg.modelOrAlias.model || cfg.modelOrAlias.alias);
        if (mId) nextMap.set(String(mId).trim(), label);
        const slug = label.toLowerCase().replace(/\s*\([^)]*\)\s*/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        if (slug && !nextMap.has(slug)) nextMap.set(slug, label);
      }
      this.modelMapCache = { map: nextMap, fetchedAt: now };
    }
    return this.modelMapCache.map;
  }

  async refreshQuota(force = false) {
    const now = Date.now();
    const maxAge = force ? 2500 : 18000;
    if (!force && this.quotaCache.data && !this.quotaCache.data.isCached && now - this.quotaCache.fetchedAt < maxAge) {
      return this.quotaCache.data;
    }
    const qRes = await this.callLanguageServer('RetrieveUserQuotaSummary', {
      metadata: { ideName: 'antigravity', extensionName: 'antigravity', locale: 'en' }
    }, 3000);
    const parsed = parseQuotaSummaryResponse(qRes, now);
    if (parsed) {
      this.quotaCache = { data: parsed, fetchedAt: now };
      if (this.prefsStore) {
        this.prefsStore.saveQuotaCache({ quota: parsed, plan: this.planCache.data });
      }
      return parsed;
    }
    if (this.quotaCache.data) {
      return { ...this.quotaCache.data, isCached: true };
    }
    return null;
  }

  async refreshPlan(force = false) {
    const now = Date.now();
    if (!force && this.planCache.data && now - this.planCache.fetchedAt < 120000) {
      return this.planCache.data;
    }
    const usRes = await this.callLanguageServer('GetUserStatus', {
      metadata: { ideName: 'antigravity', extensionName: 'antigravity', locale: 'en' }
    }, 2500);
    const us = usRes && usRes.userStatus;
    if (us) {
      const plan = {
        planName: (us.planStatus && us.planStatus.planInfo && us.planStatus.planInfo.planName) || '',
        email: us.email || '',
        userName: us.name || ''
      };
      this.planCache = { data: plan, fetchedAt: now };
      if (this.prefsStore) {
        this.prefsStore.saveQuotaCache({ quota: this.quotaCache.data, plan });
      }
      return plan;
    }
    return this.planCache.data || { planName: '' };
  }

  async fetchGeneratorMetadata(convId, stepsCount, force = false) {
    const now = Date.now();
    const cached = this.genMetaCache.get(convId);
    if (!force && cached && (now - cached.ts < 3500) && cached.steps === stepsCount) {
      return cached.data;
    }
    const [gmRes, modelMap] = await Promise.all([
      this.callLanguageServer('GetCascadeTrajectoryGeneratorMetadata', {
        cascadeId: convId,
        generatorMetadataOffset: 0,
        includeMessages: false
      }, 2500),
      this.getModelLabelMap(false)
    ]);
    const list = gmRes && Array.isArray(gmRes.generatorMetadata) ? gmRes.generatorMetadata : [];
    let maxContextTokens = 0;
    let estimatedTokensUsed = 0;
    let modelLabel = '';
    let ttftMs = 0;
    const speedSamples = [];
    const fallbackSamples = [];
    let tokenBreakdown = null;

    for (let i = list.length - 1; i >= 0; i--) {
      const item = list[i];
      const cm = item && item.chatModel;
      if (!cm) continue;
      if (!modelLabel) {
        const mEnum = (item.plannerConfig && item.plannerConfig.requestedModel && (item.plannerConfig.requestedModel.model || item.plannerConfig.requestedModel.alias)) || cm.model || '';
        const rawLbl = cm.modelDisplayName || (item.plannerConfig && item.plannerConfig.modelName) || cm.responseModel || '';
        modelLabel = (mEnum && modelMap.get(String(mEnum))) || (rawLbl && modelMap.get(String(rawLbl).toLowerCase())) || rawLbl || mEnum || '';
      }
      const cwm = cm.chatStartMetadata && cm.chatStartMetadata.contextWindowMetadata;
      if (cwm) {
        if (!maxContextTokens && Number(cwm.maxContextTokens) > 0) maxContextTokens = Number(cwm.maxContextTokens);
        if (!estimatedTokensUsed && Number(cwm.estimatedTokensUsed) > 0) estimatedTokensUsed = Number(cwm.estimatedTokensUsed);
        if (!tokenBreakdown && cwm.tokenBreakdown && Array.isArray(cwm.tokenBreakdown.groups)) {
          tokenBreakdown = {
            totalTokens: Number(cwm.tokenBreakdown.totalTokens) || estimatedTokensUsed,
            groups: cwm.tokenBreakdown.groups.map((g) => ({
              name: g.name || '',
              type: g.type || '',
              numTokens: Number(g.numTokens) || 0,
              children: Array.isArray(g.children)
                ? g.children.slice(0, 12).map((c) => ({ name: c.name || '', numTokens: Number(c.numTokens) || 0 }))
                : []
            }))
          };
        }
      }
      const sm = parseDurationMs(cm.streamingDuration);
      const usage = cm.usage || {};
      const respOut = Number(usage.responseOutputTokens) || 0;
      const thinkOut = Number(usage.thinkingOutputTokens) || 0;
      const ot = respOut > 0 ? respOut : (thinkOut === 0 ? (Number(usage.outputTokens) || 0) : 0);
      if (sm > 0 && ot > 0) {
        const spd = Math.round((ot / (sm / 1000)) * 10) / 10;
        if (spd > 0 && spd <= 600) {
          if (sm >= 800 && speedSamples.length < 5) speedSamples.push(spd);
          else if (sm >= 450 && fallbackSamples.length < 3) fallbackSamples.push(spd);
        }
      }
      if (!ttftMs) ttftMs = parseDurationMs(cm.timeToFirstToken);
      if (maxContextTokens > 0 && speedSamples.length >= 5 && modelLabel) break;
    }
    const calcSpeedMedian = (arr) => {
      if (!arr || arr.length === 0) return 0;
      const sorted = [...arr].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const raw = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
      return Math.round(raw * 10) / 10;
    };
    const tokPerSec = speedSamples.length > 0 ? calcSpeedMedian(speedSamples) : calcSpeedMedian(fallbackSamples);
    const data = { maxContextTokens, estimatedTokensUsed, modelLabel, ttftMs, tokPerSec, tokenBreakdown };
    this.genMetaCache.set(convId, { ts: now, steps: stepsCount, data });
    return data;
  }

  /**
   * Collects unified telemetry snapshot across ALL Antigravity conversations.
   * Works cleanly both when Antigravity is running (online) AND when closed (offline).
   */
  async collect({ forceRefresh = false, pinnedConvId = '' } = {}) {
    if (forceRefresh) {
      this.discoverLiveHubDaemon(true);
    }
    const parsedTranscripts = this.scanLocalTranscripts(forceRefresh);
    const parsedById = new Map(parsedTranscripts.map((p) => [p.id, p]));
    const usageStats = this.computeLocalUsageStats(parsedTranscripts);

    const [trajRes, topLevelInfo] = await Promise.all([
      this.callLanguageServer('GetAllCascadeTrajectories', { excludeSubtrajectories: true }, 3000),
      this.fetchTopLevelConversations(forceRefresh)
    ]);
    const trajReachable = Boolean(trajRes && typeof trajRes === 'object');
    const convServiceReachable = Boolean(topLevelInfo && topLevelInfo.liveOk);
    const isOnline = trajReachable || convServiceReachable;
    const summaries = (trajRes && trajRes.trajectorySummaries && typeof trajRes.trajectorySummaries === 'object')
      ? trajRes.trajectorySummaries
      : {};
    const topLevelIds = (topLevelInfo && topLevelInfo.ids instanceof Set && topLevelInfo.ids.size > 0)
      ? topLevelInfo.ids
      : null;

    if (!isOnline) {
      this.topLevelListCache = { ids: null, byId: new Map(), fetchedAt: 0 };
    }

    let quota = null;
    let plan = this.planCache.data || { planName: '' };

    if (isOnline) {
      [quota, plan] = await Promise.all([
        this.refreshQuota(forceRefresh),
        this.refreshPlan(forceRefresh)
      ]);
    } else if (this.quotaCache.data) {
      quota = { ...this.quotaCache.data, isCached: true };
    }

    const convMap = new Map();
    const now = Date.now();

    if (isOnline) {
      for (const [rawId, summary] of Object.entries(summaries)) {
        const cid = String(rawId || '').trim().toLowerCase();
        if (!UUID_RE.test(cid) || !summary || typeof summary !== 'object') continue;
        const parsed = parsedById.get(cid) || null;
        const tm = summary.trajectoryMetadata && typeof summary.trajectoryMetadata === 'object' ? summary.trajectoryMetadata : {};

        // Exclude subagents, archived conversations, and unpromoted BTW / side / ephemeral conversations
        const hasParent = Boolean(
          summary.parentTrajectoryId ||
          summary.parentCascadeId ||
          summary.parentConversationId ||
          tm.parentConversationId ||
          tm.parentTrajectoryId
        );
        const isEphemeralOrSide = Boolean(
          summary.isSubtrajectory ||
          summary.isEphemeral ||
          summary.ephemeral ||
          summary.isBtw ||
          summary.isSideConversation ||
          summary.isSideChat ||
          summary.hidden ||
          tm.isEphemeral ||
          tm.ephemeral ||
          tm.isBtw ||
          tm.isSideConversation ||
          (summary.annotations && summary.annotations.archived) ||
          (parsed && (parsed.isSubagent || parsed.isBtwSide))
        );
        if (hasParent || isEphemeralOrSide) continue;
        // Official ConversationService whitelist: hides unpromoted BTW side chats & archived chats until promoted
        if (topLevelIds && !topLevelIds.has(cid)) continue;

        const st = String(summary.status || '');
        const officialConv = topLevelInfo && topLevelInfo.byId ? topLevelInfo.byId.get(cid) : null;
        const officialRunState = (officialConv && officialConv.state && officialConv.state.runState) || '';
        const isKilledOrCanceled = Boolean(
          summary.killed ||
          summary.latestExecutorTerminationReason === 'EXECUTOR_TERMINATION_REASON_USER_CANCELED' ||
          st === 'CASCADE_RUN_STATUS_CANCELING' ||
          st === 'CASCADE_RUN_STATUS_CANCELED' ||
          officialRunState === 'RUN_STATE_CANCELLING'
        );
        const isExplicitIdle =
          st === 'CASCADE_RUN_STATUS_IDLE' ||
          st === 'RUN_STATE_IDLE' ||
          (!st && officialRunState === 'RUN_STATE_IDLE');
        const isRunningByLs =
          !isKilledOrCanceled &&
          (st === 'CASCADE_RUN_STATUS_RUNNING' ||
            st === 'CASCADE_RUN_STATUS_BUSY' ||
            st === 'CASCADE_RUN_STATUS_WAITING' ||
            st === 'RUN_STATE_RUNNING' ||
            officialRunState === 'RUN_STATE_RUNNING' ||
            Boolean(summary.hasActiveChildren));

        const hasWaiting =
          !isKilledOrCanceled &&
          !isExplicitIdle &&
          Array.isArray(summary.waitingSteps) &&
          summary.waitingSteps.length > 0;

        const isRunningByFileFallback =
          !isKilledOrCanceled &&
          !isExplicitIdle &&
          Boolean(parsed && parsed.isThinkingByFile);
        const isRunningStatus = isRunningByLs || isRunningByFileFallback;

        let waitInfo = null;
        if (hasWaiting) {
          const ws0 = summary.waitingSteps[0] || {};
          const stepIndex = Number.isFinite(Number(ws0.stepIndex)) ? Number(ws0.stepIndex) : 0;
          const cls = classifyWaitingStep(ws0);
          waitInfo = {
            key: `${cid}:${stepIndex}`,
            kind: cls.kind,
            label: cls.label,
            stepIndex
          };
        }

        const phase = waitInfo ? 'waiting' : (isRunningStatus ? 'running' : 'idle');
        const projectId = typeof tm.projectId === 'string' && UUID_RE.test(tm.projectId.trim()) ? tm.projectId.trim().toLowerCase() : '';
        const wsUris = collectTrajectoryWorkspaceUris(summary);
        const title = (
          (summary.annotations && typeof summary.annotations.title === 'string' && summary.annotations.title.trim()) ||
          (officialConv && officialConv.annotations && typeof officialConv.annotations.title === 'string' && officialConv.annotations.title.trim()) ||
          (typeof summary.summary === 'string' && summary.summary.trim()) ||
          (officialConv && officialConv.state && typeof officialConv.state.summary === 'string' && officialConv.state.summary.trim()) ||
          (parsed && parsed.firstPrompt) ||
          `对话 ${cid.slice(0, 8)}`
        );
        const projectName = this.resolveProjectName(projectId, wsUris, title);
        const lastModMs = summary.lastModifiedTime ? (Date.parse(summary.lastModifiedTime) || 0) : 0;
        const lastActiveMs = Math.max(lastModMs, (parsed && parsed.lastActiveMs) || 0);
        const steps = Math.max(Number(summary.stepCount) || 0, (parsed && parsed.steps) || 0);

        convMap.set(cid, {
          id: cid,
          title,
          projectId,
          projectName,
          phase,
          waitInfo,
          isThinking: phase === 'running',
          modelLabel: '',
          rounds: (parsed && parsed.rounds) || (steps > 0 ? 1 : 0),
          steps,
          tokPerSec: (parsed && parsed.tokPerSec) || 0,
          ttftMs: 0,
          totalTokens: (parsed && parsed.totalTokens) || 0,
          inputTokens: (parsed && parsed.inputTokens) || 0,
          cacheReadTokens: (parsed && parsed.cacheReadTokens) || 0,
          outputTokens: (parsed && parsed.outputTokens) || 0,
          cacheHitPct: parsed ? parsed.cacheHitPct : null,
          contextTokens: (parsed && parsed.contextTokens) || 0,
          contextMaxTokens: 0,
          contextPct: null,
          compactions: (parsed && parsed.compactions) || 0,
          tokenBreakdown: null,
          lastActiveMs
        });
      }

      // Antigravity 2.36+ lazy-loads trajectories into GetAllCascadeTrajectories;
      // merge remaining formal top-level conversations from ConversationService/ListConversations
      if (topLevelInfo && topLevelInfo.byId instanceof Map && topLevelInfo.byId.size > 0) {
        for (const [cid, officialConv] of topLevelInfo.byId.entries()) {
          if (convMap.has(cid)) continue;
          const parsed = parsedById.get(cid) || null;
          if (parsed && (parsed.isSubagent || parsed.isBtwSide)) continue;

          const officialRunState = (officialConv.state && officialConv.state.runState) || '';
          const isRunning = officialRunState === 'RUN_STATE_RUNNING';
          const phase = isRunning ? 'running' : 'idle';
          const rawProj = officialConv.metadata && typeof officialConv.metadata.projectId === 'string'
            ? officialConv.metadata.projectId.trim().toLowerCase()
            : '';
          const projectId = UUID_RE.test(rawProj) ? rawProj : '';
          const title = (
            (officialConv.annotations && typeof officialConv.annotations.title === 'string' && officialConv.annotations.title.trim()) ||
            (officialConv.state && typeof officialConv.state.summary === 'string' && officialConv.state.summary.trim()) ||
            (parsed && parsed.firstPrompt) ||
            `对话 ${cid.slice(0, 8)}`
          );
          const projectName = this.resolveProjectName(projectId, [], title);
          const updateMs = officialConv.state && officialConv.state.updateTime
            ? (Date.parse(officialConv.state.updateTime) || 0)
            : 0;
          const lastActiveMs = Math.max(updateMs, (parsed && parsed.lastActiveMs) || 0);
          const steps = (parsed && parsed.steps) || 0;

          convMap.set(cid, {
            id: cid,
            title,
            projectId,
            projectName,
            phase,
            waitInfo: null,
            isThinking: isRunning,
            modelLabel: '',
            rounds: (parsed && parsed.rounds) || (steps > 0 ? 1 : 0),
            steps,
            tokPerSec: (parsed && parsed.tokPerSec) || 0,
            ttftMs: 0,
            totalTokens: (parsed && parsed.totalTokens) || 0,
            inputTokens: (parsed && parsed.inputTokens) || 0,
            cacheReadTokens: (parsed && parsed.cacheReadTokens) || 0,
            outputTokens: (parsed && parsed.outputTokens) || 0,
            cacheHitPct: parsed ? parsed.cacheHitPct : null,
            contextTokens: (parsed && parsed.contextTokens) || 0,
            contextMaxTokens: 0,
            contextPct: null,
            compactions: (parsed && parsed.compactions) || 0,
            tokenBreakdown: null,
            lastActiveMs
          });
        }
      }
    } else {
      // Offline mode only: populate from local transcripts (excluding subagents & BTW side chats)
      for (const parsed of parsedTranscripts) {
        if (parsed.isSubagent || parsed.isBtwSide) continue;
        if (convMap.has(parsed.id)) continue;
        convMap.set(parsed.id, {
          id: parsed.id,
          title: parsed.firstPrompt || `对话 ${parsed.id.slice(0, 8)}`,
          projectId: '',
          projectName: '本地记录',
          phase: 'idle',
          waitInfo: null,
          isThinking: false,
          modelLabel: '',
          rounds: parsed.rounds,
          steps: parsed.steps,
          tokPerSec: parsed.tokPerSec,
          ttftMs: 0,
          totalTokens: parsed.totalTokens,
          inputTokens: parsed.inputTokens,
          cacheReadTokens: parsed.cacheReadTokens,
          outputTokens: parsed.outputTokens,
          cacheHitPct: parsed.cacheHitPct,
          contextTokens: parsed.contextTokens,
          contextMaxTokens: 0,
          contextPct: null,
          compactions: parsed.compactions,
          tokenBreakdown: null,
          lastActiveMs: parsed.lastActiveMs
        });
      }
    }

    // Sort: waiting -> running -> most recently active, keep top 25
    const allConvs = Array.from(convMap.values()).sort((a, b) => {
      const pa = a.phase === 'waiting' ? 0 : (a.phase === 'running' ? 1 : 2);
      const pb = b.phase === 'waiting' ? 0 : (b.phase === 'running' ? 1 : 2);
      if (pa !== pb) return pa - pb;
      return (b.lastActiveMs || 0) - (a.lastActiveMs || 0);
    }).slice(0, 25);

    // Enrich active/waiting/pinned + top 5 recent conversations with Language Server GeneratorMetadata
    if (isOnline) {
      const enrichIds = new Set();
      for (const c of allConvs) {
        if (c.phase !== 'idle') enrichIds.add(c.id);
      }
      if (pinnedConvId && convMap.has(pinnedConvId)) enrichIds.add(pinnedConvId);
      for (let i = 0; i < Math.min(5, allConvs.length); i++) {
        enrichIds.add(allConvs[i].id);
      }

      const enrichTargets = Array.from(enrichIds).slice(0, 8);
      await Promise.all(enrichTargets.map(async (cid) => {
        const c = convMap.get(cid);
        if (!c) return;
        const gm = await this.fetchGeneratorMetadata(cid, c.steps, forceRefresh);
        if (!gm) return;
        const ctxTok = Math.max(c.contextTokens, gm.estimatedTokensUsed || 0);
        const ctxMax = gm.maxContextTokens || 0;
        c.contextTokens = ctxTok;
        c.contextMaxTokens = ctxMax;
        c.contextPct = ctxMax > 0
          ? Math.min(100, Math.round((ctxTok / ctxMax) * 1000) / 10)
          : (c.steps === 0 && ctxTok === 0 ? 0 : null);
        if (gm.modelLabel) c.modelLabel = gm.modelLabel;
        if (gm.tokPerSec > 0) c.tokPerSec = gm.tokPerSec;
        if (gm.ttftMs > 0) c.ttftMs = gm.ttftMs;
        if (gm.tokenBreakdown) c.tokenBreakdown = gm.tokenBreakdown;
      }));
    }

    this.lastSnapshotConvs = new Map(allConvs.map((c) => [c.id, c]));

    return {
      ts: now,
      connectionState: isOnline ? 'online' : 'offline',
      conversations: allConvs,
      quota,
      plan,
      usageStats
    };
  }

  /**
   * Returns full deep context breakdown for any conversation.
   * Prefers running Sidecar /api/context-breakdown if available, otherwise computes
   * directly from local transcript.jsonl + Language Server GeneratorMetadata (works offline too!).
   */
  async getContextBreakdown(convId) {
    const cleanId = typeof convId === 'string' ? convId.trim().toLowerCase() : '';
    if (!UUID_RE.test(cleanId)) return null;

    // 1. Try Sidecar if running
    const sidecar = this.findSidecarServerInfo();
    if (sidecar && sidecar.port) {
      const qs = new URLSearchParams({ id: cleanId });
      if (sidecar.token) qs.set('token', sidecar.token);
      const res = await this.httpRequest({
        host: sidecar.host || '127.0.0.1',
        port: sidecar.port,
        path: `/api/context-breakdown?${qs.toString()}`,
        headers: sidecar.token ? { 'X-Sidecar-Token': sidecar.token } : {},
        timeoutMs: 2200
      });
      if (res.ok && res.data && !res.data.error) {
        const cachedSummary = this.lastSnapshotConvs.get(cleanId);
        return {
          ...res.data,
          title: (cachedSummary && cachedSummary.title) || res.data.title || `对话 ${cleanId.slice(0, 8)}`,
          projectName: (cachedSummary && cachedSummary.projectName) || '',
          modelLabel: (cachedSummary && cachedSummary.modelLabel) || ''
        };
      }
    }

    // 2. Direct local transcript + optional LS metadata
    const summaryEntry = this.lastSnapshotConvs.get(cleanId) ? { ...this.lastSnapshotConvs.get(cleanId) } : null;
    if (this.discoverLiveHubDaemon(false)) {
      const gm = await this.fetchGeneratorMetadata(cleanId, (summaryEntry && summaryEntry.steps) || 0, false);
      if (gm && summaryEntry) {
        if (gm.maxContextTokens > 0) summaryEntry.contextMaxTokens = gm.maxContextTokens;
        if (gm.estimatedTokensUsed > 0) summaryEntry.contextTokens = Math.max(summaryEntry.contextTokens || 0, gm.estimatedTokensUsed);
        if (gm.modelLabel) summaryEntry.modelLabel = gm.modelLabel;
        if (gm.tokPerSec > 0) summaryEntry.tokPerSec = gm.tokPerSec;
        if (gm.ttftMs > 0) summaryEntry.ttftMs = gm.ttftMs;
        if (gm.tokenBreakdown) summaryEntry.tokenBreakdown = gm.tokenBreakdown;
      }
    }

    const transcriptPath = path.join(this.brainDir, cleanId, '.system_generated', 'logs', 'transcript.jsonl');
    return buildContextBreakdownForTranscript(
      cleanId,
      transcriptPath,
      summaryEntry,
      (summaryEntry && summaryEntry.contextMaxTokens) || 0
    );
  }
}

module.exports = {
  AntigravityTelemetry,
  parseQuotaSummaryResponse,
  parseTranscriptFile,
  classifyWaitingStep
};
