'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { PrefsStore, BUILTIN_SKINS, FRAME_KEYS } = require('../src/main/prefs-store');
const { loadBootAssets } = require('../src/main/assets-loader');
const { AntigravityTelemetry, parseQuotaSummaryResponse } = require('../src/main/antigravity-telemetry');

test('PrefsStore migrates from plugin hud_prefs.json strictly read-only without modifying source file', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neko-prefs-test-'));
  try {
    const pluginDir = path.join(tmpRoot, 'plugins', 'gemini-neko-cockpit');
    const configDir = path.join(tmpRoot, 'antigravity-neko-desktop');
    fs.mkdirSync(pluginDir, { recursive: true });

    const originalPluginPrefs = JSON.stringify({
      prefsVersion: 2,
      enabled: true,
      showStatsBar: true,
      size: 124,
      skin: 'heterochromia',
      patCount: 42,
      customDialogues: ['喵呜测试']
    }, null, 2);
    const pluginPrefsPath = path.join(pluginDir, 'hud_prefs.json');
    fs.writeFileSync(pluginPrefsPath, originalPluginPrefs, 'utf8');
    const statBefore = fs.statSync(pluginPrefsPath);

    const store = new PrefsStore({ configDir, pluginDir });
    const loaded = store.load();
    assert.equal(loaded.migratedFromPlugin, true);
    assert.equal(loaded.skin, 'heterochromia');
    assert.equal(loaded.size, 124);
    assert.equal(loaded.patCount, 42);
    assert.deepEqual(loaded.customDialogues, ['喵呜测试']);

    // Mutate standalone prefs and verify plugin file is COMPLETELY untouched
    store.save({ skin: 'purple', size: 96, patCount: 50 });
    const statAfter = fs.statSync(pluginPrefsPath);
    assert.equal(fs.readFileSync(pluginPrefsPath, 'utf8'), originalPluginPrefs);
    assert.equal(statAfter.mtimeMs, statBefore.mtimeMs);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('AntigravityTelemetry offline mode parses local transcripts, 7d stats, breakdown, and cached quota', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neko-telemetry-test-'));
  try {
    const configDir = path.join(tmpRoot, 'desktop-cfg');
    const appDataDir = path.join(tmpRoot, 'antigravity');
    const convId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const logDir = path.join(appDataDir, 'brain', convId, '.system_generated', 'logs');
    fs.mkdirSync(logDir, { recursive: true });

    const nowIso = new Date().toISOString();
    const lines = [
      JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>帮我分析缓存命中率</USER_REQUEST>' }),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: nowIso,
        input_tokens: 2000,
        cache_read_tokens: 8000,
        output_tokens: 500,
        tool_calls: [{ name: 'read_file', args: { Path: '/workspace/skills/demo-skill/SKILL.md' } }]
      }),
      JSON.stringify({ step_index: 2, type: 'GENERIC', content: 'A'.repeat(1200) }),
      JSON.stringify({
        step_index: 3,
        type: 'PLANNER_RESPONSE',
        created_at: nowIso,
        input_tokens: 1000,
        cache_read_tokens: 9000,
        output_tokens: 400,
        tool_calls: [{ name: 'edit_file', args: { Path: '/workspace/src/app.js' } }]
      }),
      JSON.stringify({ step_index: 4, type: 'GENERIC', content: 'edited ok' })
    ];
    fs.writeFileSync(path.join(logDir, 'transcript.jsonl'), lines.join('\n') + '\n', 'utf8');

    const prefsStore = new PrefsStore({ configDir, pluginDir: path.join(tmpRoot, 'no-plugin') });
    const cachedQuota = parseQuotaSummaryResponse({
      response: {
        groups: [
          {
            displayName: 'Google Gemini',
            buckets: [
              { bucketId: 'g5h', window: '5h', remainingFraction: 0.875, resetTime: new Date(Date.now() + 7200000).toISOString() },
              { bucketId: 'gw', window: 'weekly', remainingFraction: 0.65, resetTime: new Date(Date.now() + 259200000).toISOString() }
            ]
          }
        ]
      }
    });
    prefsStore.saveQuotaCache({ quota: cachedQuota, plan: { planName: 'Pro' } });

    const telemetry = new AntigravityTelemetry({
      appDataDir,
      daemonDir: path.join(appDataDir, 'daemon-missing'),
      projectsDir: path.join(tmpRoot, 'projects-missing'),
      pluginDir: path.join(tmpRoot, 'no-plugin'),
      prefsStore
    });

    const snap = await telemetry.collect({ forceRefresh: true });
    assert.equal(snap.connectionState, 'offline');
    assert.equal(snap.quota.isCached, true);
    assert.equal(snap.quota.groups[0].buckets[0].remainingPct, 87.5);
    assert.equal(snap.conversations.length, 1);
    assert.equal(snap.conversations[0].title, '帮我分析缓存命中率');
    assert.equal(snap.conversations[0].totalTokens, 20900);
    assert.equal(snap.conversations[0].cacheHitPct, 85);
    assert.equal(snap.usageStats.todayTokens, 20900);
    assert.equal(snap.usageStats.days.length, 7);
    assert.equal(snap.usageStats.ranges['1d'].bars.length, 8);
    assert.equal(snap.usageStats.ranges['7d'].bars.length, 7);
    assert.equal(snap.usageStats.ranges['30d'].bars.length, 30);
    assert.equal(snap.usageStats.ranges['1d'].totalTokens, 20900);
    assert.equal(snap.usageStats.ranges['7d'].cacheHitPct, 85);

    const bd = await telemetry.getContextBreakdown(convId);
    assert.equal(bd.id, convId);
    assert.equal(bd.activeSkills.length, 1);
    assert.equal(bd.activeSkills[0].name, 'demo-skill');
    assert.equal(bd.topFiles.length, 1);
    assert.equal(bd.topFiles[0].label, 'src/app.js');
    assert.equal(bd.topFiles[0].editCount, 1);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('AntigravityTelemetry excludes unpromoted BTW side chats and subagents until promoted', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neko-btw-test-'));
  try {
    const appDataDir = path.join(tmpRoot, 'antigravity');
    const daemonDir = path.join(appDataDir, 'daemon');
    fs.mkdirSync(daemonDir, { recursive: true });
    fs.writeFileSync(
      path.join(daemonDir, 'hub_test.json'),
      JSON.stringify({ pid: process.pid, httpPort: 59999, csrfToken: 'test-csrf' }),
      'utf8'
    );

    const mainId = '11111111-1111-1111-1111-111111111111';
    const btwId = '22222222-2222-2222-2222-222222222222';
    const subId = '33333333-3333-3333-3333-333333333333';

    // Write local transcripts for all three (BTW & subagent still count toward total usageStats)
    const nowIso = new Date().toISOString();
    for (const [id, firstLine] of [
      [mainId, { step_index: 0, type: 'USER_INPUT', content: '主对话需求' }],
      [btwId, { step_index: 0, type: 'USER_INPUT', content: '顺便问个小问题' }],
      [subId, { step_index: 0, type: 'SYSTEM_MESSAGE', content: `The following is a <SYSTEM_MESSAGE> sender=${mainId}` }]
    ]) {
      const dir = path.join(appDataDir, 'brain', id, '.system_generated', 'logs');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'transcript.jsonl'),
        [
          JSON.stringify(firstLine),
          JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: nowIso, input_tokens: 100, cache_read_tokens: 400, output_tokens: 50 })
        ].join('\n') + '\n',
        'utf8'
      );
    }

    let promoted = false;
    const mockHttp = async ({ path: reqPath }) => {
      if (reqPath.endsWith('/GetAllCascadeTrajectories')) {
        return {
          ok: true,
          status: 200,
          data: {
            trajectorySummaries: {
              [mainId]: { summary: '主对话', status: 'CASCADE_RUN_STATUS_IDLE', lastModifiedTime: nowIso, stepCount: 2 },
              [btwId]: { summary: '顺便问个小问题', status: 'CASCADE_RUN_STATUS_IDLE', lastModifiedTime: nowIso, stepCount: 2 }
            }
          }
        };
      }
      if (reqPath.endsWith('/ListConversations')) {
        const list = [{ id: mainId, metadata: {}, annotations: { title: '主对话' }, state: { runState: 'RUN_STATE_IDLE' } }];
        if (promoted) {
          list.push({ id: btwId, metadata: {}, annotations: { title: '顺便问个小问题' }, state: { runState: 'RUN_STATE_IDLE' } });
        }
        return { ok: true, status: 200, data: { conversations: list } };
      }
      return { ok: true, status: 200, data: {} };
    };

    const telemetry = new AntigravityTelemetry({
      appDataDir,
      daemonDir,
      projectsDir: path.join(tmpRoot, 'projects-missing'),
      pluginDir: path.join(tmpRoot, 'no-plugin'),
      httpRequest: mockHttp
    });

    // Before promotion: only mainId appears in conversations (btwId & subId hidden), but usageStats includes all 3 (550 * 3 = 1650)
    const snap1 = await telemetry.collect({ forceRefresh: true });
    assert.equal(snap1.connectionState, 'online');
    assert.deepEqual(snap1.conversations.map((c) => c.id), [mainId]);
    assert.equal(snap1.usageStats.todayTokens, 1650);

    // After promoting BTW in Antigravity: btwId appears in ListConversations -> now shown!
    promoted = true;
    const snap2 = await telemetry.collect({ forceRefresh: true });
    assert.deepEqual(new Set(snap2.conversations.map((c) => c.id)), new Set([mainId, btwId]));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('AntigravityTelemetry stays online on 2.36+ cold start when GetAllCascadeTrajectories returns empty {}', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neko-coldstart-test-'));
  try {
    const appDataDir = path.join(tmpRoot, 'antigravity');
    const daemonDir = path.join(appDataDir, 'daemon');
    fs.mkdirSync(daemonDir, { recursive: true });
    fs.writeFileSync(
      path.join(daemonDir, 'hub_55443.json'),
      JSON.stringify({ pid: process.pid, httpPort: 55443, csrfToken: 'csrf-236', lsVersion: '2.36.0' }),
      'utf8'
    );

    const idleId = '44444444-4444-4444-4444-444444444444';
    const nowIso = new Date().toISOString();
    const logDir = path.join(appDataDir, 'brain', idleId, '.system_generated', 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(
      path.join(logDir, 'transcript.jsonl'),
      [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '冷启动历史对话' }),
        JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: nowIso, input_tokens: 500, cache_read_tokens: 1500, output_tokens: 200 })
      ].join('\n') + '\n',
      'utf8'
    );

    const mockHttp = async ({ path: reqPath }) => {
      if (reqPath.endsWith('/GetAllCascadeTrajectories')) {
        // Proto3 omits empty trajectorySummaries map before any conversation is opened in 2.36.0
        return { ok: true, status: 200, data: {} };
      }
      if (reqPath.endsWith('/ListConversations')) {
        return {
          ok: true,
          status: 200,
          data: {
            conversations: [
              {
                id: idleId,
                metadata: { projectId: 'outside-of-project' },
                annotations: { title: '冷启动历史对话标题' },
                state: { runState: 'RUN_STATE_IDLE', updateTime: nowIso }
              }
            ]
          }
        };
      }
      if (reqPath.endsWith('/RetrieveUserQuotaSummary')) {
        return {
          ok: true,
          status: 200,
          data: {
            response: {
              groups: [
                {
                  displayName: 'Gemini Models',
                  buckets: [
                    { bucketId: 'g5h', window: '5h', remainingFraction: 0.92, resetTime: new Date(Date.now() + 3600000).toISOString() }
                  ]
                }
              ]
            }
          }
        };
      }
      if (reqPath.endsWith('/GetUserStatus')) {
        return { ok: true, status: 200, data: { userStatus: { planStatus: { planInfo: { planName: 'Pro' } } } } };
      }
      return { ok: true, status: 200, data: {} };
    };

    const telemetry = new AntigravityTelemetry({
      appDataDir,
      daemonDir,
      projectsDir: path.join(tmpRoot, 'projects-missing'),
      pluginDir: path.join(tmpRoot, 'no-plugin'),
      httpRequest: mockHttp
    });

    const snap = await telemetry.collect({ forceRefresh: true });
    assert.equal(snap.connectionState, 'online');
    assert.equal(snap.plan.planName, 'Pro');
    assert.equal(snap.quota.isCached, false);
    assert.equal(snap.quota.groups[0].buckets[0].remainingPct, 92);
    assert.equal(snap.conversations.length, 1);
    assert.equal(snap.conversations[0].id, idleId);
    assert.equal(snap.conversations[0].title, '冷启动历史对话标题');
    assert.equal(snap.conversations[0].totalTokens, 2200);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('fetchGeneratorMetadata computes median tok/s from responseOutputTokens and excludes thinking/spike inflation', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neko-speed-test-'));
  try {
    const appDataDir = path.join(tmpRoot, 'antigravity');
    const daemonDir = path.join(appDataDir, 'daemon');
    fs.mkdirSync(daemonDir, { recursive: true });
    fs.writeFileSync(
      path.join(daemonDir, 'hub_55443.json'),
      JSON.stringify({ pid: process.pid, httpPort: 55443, csrfToken: 'csrf-spd' }),
      'utf8'
    );

    const mockHttp = async ({ path: reqPath }) => {
      if (reqPath.endsWith('/GetCascadeTrajectoryGeneratorMetadata')) {
        return {
          ok: true,
          status: 200,
          data: {
            generatorMetadata: [
              // Valid sample 1: 40 tok / 1s = 40 tok/s
              { chatModel: { modelDisplayName: 'Gemini 4', streamingDuration: '1.0s', usage: { responseOutputTokens: 40, thinkingOutputTokens: 500 } } },
              // Valid sample 2: 60 tok / 1s = 60 tok/s
              { chatModel: { modelDisplayName: 'Gemini 4', streamingDuration: '1.0s', usage: { responseOutputTokens: 60, thinkingOutputTokens: 300 } } },
              // Valid sample 3: 100 tok / 2s = 50 tok/s
              { chatModel: { modelDisplayName: 'Gemini 4', streamingDuration: '2.0s', usage: { responseOutputTokens: 100 } } },
              // Thinking-only step (no responseOutputTokens, thinkingOutputTokens > 0) -> MUST be excluded
              { chatModel: { modelDisplayName: 'Gemini 4', streamingDuration: '1.0s', usage: { outputTokens: 500, thinkingOutputTokens: 500 } } },
              // Unreasonable spike (>600 tok/s) -> MUST be excluded
              { chatModel: { modelDisplayName: 'Gemini 4', streamingDuration: '1.0s', usage: { responseOutputTokens: 1200 } } }
            ]
          }
        };
      }
      return { ok: true, status: 200, data: {} };
    };

    const telemetry = new AntigravityTelemetry({
      appDataDir,
      daemonDir,
      projectsDir: path.join(tmpRoot, 'projects-missing'),
      pluginDir: path.join(tmpRoot, 'no-plugin'),
      httpRequest: mockHttp
    });

    const gm = await telemetry.fetchGeneratorMetadata('55555555-5555-5555-5555-555555555555', 5, true);
    // Median of [40, 50, 60] = 50
    assert.equal(gm.tokPerSec, 50);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('loadBootAssets loads all 7 built-in 5-frame skins cleanly', () => {
  const bundledAssetsDir = path.resolve(__dirname, '..', 'assets');
  assert.equal(BUILTIN_SKINS.length, 7);
  for (const skin of BUILTIN_SKINS) {
    const loaded = loadBootAssets({ skin, customFrames: {} }, { bundledAssetsDir, pluginAssetsDir: '' });
    assert.ok(loaded.builtinSkins[skin], `missing skin ${skin}`);
    for (const frame of FRAME_KEYS) {
      assert.ok(loaded.builtinSkins[skin][frame].startsWith('data:image/webp;base64,'), `missing ${skin}/${frame}`);
      assert.equal(loaded.frames[frame], loaded.builtinSkins[skin][frame]);
    }
  }
});
