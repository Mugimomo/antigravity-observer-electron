'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SessionStateMachine } = require('../src/main/session-state-machine');
const { parseFullscreenLine } = require('../src/main/windows-fullscreen');

function makeQuota(rem5h, remWeek) {
  return {
    source: 'quota_summary',
    isCached: false,
    groups: [
      {
        key: 'gemini',
        label: 'Google Gemini',
        buckets: [
          { windowKind: '5h', windowLabel: '5-hour', remainingPct: rem5h, usedPct: Number((100 - rem5h).toFixed(1)), resetMs: Date.now() + 3600000 },
          { windowKind: 'weekly', windowLabel: 'Weekly', remainingPct: remWeek, usedPct: Number((100 - remWeek).toFixed(1)), resetMs: Date.now() + 86400000 }
        ]
      }
    ]
  };
}

test('SessionStateMachine tracks concurrent conversations across waiting, running, and background turn-end', () => {
  let clock = 100000;
  const sm = new SessionStateMachine({ now: () => clock });

  // Initial sync: both idle -> clean avatar (badge === null)
  const r0 = sm.ingest({
    connectionState: 'online',
    quota: makeQuota(95, 88),
    conversations: [
      { id: '11111111-1111-1111-1111-111111111111', title: '对话A', projectName: 'ProjA', phase: 'idle', totalTokens: 1000, modelLabel: 'Gemini 4', lastActiveMs: clock - 2000 },
      { id: '22222222-2222-2222-2222-222222222222', title: '对话B', projectName: 'ProjB', phase: 'idle', totalTokens: 500, modelLabel: 'Gemini 4', lastActiveMs: clock - 5000 }
    ]
  });
  assert.equal(r0.snapshot.basePose, 'idle');
  assert.equal(r0.snapshot.badge, null);
  assert.equal(r0.events.completedTurns.length, 0);

  // Tick 1: Conv A starts running while Conv B stays idle
  clock += 2000;
  const r1 = sm.ingest({
    connectionState: 'online',
    quota: makeQuota(95, 88),
    conversations: [
      { id: '11111111-1111-1111-1111-111111111111', title: '对话A', projectName: 'ProjA', phase: 'running', isThinking: true, totalTokens: 1000, modelLabel: 'Gemini 4', lastActiveMs: clock },
      { id: '22222222-2222-2222-2222-222222222222', title: '对话B', projectName: 'ProjB', phase: 'idle', totalTokens: 500, modelLabel: 'Gemini 4', lastActiveMs: clock - 7000 }
    ]
  });
  assert.equal(r1.snapshot.basePose, 'eat');
  assert.deepEqual(r1.snapshot.badge, { kind: 'running', count: 1, text: '思考中' });
  assert.equal(r1.snapshot.focusedConv.id, '11111111-1111-1111-1111-111111111111');

  // Tick 2: Conv B also starts running -> 2 思考中
  clock += 2000;
  const r2 = sm.ingest({
    connectionState: 'online',
    quota: makeQuota(94.5, 88),
    conversations: [
      { id: '11111111-1111-1111-1111-111111111111', title: '对话A', projectName: 'ProjA', phase: 'running', isThinking: true, totalTokens: 1400, modelLabel: 'Gemini 4', lastActiveMs: clock - 500 },
      { id: '22222222-2222-2222-2222-222222222222', title: '对话B', projectName: 'ProjB', phase: 'running', isThinking: true, totalTokens: 500, modelLabel: 'Gemini 4', lastActiveMs: clock }
    ]
  });
  assert.equal(r2.snapshot.counts.running, 2);
  assert.equal(r2.snapshot.badge.text, '2 思考中');

  // Tick 3: Conv A enters waiting -> priority switches to wait, emits 1 review alert
  clock += 2000;
  const waitInfo = { key: '11111111-1111-1111-1111-111111111111:4', kind: 'command', label: '终端命令待确认', stepIndex: 4 };
  const r3 = sm.ingest({
    connectionState: 'online',
    quota: makeQuota(94.0, 88),
    conversations: [
      { id: '11111111-1111-1111-1111-111111111111', title: '对话A', projectName: 'ProjA', phase: 'waiting', waitInfo, totalTokens: 1600, modelLabel: 'Gemini 4', lastActiveMs: clock },
      { id: '22222222-2222-2222-2222-222222222222', title: '对话B', projectName: 'ProjB', phase: 'running', isThinking: true, totalTokens: 700, modelLabel: 'Gemini 4', lastActiveMs: clock }
    ]
  });
  assert.equal(r3.snapshot.basePose, 'wait');
  assert.equal(r3.snapshot.badge.kind, 'wait');
  assert.equal(r3.events.newReviewAlerts.length, 1);
  assert.equal(r3.events.newReviewAlerts[0].projectName, 'ProjA');
  assert.equal(r3.events.completedTurns.length, 0);

  // Tick 4: Repeated poll with same wait key does NOT duplicate alert
  clock += 1200;
  const r4 = sm.ingest({
    connectionState: 'online',
    quota: makeQuota(94.0, 88),
    conversations: [
      { id: '11111111-1111-1111-1111-111111111111', title: '对话A', projectName: 'ProjA', phase: 'waiting', waitInfo, totalTokens: 1600, modelLabel: 'Gemini 4', lastActiveMs: clock },
      { id: '22222222-2222-2222-2222-222222222222', title: '对话B', projectName: 'ProjB', phase: 'running', isThinking: true, totalTokens: 900, modelLabel: 'Gemini 4', lastActiveMs: clock }
    ]
  });
  assert.equal(r4.events.newReviewAlerts.length, 0);

  // Tick 5: User confirms Conv A -> goes back to running (must NOT emit completedTurns)
  clock += 1200;
  const r5 = sm.ingest({
    connectionState: 'online',
    quota: makeQuota(93.8, 88),
    conversations: [
      { id: '11111111-1111-1111-1111-111111111111', title: '对话A', projectName: 'ProjA', phase: 'running', isThinking: true, totalTokens: 1900, modelLabel: 'Gemini 4', lastActiveMs: clock },
      { id: '22222222-2222-2222-2222-222222222222', title: '对话B', projectName: 'ProjB', phase: 'running', isThinking: true, totalTokens: 1100, modelLabel: 'Gemini 4', lastActiveMs: clock }
    ]
  });
  assert.equal(r5.snapshot.basePose, 'eat');
  assert.equal(r5.events.completedTurns.length, 0);

  // Tick 6: Conv A finishes while Conv B is STILL running -> emits turn-end for A with original baseline!
  clock += 2000;
  const r6 = sm.ingest({
    connectionState: 'online',
    quota: makeQuota(93.2, 87.8),
    conversations: [
      { id: '11111111-1111-1111-1111-111111111111', title: '对话A', projectName: 'ProjA', phase: 'idle', totalTokens: 2800, contextPct: 24.5, modelLabel: 'Gemini 4', lastActiveMs: clock },
      { id: '22222222-2222-2222-2222-222222222222', title: '对话B', projectName: 'ProjB', phase: 'running', isThinking: true, totalTokens: 1300, modelLabel: 'Gemini 4', lastActiveMs: clock }
    ]
  });
  assert.equal(r6.snapshot.basePose, 'eat');
  assert.equal(r6.snapshot.badge.text, '思考中');
  assert.equal(r6.events.completedTurns.length, 1);
  assert.equal(r6.events.completedTurns[0].convId, '11111111-1111-1111-1111-111111111111');

  const summaryA = sm.computeTurnSummary(r6.events.completedTurns[0].convId, r6.events.completedTurns[0].baseline, makeQuota(93.2, 87.8));
  assert.equal(summaryA.projectName, 'ProjA');
  assert.equal(summaryA.delta5h, 1.8);
  assert.equal(summaryA.deltaTokens, 1800);
  assert.equal(summaryA.ctxPct, 24.5);

  // Tick 7: Pinning Conv A focuses it even while Conv B runs
  sm.setPinnedConversation('11111111-1111-1111-1111-111111111111');
  assert.equal(sm.getSnapshot().focusedConv.id, '11111111-1111-1111-1111-111111111111');
  sm.setPinnedConversation('');
  assert.equal(sm.getSnapshot().focusedConv.id, '22222222-2222-2222-2222-222222222222');
});

test('parseFullscreenLine ignores desktop shell and self PID', () => {
  assert.deepEqual(
    parseFullscreenLine('{"fullscreen":true,"pid":9999,"windowClass":"Progman"}', 1234),
    { fullscreen: false, pid: 9999, windowClass: 'Progman' }
  );
  assert.deepEqual(
    parseFullscreenLine('{"fullscreen":true,"pid":1234,"windowClass":"Chrome_WidgetWin_1"}', 1234),
    { fullscreen: false, pid: 1234, windowClass: 'Chrome_WidgetWin_1' }
  );
  assert.deepEqual(
    parseFullscreenLine('{"fullscreen":true,"pid":5555,"windowClass":"UnrealWindow"}', 1234),
    { fullscreen: true, pid: 5555, windowClass: 'UnrealWindow' }
  );
});
