'use strict';

/**
 * Global Multi-Conversation State Machine (inspired by CodexStatus IslandState).
 *
 * Tracks ALL Antigravity conversations concurrently across workspaces/projects:
 *   - Priority: waiting > running > recently-completed > idle
 *   - Per-conversation turnBaseline (quota 5h/weekly + token count) so switching
 *     conversations in Antigravity NEVER drops background turn tracking or quota delta reporting.
 *   - Independent review alert deduplication + grace suppression.
 */

const PHASE_PRIORITY = {
  waiting: 0,
  running: 1,
  idle: 2
};

function selectQuotaGroupForModel(quota, modelLabel = '') {
  const groups = (quota && Array.isArray(quota.groups)) ? quota.groups : [];
  if (groups.length === 0) return { groups, activeGrp: null, fiveH: null, weekly: null };
  const activeGrp = (
    modelLabel && /claude|gpt|opus|sonnet|haiku/i.test(modelLabel)
      ? groups.find((g) => /claude/i.test(g.label || g.key || ''))
      : (modelLabel && /argon/i.test(modelLabel)
          ? groups.find((g) => /argon/i.test(g.label || g.key || ''))
          : groups.find((g) => /gemini/i.test(g.label || g.key || '') && !/argon/i.test(g.label || g.key || '')))
  ) || groups[0] || null;
  const buckets = activeGrp && Array.isArray(activeGrp.buckets) ? activeGrp.buckets : [];
  const fiveH = buckets.find((b) => b.windowKind === '5h') || buckets[0] || null;
  const weekly = buckets.find((b) => b.windowKind === 'weekly') || null;
  return { groups, activeGrp, fiveH, weekly };
}

function getBucketUsedPct(bucket) {
  if (!bucket || typeof bucket !== 'object') return null;
  if (typeof bucket.usedPct === 'number' && Number.isFinite(bucket.usedPct)) return bucket.usedPct;
  if (typeof bucket.remainingPct === 'number' && Number.isFinite(bucket.remainingPct)) {
    return Math.round((100 - bucket.remainingPct) * 10) / 10;
  }
  return null;
}

class SessionStateMachine {
  constructor(options = {}) {
    this.now = options.now || (() => Date.now());
    this.tasks = new Map(); // convId -> internal task state
    this.alertedWaitKeys = new Set();
    this.dismissedWaitKeys = new Set();
    this.waitGraceUntil = new Map(); // key or conv:<id> -> expiryMs
    this.pinnedConvId = '';
    this.initialized = false;
    this.lastQuota = null;
    this.lastPlan = null;
    this.connectionState = 'offline';
    this.lastSyncMs = 0;
    this.usageStats = null;
  }

  setPinnedConversation(convId) {
    this.pinnedConvId = typeof convId === 'string' ? convId.trim().toLowerCase() : '';
  }

  dismissWaitAlert(waitItem, graceMs = 3000) {
    if (!waitItem) return;
    const exp = this.now() + graceMs;
    if (waitItem.key) {
      this.dismissedWaitKeys.add(waitItem.key);
      this.waitGraceUntil.set(waitItem.key, exp);
    }
    if (waitItem.convId) {
      this.waitGraceUntil.set(`conv:${waitItem.convId}`, exp);
    }
  }

  _isGraceSuppressed(convId, waitKey) {
    const ts = this.now();
    for (const [k, exp] of this.waitGraceUntil.entries()) {
      if (exp <= ts) this.waitGraceUntil.delete(k);
    }
    if (waitKey && (this.waitGraceUntil.get(waitKey) || 0) > ts) return true;
    if (convId && (this.waitGraceUntil.get(`conv:${convId}`) || 0) > ts) return true;
    return false;
  }

  _captureBaseline(conv, quota) {
    const { activeGrp, fiveH, weekly } = selectQuotaGroupForModel(quota, conv.modelLabel || '');
    return {
      convId: conv.id,
      startedAtMs: this.now(),
      totalTokens: Number(conv.totalTokens) || 0,
      modelLabel: conv.modelLabel || '',
      projectName: conv.projectName || '',
      title: conv.title || '',
      groupKey: (activeGrp && activeGrp.key) || '',
      groupLabel: (activeGrp && activeGrp.label) || 'Gemini',
      quota5hUsed: getBucketUsedPct(fiveH),
      quotaWeekUsed: getBucketUsedPct(weekly)
    };
  }

