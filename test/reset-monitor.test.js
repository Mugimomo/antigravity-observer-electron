'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  GlobalResetMonitor,
  normalizeResetRecord,
  evaluateResetNotifications,
  parseRetryAfterMs,
  sanitizeExternalUrl
} = require('../src/main/reset-monitor');
const {
  computeUpdateCueState,
  computeResetCueState,
  computePetCueQueue
} = require('../src/main/update-cue');

const SAMPLE_COMPLETED_RECORD = {
  signalId: 'rs_0ef7c6d07008357a769e81dba13ff5fbdbe7c648',
  id: '2127648858826223888',
  kind: 'reset_completed',
  resetType: 'global',
  announcedAt: '2026-12-01T06:19:52.000Z',
  effectiveAt: null,
  text: 'Resetting Gemini quota on AGY for all users',
  translatedText: '正在重置 AGY 上所有用户的 Gemini 配额',
  confidence: 0.99,
  scope: { plans: ['all'], windows: ['unknown'], modelScope: 'gemini', modelIds: [] },
  author: { handle: '_mohansolo', displayName: 'Varun Mohan' },
  source: { origin: 'x', postId: '2127648858826223888', url: 'https://x.com/_mohansolo/status/2127648858826223888' },
  detailUrl: 'https://agyreset.com/zh/history/1796105992000?event=2127648858826223888'
};

const SAMPLE_SCHEDULED_RECORD = {
  signalId: 'rs_sched_future_001',
  id: '2128000000000000001',
  kind: 'reset_scheduled',
  resetType: 'global',
  announcedAt: '2026-12-01T09:00:00.000Z',
  effectiveAt: '2026-12-02T00:00:00.000Z',
  text: 'Will reset all Gemini quota tomorrow.',
  translatedText: '明天将对全员重置 Gemini 配额。',
  confidence: 0.95,
  scope: { plans: ['all'], windows: ['unknown'], modelScope: 'gemini', modelIds: [] },
  author: { handle: '_mohansolo', displayName: 'Varun Mohan' },
  source: { origin: 'x', postId: '2128000000000000001', url: 'https://x.com/_mohansolo/status/2128000000000000001' },
  schedulePrecision: 'datetime',
  scheduleState: 'pending',
  scheduleWindow: { startAt: '2026-12-02T00:00:00.000Z', endAt: '2026-12-02T06:00:00.000Z' },
  detailUrl: 'https://agyreset.com/zh/history/1796115600000'
};

test('normalizeResetRecord parses real agyreset.com schema and sanitizes external URLs', () => {
  const rec = normalizeResetRecord(SAMPLE_COMPLETED_RECORD);
  assert.equal(rec.id, SAMPLE_COMPLETED_RECORD.signalId);
  assert.equal(rec.kind, 'reset_completed');
  assert.equal(rec.resetType, 'global');
  assert.equal(rec.displayText, '正在重置 AGY 上所有用户的 Gemini 配额');
  assert.equal(rec.modelScope, 'gemini');
  assert.equal(rec.detailUrl, SAMPLE_COMPLETED_RECORD.detailUrl);
  assert.equal(rec.sourceUrl, SAMPLE_COMPLETED_RECORD.source.url);

  // Reject untrusted / non-https URLs
  const malicious = normalizeResetRecord({
    ...SAMPLE_COMPLETED_RECORD,
    detailUrl: 'javascript:alert(1)',
    source: { url: 'https://evil.example/phish' }
  });
  assert.equal(malicious.detailUrl, 'https://agyreset.com/zh');
  assert.equal(malicious.sourceUrl, '');
  assert.equal(sanitizeExternalUrl('file:///C:/Windows/calc.exe', ['agyreset.com']), '');
});

test('evaluateResetNotifications silently baselines historical resets on first launch while surfacing active schedules and new events', () => {
  const latestGlobal = normalizeResetRecord(SAMPLE_COMPLETED_RECORD);
  const nextScheduled = normalizeResetRecord(SAMPLE_SCHEDULED_RECORD);
  const nowMs = Date.parse('2026-12-01T10:00:00.000Z');

  // First launch with only historical completed reset -> silent baseline, no popup alert
  const firstOnlyCompleted = evaluateResetNotifications(
    { status: 'ok', latestGlobal, latestBanked: null, nextScheduled: null },
    { baselineInit: false },
    nowMs
  );
  assert.equal(firstOnlyCompleted.newAlert, null);
  assert.deepEqual(firstOnlyCompleted.prefsPatch, {
    globalResetBaselineInit: true,
    lastSeenGlobalResetId: latestGlobal.id,
    lastSeenBankedResetId: ''
  });

  // First launch with an active upcoming schedule -> still surfaces actionable schedule warning
  const firstWithSchedule = evaluateResetNotifications(
    { status: 'ok', latestGlobal, latestBanked: null, nextScheduled },
    { baselineInit: false },
    nowMs
  );
  assert.equal(firstWithSchedule.newAlert.kind, 'reset_scheduled');
  assert.equal(firstWithSchedule.newAlert.id, nextScheduled.id);

  // After baseline: same IDs produce no duplicate alert
  const steady = evaluateResetNotifications(
    { status: 'ok', latestGlobal, latestBanked: null, nextScheduled },
    {
      baselineInit: true,
      lastSeenGlobalResetId: latestGlobal.id,
      lastSeenScheduledResetId: nextScheduled.id,
      lastSeenBankedResetId: ''
    },
    nowMs
  );
  assert.equal(steady.newAlert, null);

  // After baseline: brand new global reset ID triggers reset_completed alert immediately
  const newerGlobal = normalizeResetRecord({ ...SAMPLE_COMPLETED_RECORD, signalId: 'rs_brand_new_999' });
  const triggered = evaluateResetNotifications(
    { status: 'ok', latestGlobal: newerGlobal, latestBanked: null, nextScheduled: null },
    {
      baselineInit: true,
      lastSeenGlobalResetId: latestGlobal.id,
      lastSeenScheduledResetId: nextScheduled.id,
      lastSeenBankedResetId: ''
    },
    nowMs
  );
  assert.equal(triggered.newAlert.kind, 'reset_completed');
  assert.equal(triggered.newAlert.id, 'rs_brand_new_999');
});

