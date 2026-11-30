'use strict';

const fs = require('node:fs');

const TRUNCATED_BYTES_RE = /<truncated\s+(\d+)\s+bytes>/gi;
const SKILL_PATH_RE = /\/skills\/([^/]+)\/(.+)$/i;
const SENDER_UUID_RE = /\bsender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?![/a-z0-9_-])/i;

function isFile(p) {
  try {
    return fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    return false;
  }
}

function cleanUserPrompt(rawContent) {
  if (!rawContent || typeof rawContent !== 'string') return '';
  let text = rawContent;
  const reqMatch = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(text);
  if (reqMatch) {
    text = reqMatch[1];
  } else {
    text = text
      .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
      .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '')
      .replace(/<EPHEMERAL_MESSAGE>[\s\S]*?<\/EPHEMERAL_MESSAGE>/gi, '');
  }
  return text.replace(/\r\n/g, '\n').trim();
}

function estimateRawUtf8Bytes(str) {
  if (!str || typeof str !== 'string') return 0;
  let total = Buffer.byteLength(str, 'utf8');
  if (str.includes('<truncated ')) {
    TRUNCATED_BYTES_RE.lastIndex = 0;
    let m;
    while ((m = TRUNCATED_BYTES_RE.exec(str)) !== null) {
      const extra = parseInt(m[1], 10);
      if (Number.isFinite(extra) && extra > 0) total += extra;
    }
  }
  return total;
}

function cleanTranscriptArgString(val) {
  if (val === null || val === undefined) return '';
  if (typeof val !== 'string') return String(val);
  let s = val.trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      const parsed = JSON.parse(s);
      if (typeof parsed === 'string') return parsed;
    } catch {}
  }
  if (s.startsWith('"')) s = s.slice(1);
  if (s.endsWith('"')) s = s.slice(0, -1);
  return s
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t');
}

function estimateToolArgsBytes(args) {
  if (!args || typeof args !== 'object') return 0;
  let total = 0;
  for (const [k, v] of Object.entries(args)) {
    total += Buffer.byteLength(k, 'utf8');
    if (typeof v === 'string') {
      total += estimateRawUtf8Bytes(cleanTranscriptArgString(v));
    } else if (v !== null && v !== undefined) {
      total += estimateRawUtf8Bytes(JSON.stringify(v));
    }
  }
  return total;
}

function extractToolFilePath(args) {
  if (!args || typeof args !== 'object') return '';
  const raw =
    args.Path ??
    args.AbsolutePath ??
    args.TargetFile ??
    args.DirectoryPath ??
    args.SearchPath ??
    args.SearchDirectory ??
    args.path ??
    '';
  const cleaned = cleanTranscriptArgString(raw).trim();
  if (!cleaned) return '';
  return cleaned.replace(/\\\\/g, '/').replace(/\\/g, '/');
}

function extractSkillFromPath(normPath) {
  if (!normPath) return null;
  const m = SKILL_PATH_RE.exec(normPath);
  if (!m) return null;
  return { skillName: m[1], relFile: m[2] };
}

function formatToolStepTarget(toolName, args) {
  const safeArgs = args && typeof args === 'object' ? args : {};
  const normPath = extractToolFilePath(safeArgs);

  if (toolName === 'read_file' || toolName === 'view_file') {
    const skillInfo = extractSkillFromPath(normPath);
    let label = skillInfo
      ? `${skillInfo.skillName}/${skillInfo.relFile}`
      : (normPath.split('/').filter(Boolean).pop() || normPath || toolName);
    const startLine = cleanTranscriptArgString(safeArgs.StartLine ?? safeArgs.start_line ?? '').trim();
    const endLine = cleanTranscriptArgString(safeArgs.EndLine ?? safeArgs.end_line ?? '').trim();
    if (startLine && endLine) label += ` (L${startLine}-${endLine})`;
    else if (startLine) label += ` (L${startLine}+)`;
    return label;
  }

  if (
    toolName === 'edit_file' ||
    toolName === 'write_file' ||
    toolName === 'replace_file_content' ||
    toolName === 'multi_replace_file_content' ||
    toolName === 'delete_file'
  ) {
    return normPath.split('/').filter(Boolean).pop() || normPath || toolName;
  }

  if (toolName === 'run_command') {
    const cmd = cleanTranscriptArgString(safeArgs.CommandLine ?? safeArgs.command ?? safeArgs.toolSummary ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cmd) return 'run_command';
    return cmd.length > 64 ? cmd.slice(0, 61) + '...' : cmd;
  }

  if (toolName === 'grep_search') {
    const q = cleanTranscriptArgString(safeArgs.Query ?? safeArgs.query ?? '').replace(/\s+/g, ' ').trim();
    const base = normPath ? normPath.split('/').filter(Boolean).pop() : '';
    const qPart = q ? `"${q.length > 36 ? q.slice(0, 33) + '...' : q}"` : 'grep';
    return base ? `${qPart} in ${base}` : qPart;
  }

  for (const val of Object.values(safeArgs)) {
    const cleaned = cleanTranscriptArgString(val).replace(/\s+/g, ' ').trim();
    if (cleaned) return cleaned.length > 50 ? cleaned.slice(0, 47) + '...' : cleaned;
  }
  return toolName;
}