  /**
   * Computes a turn-completion summary for a conversation using its saved turnBaseline
   * and the latest quota + conversation state.
   */
  computeTurnSummary(convId, baseline, latestQuota = this.lastQuota) {
    const task = this.tasks.get(convId);
    const conv = task ? task.conv : null;
    const { groups, activeGrp, fiveH, weekly } = selectQuotaGroupForModel(
      latestQuota,
      (conv && conv.modelLabel) || (baseline && baseline.modelLabel) || ''
    );
    const matchedGrp = (baseline && baseline.groupKey && groups.find((g) => g.key === baseline.groupKey)) || activeGrp;
    const mBuckets = matchedGrp && Array.isArray(matchedGrp.buckets) ? matchedGrp.buckets : [];
    const mFiveH = mBuckets.find((b) => b.windowKind === '5h') || mBuckets[0] || fiveH;
    const mWeekly = mBuckets.find((b) => b.windowKind === 'weekly') || weekly;

    const after5Used = getBucketUsedPct(mFiveH);
    const afterWeekUsed = getBucketUsedPct(mWeekly);

    const delta5h = (baseline && baseline.quota5hUsed !== null && after5Used !== null)
      ? Math.max(0, Math.round((after5Used - baseline.quota5hUsed) * 10) / 10)
      : null;
    const deltaWeek = (baseline && baseline.quotaWeekUsed !== null && afterWeekUsed !== null)
      ? Math.max(0, Math.round((afterWeekUsed - baseline.quotaWeekUsed) * 10) / 10)
      : null;

    const afterTotTok = conv ? (Number(conv.totalTokens) || 0) : ((baseline && baseline.totalTokens) || 0);
    const deltaTokens = Math.max(0, afterTotTok - ((baseline && baseline.totalTokens) || 0));

    return {
      convId,
      projectName: (conv && conv.projectName) || (baseline && baseline.projectName) || '',
      title: (conv && conv.title) || (baseline && baseline.title) || '对话',
      groupShort: matchedGrp
        ? String(matchedGrp.label || 'Gemini').replace(/\s*models?\s*/gi, '').trim()
        : 'Gemini',
      delta5h,
      deltaWeek,
      rem5h: mFiveH && typeof mFiveH.remainingPct === 'number' ? mFiveH.remainingPct : null,
      remWeek: mWeekly && typeof mWeekly.remainingPct === 'number' ? mWeekly.remainingPct : null,
      deltaTokens,
      ctxPct: conv && conv.contextPct !== null && conv.contextPct !== undefined ? conv.contextPct : null,
      completedAtMs: this.now()
    };
  }

  /**
   * Ingests a full telemetry snapshot and emits transition events:
   *  - newReviewAlerts: newly triggered waiting steps across any conversation
   *  - resolvedReviewAlerts: wait keys that cleared
   *  - completedTurns: conversations that transitioned from running -> idle (carrying their turnBaseline)
   */
  ingest(rawSnapshot) {
    const ts = this.now();
    const isFirstSync = !this.initialized;
    this.initialized = true;

    this.connectionState = rawSnapshot.connectionState || 'offline';
    if (rawSnapshot.quota) this.lastQuota = rawSnapshot.quota;
    if (rawSnapshot.plan) this.lastPlan = rawSnapshot.plan;
    if (rawSnapshot.usageStats) this.usageStats = rawSnapshot.usageStats;
    this.lastSyncMs = ts;

    const incomingConvs = Array.isArray(rawSnapshot.conversations) ? rawSnapshot.conversations : [];
    const seenIds = new Set();

    const newReviewAlerts = [];
    const completedTurns = [];
    const activeWaitKeys = new Set();

    for (const conv of incomingConvs) {
      if (!conv || !conv.id) continue;
      const cid = String(conv.id).trim().toLowerCase();
      seenIds.add(cid);

      const prevTask = this.tasks.get(cid);
      const prevPhase = prevTask ? prevTask.phase : 'idle';

      // Respect grace suppression for recently dismissed wait steps
      let effectivePhase = conv.phase || 'idle';
      let waitInfo = conv.waitInfo || null;
      if (effectivePhase === 'waiting' && waitInfo) {
        if (this._isGraceSuppressed(cid, waitInfo.key)) {
          effectivePhase = conv.isThinking ? 'running' : 'idle';
          waitInfo = null;
        } else {
          activeWaitKeys.add(waitInfo.key);
        }
      }

      let turnBaseline = prevTask ? prevTask.turnBaseline : null;
      let lastCompletedAtMs = prevTask ? prevTask.lastCompletedAtMs : 0;

      // Transition: idle -> running (or already running on first sync)
      if (effectivePhase === 'running') {
        if (!turnBaseline) {
          turnBaseline = this._captureBaseline(conv, this.lastQuota);
        } else {
          // Keep metadata fresh as title/project/model resolves mid-turn
          if (conv.projectName) turnBaseline.projectName = conv.projectName;
          if (conv.title) turnBaseline.title = conv.title;
          if (conv.modelLabel && !turnBaseline.modelLabel) turnBaseline.modelLabel = conv.modelLabel;
        }
      }

      // Transition: waiting -> still waiting or new waiting step
      if (effectivePhase === 'waiting' && waitInfo) {
        // Ensure we keep any existing turnBaseline across a wait-for-approval pause!
        if (!turnBaseline) {
          turnBaseline = this._captureBaseline(conv, this.lastQuota);
        }
        if (!this.alertedWaitKeys.has(waitInfo.key) && !this.dismissedWaitKeys.has(waitInfo.key)) {
          this.alertedWaitKeys.add(waitInfo.key);
          newReviewAlerts.push({
            key: waitInfo.key,
            convId: cid,
            projectName: conv.projectName || conv.title || '当前项目',
            convTitle: conv.title || '',
            kind: waitInfo.kind || 'review',
            label: waitInfo.label || '审查需求待确认',
            stepIndex: waitInfo.stepIndex || 0,
            updatedAtMs: conv.lastActiveMs || ts
          });
        }
      }

      // Transition: running -> idle (actual turn completion!)
      // Note: Do NOT trigger turn completion if transitioning waiting -> running,
      // and do NOT trigger on initial startup sync.
      if (!isFirstSync && (prevPhase === 'running' || prevPhase === 'waiting') && effectivePhase === 'idle') {
        const base = turnBaseline || this._captureBaseline(conv, this.lastQuota);
        turnBaseline = null;
        lastCompletedAtMs = ts;
        completedTurns.push({
          convId: cid,
          baseline: base,
          projectName: conv.projectName || base.projectName || '',
          title: conv.title || base.title || '对话'
        });
      }

      this.tasks.set(cid, {
        id: cid,
        phase: effectivePhase,
        waitInfo,
        turnBaseline,
        lastCompletedAtMs,
        conv: {
          ...conv,
          id: cid,
          phase: effectivePhase,
          waitInfo
        }
      });
    }

    // Remove stale wait keys so future confirmations on the same conversation re-alert
    for (const k of Array.from(this.alertedWaitKeys)) {
      if (!activeWaitKeys.has(k)) this.alertedWaitKeys.delete(k);
    }
    for (const k of Array.from(this.dismissedWaitKeys)) {
      if (!activeWaitKeys.has(k)) this.dismissedWaitKeys.delete(k);
    }

    // Prune tasks no longer in top window if they are idle
    for (const [cid, task] of this.tasks.entries()) {
      if (!seenIds.has(cid)) {
        if (task.phase === 'running' && !isFirstSync && this.connectionState === 'online') {
          const base = task.turnBaseline;
          if (base) {
            completedTurns.push({
              convId: cid,
              baseline: base,
              projectName: task.conv.projectName || base.projectName || '',
              title: task.conv.title || base.title || '对话'
            });
          }
        }
        this.tasks.delete(cid);
      }
    }

    return {
      snapshot: this.getSnapshot(),
      events: {
        newReviewAlerts,
        completedTurns
      }
    };
  }