test('GlobalResetMonitor parses status, backs off on 429 Retry-After, and skips fulfilled schedules', async () => {
  let clock = Date.parse('2026-12-01T10:00:00.000Z');
  let mode = 'ok';
  const seenUpdates = [];
  const monitor = new GlobalResetMonitor({
    now: () => clock,
    random: () => 0,
    pollIntervalMs: 600_000,
    jitterMs: 0,
    fetchImpl: async () => {
      if (mode === '429') {
        return {
          status: 429,
          headers: new Map([['retry-after', '600'], ['x-ratelimit-remaining', '0']]),
          text: async () => JSON.stringify({ ok: false })
        };
      }
      return {
        status: 200,
        headers: new Map([['x-ratelimit-remaining', '58'], ['x-ratelimit-reset', '2026-12-01T11:00:00.000Z']]),
        text: async () => JSON.stringify({
          ok: true,
          data: {
            latestGlobal: SAMPLE_COMPLETED_RECORD,
            latestBanked: null,
            nextScheduled: { ...SAMPLE_SCHEDULED_RECORD, scheduleState: 'fulfilled' }
          }
        })
      };
    },
    onUpdate: (st) => seenUpdates.push(st)
  });

  try {
    const r1 = await monitor.poll({ silent: true });
    assert.equal(r1.ok, true);
    assert.equal(r1.state.status, 'ok');
    assert.equal(r1.state.latestGlobal.id, SAMPLE_COMPLETED_RECORD.signalId);
    assert.equal(r1.state.nextScheduled, null); // fulfilled schedule filtered out
    assert.equal(r1.state.rateLimitRemaining, 58);

    mode = '429';
    const r2 = await monitor.poll({ silent: false, force: true });
    assert.equal(r2.ok, false);
    assert.equal(r2.rateLimited, true);
    assert.equal(r2.state.status, 'rate-limited');
    // Keeps previously fetched latestGlobal intact during rate limit
    assert.equal(r2.state.latestGlobal.id, SAMPLE_COMPLETED_RECORD.signalId);

    // Subsequent poll during backoff window skips network call cleanly
    const r3 = await monitor.poll({ silent: true });
    assert.equal(r3.rateLimited, true);
    assert.equal(seenUpdates.length, 2);
  } finally {
    monitor.stop();
  }

  assert.equal(parseRetryAfterMs('600', null, clock), 600_000);
});

test('computePetCueQueue enforces single-slot priority order and promotes queued cue on consumption', () => {
  const updateAvail = computeUpdateCueState({
    updateState: { stage: 'available', latestVersion: '0.4.0', canAutoInstall: true, mode: 'nsis' }
  });
  const updateDownloading = computeUpdateCueState({
    updateState: { stage: 'downloading', latestVersion: '0.4.0', percent: 55, canAutoInstall: true, mode: 'nsis' }
  });
  const updateReady = computeUpdateCueState({
    updateState: { stage: 'downloaded', latestVersion: '0.4.0', percent: 100, canAutoInstall: true, mode: 'nsis' }
  });
  const resetCompleted = computeResetCueState({
    activeResetAlert: { id: 'rs_1', kind: 'reset_completed', resetType: 'global', summary: '官方已确认全局重置（Gemini）' }
  });

  // 1. Reset outranks available update and exposes queued update as nextCue
  const q1 = computePetCueQueue({ updateCue: updateAvail, resetCue: resetCompleted });
  assert.equal(q1.category, 'reset');
  assert.equal(q1.stage, 'reset_completed');
  assert.equal(q1.queuedCount, 1);
  assert.equal(q1.nextCue.category, 'update');
  assert.equal(q1.nextCue.version, '0.4.0');

  // 2. Consuming reset promotes available update to top with queuedCount = 0
  const afterConsume = computePetCueQueue({ updateCue: updateAvail, resetCue: null });
  assert.equal(afterConsume.category, 'update');
  assert.equal(afterConsume.stage, 'available');
  assert.equal(afterConsume.queuedCount, 0);
  assert.equal(afterConsume.nextCue, null);

  // 3. Reset also outranks downloaded update
  const q2 = computePetCueQueue({ updateCue: updateReady, resetCue: resetCompleted });
  assert.equal(q2.category, 'reset');
  assert.equal(q2.nextCue.stage, 'downloaded');

  // 4. Active download progress ring outranks reset so progress never disappears
  const q3 = computePetCueQueue({ updateCue: updateDownloading, resetCue: resetCompleted });
  assert.equal(q3.category, 'update');
  assert.equal(q3.stage, 'downloading');
  assert.equal(q3.queuedCount, 1);
  assert.equal(q3.nextCue.category, 'reset');
});