function classifyToolCategory(toolName) {
  if (
    toolName === 'read_file' ||
    toolName === 'view_file' ||
    toolName === 'view_file_outline' ||
    toolName === 'view_code_item' ||
    toolName === 'grep_search' ||
    toolName === 'find_by_name' ||
    toolName === 'list_dir'
  ) {
    return 'file_reads_search';
  }
  if (
    toolName === 'run_command' ||
    toolName === 'manage_task' ||
    toolName === 'command_status' ||
    toolName === 'send_command_input' ||
    toolName === 'read_terminal' ||
    toolName === 'schedule'
  ) {
    return 'terminal_tasks';
  }
  if (
    toolName === 'edit_file' ||
    toolName === 'write_file' ||
    toolName === 'replace_file_content' ||
    toolName === 'multi_replace_file_content' ||
    toolName === 'delete_file'
  ) {
    return 'code_edits_writes';
  }
  return 'subagents_mcp';
}

function calcExactCacheHitPct(inTok, cacheTok) {
  const i = Number(inTok) || 0;
  const c = Number(cacheTok) || 0;
  const denom = i + c;
  if (denom <= 0) return null;
  const pct = (c / denom) * 100;
  return pct >= 100 ? 100 : Math.round(pct * 10) / 10;
}

function buildContextBreakdownForTranscript(convId, transcriptPath, summaryEntry = null, observedCeiling = 0) {
  const categoriesMap = {
    file_reads_search: { id: 'file_reads_search', label: '文件读取与搜索', count: 0, bytes: 0, estTokens: 0 },
    terminal_tasks: { id: 'terminal_tasks', label: '终端命令与任务', count: 0, bytes: 0, estTokens: 0 },
    code_edits_writes: { id: 'code_edits_writes', label: '代码编辑与写入', count: 0, bytes: 0, estTokens: 0 },
    subagents_mcp: { id: 'subagents_mcp', label: '子代理与扩展工具', count: 0, bytes: 0, estTokens: 0 }
  };

  const stepsByIdx = new Map();
  const unindexedSteps = [];
  let totalInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalOutputTokens = 0;
  let rounds = 0;
  let maxStepCount = 0;

  if (transcriptPath && isFile(transcriptPath)) {
    try {
      const rawText = fs.readFileSync(transcriptPath, 'utf8');
      const lines = rawText.split('\n');
      for (const ln of lines) {
        const line = ln.trim();
        if (!line || line.length < 2) continue;
        try {
          const obj = JSON.parse(line);
          if (!obj || typeof obj !== 'object') continue;
          if (typeof obj.step_index === 'number') {
            if (obj.step_index + 1 > maxStepCount) maxStepCount = obj.step_index + 1;
            const prev = stepsByIdx.get(obj.step_index);
            if (prev) {
              stepsByIdx.set(obj.step_index, {
                ...prev,
                ...obj,
                content: (typeof obj.content === 'string' && obj.content.length > 0) ? obj.content : (prev.content || ''),
                tool_calls: (Array.isArray(obj.tool_calls) && obj.tool_calls.length > 0) ? obj.tool_calls : (prev.tool_calls || []),
                input_tokens: (typeof obj.input_tokens === 'number' && obj.input_tokens > 0) ? obj.input_tokens : (prev.input_tokens || 0),
                cache_read_tokens: (typeof obj.cache_read_tokens === 'number' && obj.cache_read_tokens > 0) ? obj.cache_read_tokens : (prev.cache_read_tokens || 0),
                output_tokens: (typeof obj.output_tokens === 'number' && obj.output_tokens > 0) ? obj.output_tokens : (prev.output_tokens || 0)
              });
            } else {
              stepsByIdx.set(obj.step_index, obj);
            }
          } else {
            unindexedSteps.push(obj);
          }
        } catch {}
      }
    } catch {}
  }

  const steps = [
    ...[...stepsByIdx.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]),
    ...unindexedSteps
  ];

  let lastCheckpointIdx = -1;
  let totalCheckpoints = 0;
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    if (st.type === 'CHECKPOINT') {
      lastCheckpointIdx = i;
      totalCheckpoints += 1;
    } else if (st.type === 'USER_INPUT') {
      rounds += 1;
    } else if (st.type === 'PLANNER_RESPONSE') {
      totalInputTokens += Number(st.input_tokens) || 0;
      totalCacheReadTokens += Number(st.cache_read_tokens) || 0;
      totalOutputTokens += Number(st.output_tokens) || 0;
    }
  }

  const activeSkillsMap = new Map();
  const compactedSkillsMap = new Map();
  const activeToolSteps = [];
  const activeFilesMap = new Map();

  let firstPlannerTotal = 0;
  let lastPlannerTotal = 0;
  let activePromptsCount = 0;
  let activeToolCallsCount = 0;

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const type = step.type || '';
    const isActive = i > lastCheckpointIdx;
    const content = typeof step.content === 'string' ? step.content : '';

    if (isActive && type === 'USER_INPUT') {
      if (cleanUserPrompt(content)) activePromptsCount += 1;
      continue;
    }

    if (isActive && type === 'SYSTEM_MESSAGE' && i > 0) {
      const sysBytes = estimateRawUtf8Bytes(content);
      if (sysBytes > 0) {
        const catKey = SENDER_UUID_RE.test(content) ? 'subagents_mcp' : 'terminal_tasks';
        categoriesMap[catKey].count += 1;
        categoriesMap[catKey].bytes += sysBytes;
      }
      continue;
    }

    if (type !== 'PLANNER_RESPONSE') continue;

    if (isActive) {
      const inTok = Number(step.input_tokens) || 0;
      const cacheTok = Number(step.cache_read_tokens) || 0;
      const stepTotal = inTok + cacheTok;
      if (stepTotal > 0) {
        if (firstPlannerTotal === 0) firstPlannerTotal = stepTotal;
        lastPlannerTotal = stepTotal;
      }
    }

    const toolCalls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
    if (toolCalls.length === 0) continue;

    const turnGenerics = [];
    for (let j = i + 1; j < steps.length; j++) {
      const nt = steps[j].type || '';
      if (nt === 'PLANNER_RESPONSE' || nt === 'CHECKPOINT' || nt === 'USER_INPUT') break;
      if (nt === 'GENERIC') turnGenerics.push(steps[j]);
    }

    for (let k = 0; k < toolCalls.length; k++) {
      const tc = toolCalls[k];
      if (!tc || typeof tc !== 'object') continue;
      const toolName = typeof tc.name === 'string' && tc.name.trim() ? tc.name.trim() : 'unknown';
      const args = tc.args && typeof tc.args === 'object' ? tc.args : {};
      const matchedGeneric = k < turnGenerics.length ? turnGenerics[k] : null;
      const totalBytes = estimateToolArgsBytes(args) + (matchedGeneric ? estimateRawUtf8Bytes(matchedGeneric.content || '') : 0);
      const normPath = extractToolFilePath(args);
      const skillInfo = (toolName === 'read_file' || toolName === 'view_file') ? extractSkillFromPath(normPath) : null;

      if (skillInfo) {
        const targetMap = isActive ? activeSkillsMap : compactedSkillsMap;
        const prev = targetMap.get(skillInfo.skillName);
        if (prev) {
          prev.count += 1;
          prev.bytes += totalBytes;
          if (!prev.files.includes(skillInfo.relFile)) prev.files.push(skillInfo.relFile);
        } else {
          targetMap.set(skillInfo.skillName, {
            name: skillInfo.skillName,
            files: [skillInfo.relFile],
            count: 1,
            bytes: totalBytes,
            estTokens: 0
          });
        }
      }

      if (!isActive) continue;
      activeToolCallsCount += 1;
      if (!skillInfo) {
        const catId = classifyToolCategory(toolName);
        categoriesMap[catId].count += 1;
        categoriesMap[catId].bytes += totalBytes;
      }

      activeToolSteps.push({
        stepIndex: typeof step.step_index === 'number' ? step.step_index : i,
        tool: toolName,
        target: formatToolStepTarget(toolName, args),
        bytes: totalBytes,
        estTokens: Math.round(totalBytes / 4)
      });

      const isReadTool = toolName === 'read_file' || toolName === 'view_file';
      const isEditTool =
        toolName === 'edit_file' ||
        toolName === 'write_file' ||
        toolName === 'replace_file_content' ||
        toolName === 'multi_replace_file_content';

      if (!skillInfo && normPath && (isReadTool || isEditTool)) {
        const fileKey = process.platform === 'win32' ? normPath.toLowerCase() : normPath;
        const parts = normPath.split('/').filter(Boolean);
        const label = parts.length >= 2
          ? `${parts[parts.length - 2]}/${parts[parts.length - 1]}`
          : (parts[parts.length - 1] || normPath);
        const prevFile = activeFilesMap.get(fileKey);
        if (prevFile) {
          if (isReadTool) prevFile.readCount += 1;
          if (isEditTool) prevFile.editCount += 1;
          prevFile.totalCount += 1;
          prevFile.bytes += totalBytes;
        } else {
          activeFilesMap.set(fileKey, {
            path: normPath,
            label,
            readCount: isReadTool ? 1 : 0,
            editCount: isEditTool ? 1 : 0,
            totalCount: 1,
            bytes: totalBytes,
            estTokens: 0
          });
        }
      }
    }
  }

  const currentTokens = Math.max(
    lastPlannerTotal,
    (summaryEntry && summaryEntry.contextTokens) || 0
  );
  const effCeiling = Math.max(
    observedCeiling || 0,
    (summaryEntry && summaryEntry.contextMaxTokens) || 0
  );
  const effInput = Math.max(totalInputTokens, (summaryEntry && summaryEntry.inputTokens) || 0);
  const effCache = Math.max(totalCacheReadTokens, (summaryEntry && summaryEntry.cacheReadTokens) || 0);
  const effOutput = Math.max(totalOutputTokens, (summaryEntry && summaryEntry.outputTokens) || 0);
  const effTotal = effInput + effCache + effOutput;

  return {
    id: convId,
    title: (summaryEntry && summaryEntry.title) || `对话 ${convId.slice(0, 8)}`,
    projectName: (summaryEntry && summaryEntry.projectName) || '',
    modelLabel: (summaryEntry && summaryEntry.modelLabel) || '',
    phase: (summaryEntry && summaryEntry.phase) || 'idle',
    rounds: Math.max(rounds, (summaryEntry && summaryEntry.rounds) || 0, maxStepCount > 0 ? 1 : 0),
    steps: Math.max(maxStepCount, (summaryEntry && summaryEntry.steps) || 0),
    compactCount: Math.max(totalCheckpoints, (summaryEntry && summaryEntry.compactions) || 0),
    currentTokens,
    observedCeiling: effCeiling,
    contextPct: effCeiling > 0 ? Math.min(100, Math.round((currentTokens / effCeiling) * 1000) / 10) : null,
    contextSource: effCeiling > 0 ? 'server' : 'observed',
    tokPerSec: (summaryEntry && summaryEntry.tokPerSec) || 0,
    ttftMs: (summaryEntry && summaryEntry.ttftMs) || 0,
    totalInputTokens: effInput,
    totalCacheReadTokens: effCache,
    totalOutputTokens: effOutput,
    totalTokens: effTotal,
    cacheHitPct: calcExactCacheHitPct(effInput, effCache),
    activePromptsCount,
    activeToolCallsCount,
    serverTokenBreakdown: (summaryEntry && summaryEntry.tokenBreakdown) || null,
    activeSkills: [...activeSkillsMap.values()]
      .map((s) => ({ ...s, estTokens: Math.round(s.bytes / 4) }))
      .sort((a, b) => b.bytes - a.bytes),
    compactedSkills: [...compactedSkillsMap.values()]
      .map((s) => ({ ...s, estTokens: Math.round(s.bytes / 4) }))
      .sort((a, b) => b.bytes - a.bytes),
    categories: Object.values(categoriesMap).map((c) => ({ ...c, estTokens: Math.round(c.bytes / 4) })),
    heaviestSteps: activeToolSteps.sort((a, b) => b.bytes - a.bytes).slice(0, 5),
    topFiles: [...activeFilesMap.values()]
      .map((f) => ({ ...f, estTokens: Math.round(f.bytes / 4) }))
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, 5)
  };
}

module.exports = {
  cleanUserPrompt,
  calcExactCacheHitPct,
  buildContextBreakdownForTranscript
};