  getSnapshot() {
    const allTasks = Array.from(this.tasks.values());
    allTasks.sort((a, b) => {
      const pa = PHASE_PRIORITY[a.phase] ?? 9;
      const pb = PHASE_PRIORITY[b.phase] ?? 9;
      if (pa !== pb) return pa - pb;
      return (b.conv.lastActiveMs || 0) - (a.conv.lastActiveMs || 0);
    });

    const waiting = [];
    const running = [];
    for (const t of allTasks) {
      if (t.phase === 'waiting' && t.waitInfo) {
        waiting.push({
          key: t.waitInfo.key,
          convId: t.id,
          projectName: t.conv.projectName || t.conv.title || '当前项目',
          convTitle: t.conv.title || '',
          kind: t.waitInfo.kind || 'review',
          label: t.waitInfo.label || '审查需求待确认',
          stepIndex: t.waitInfo.stepIndex || 0,
          updatedAtMs: t.conv.lastActiveMs || 0
        });
      } else if (t.phase === 'running') {
        running.push(t.conv);
      }
    }

    // Choose focused conversation:
    // 1. User-pinned conversation if present
    // 2. Highest priority conversation (waiting > running > most recent active)
    let focusedTask = null;
    if (this.pinnedConvId && this.tasks.has(this.pinnedConvId)) {
      focusedTask = this.tasks.get(this.pinnedConvId);
    } else if (allTasks.length > 0) {
      focusedTask = allTasks[0];
    }

    const basePose = waiting.length > 0
      ? 'wait'
      : (running.length > 0 ? 'eat' : 'idle');

    // Badge ONLY shown when waiting > 0 or running > 0 (clean avatar on idle!)
    let badge = null;
    if (waiting.length > 0) {
      badge = {
        kind: 'wait',
        count: waiting.length,
        text: waiting.length > 1 ? `! ${waiting.length} 待确认` : '! 待确认'
      };
    } else if (running.length > 0) {
      badge = {
        kind: 'running',
        count: running.length,
        text: running.length > 1 ? `${running.length} 思考中` : '思考中'
      };
    }

    return {
      ts: this.lastSyncMs || this.now(),
      connectionState: this.connectionState,
      basePose,
      badge,
      counts: {
        waiting: waiting.length,
        running: running.length,
        total: allTasks.length
      },
      waitingProjects: waiting,
      runningConversations: running,
      conversations: allTasks.map((t) => ({
        ...t.conv,
        isPinned: Boolean(this.pinnedConvId && t.id === this.pinnedConvId)
      })),
      focusedConv: focusedTask ? {
        ...focusedTask.conv,
        isPinned: Boolean(this.pinnedConvId && focusedTask.id === this.pinnedConvId)
      } : null,
      pinnedConvId: this.pinnedConvId,
      quota: this.lastQuota,
      plan: this.lastPlan,
      usageStats: this.usageStats
    };
  }
}

module.exports = {
  SessionStateMachine,
  selectQuotaGroupForModel,
  getBucketUsedPct
};
