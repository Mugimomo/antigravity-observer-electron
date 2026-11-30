#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { spawnSync, spawn } = require('node:child_process');
const { ensureIcon } = require('./gen-icon');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(PROJECT_ROOT, 'dist');

function parseArgs(argv) {
  let target = 'portable';
  let hasExplicitTarget = false;
  let interactive = false;
  let skipTest = false;
  let openDist = false;
  let noEditExe = false;
  let publish = 'never';
  for (const arg of argv) {
    if (arg.startsWith('--target=')) {
      target = arg.slice('--target='.length).trim().toLowerCase();
      hasExplicitTarget = true;
    } else if (arg.startsWith('--publish=')) {
      publish = arg.slice('--publish='.length);
    } else if (arg === '--interactive' || arg === '-i') {
      interactive = true;
    } else if (arg === '--skip-test') {
      skipTest = true;
    } else if (arg === '--open') {
      openDist = true;
    } else if (arg === '--no-edit-exe') {
      noEditExe = true;
    }
  }
  if (!['portable', 'nsis', 'dir', 'all'].includes(target)) {
    throw new Error(`不支持的打包目标: ${target}（可选 portable / nsis / dir / all）`);
  }
  if (!['always', 'never'].includes(publish)) {
    throw new Error(`不支持的发布模式: ${publish}（可选 always / never）`);
  }
  return { target, hasExplicitTarget, interactive, skipTest, openDist, noEditExe, publish };
}

function promptInteractiveTarget() {
  return new Promise((resolve) => {
    console.log('==================================================');
    console.log('     Antigravity 猫娘桌面挂件 · 快捷打包工具');
    console.log('==================================================');
    console.log('');
    console.log('  [1] Windows 安装包 (.exe) - 支持应用内一键检查更新与静默升级（推荐，默认）');
    console.log('  [2] 绿色单文件版 (.exe)   - 免安装双击即用（发给朋友方便）');
    console.log('  [3] 极速免安装文件夹      - 本地修改后快速出包测试');
    console.log('  [4] 全部打包              - 同时生成安装包 + 绿色单文件版');
    console.log('  [0] 取消退出');
    console.log('');

    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      try { rl.close(); } catch {}
      const c = String(val || '').trim().toLowerCase();
      if (c === '0' || c === 'q' || c === 'quit' || c === 'exit') {
        resolve(null);
        return;
      }
      if (c === '2' || c === 'portable') {
        resolve('portable');
        return;
      }
      if (c === '3' || c === 'dir') {
        resolve('dir');
        return;
      }
      if (c === '4' || c === 'all') {
        resolve('all');
        return;
      }
      resolve('nsis');
    };
    rl.on('close', () => finish('1'));
    rl.question('请选择打包模式 [1-4，直接回车默认选 1]: ', (answer) => {
      console.log('');
      finish(answer);
    });
  });
}

function findPackageDir(pkgName) {
  try {
    return path.dirname(require.resolve(`${pkgName}/package.json`));
  } catch {}
  const candidates = [
    path.join(PROJECT_ROOT, 'node_modules', pkgName),
    path.join(os.homedir(), 'node_modules', pkgName)
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
  }
  return '';
}

function runChecked(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: PROJECT_ROOT,
    stdio: 'inherit',
    ...opts
  });
  if (res.status !== 0) {
    throw new Error(`命令执行失败 (exit ${res.status}): ${cmd} ${args.join(' ')}`);
  }
}

function formatSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  let { target } = parsed;
  const { hasExplicitTarget, interactive, skipTest, openDist, noEditExe, publish } = parsed;

  if (interactive && !hasExplicitTarget) {
    const picked = await promptInteractiveTarget();
    if (!picked) {
      console.log('已取消打包。');
      return;
    }
    target = picked;
  }
  const startedAt = Date.now();

  console.log('==============================================');
  console.log(`  Antigravity Neko 快捷打包工具 [目标: ${target}]`);
  console.log('==============================================\n');

  if (!skipTest) {
    console.log('[1/4] 正在执行语法检查与单元测试...');
    runChecked(process.execPath, [path.join(PROJECT_ROOT, 'scripts', 'syntax-check.js')]);
    runChecked(process.execPath, [
      '--test',
      path.join(PROJECT_ROOT, 'test', 'session-state-machine.test.js'),
      path.join(PROJECT_ROOT, 'test', 'telemetry-offline.test.js'),
      path.join(PROJECT_ROOT, 'test', 'updater.test.js')
    ]);
    console.log('');
  } else {
    console.log('[1/4] 已跳过测试 (--skip-test)\n');
  }

  console.log('[2/4] 正在生成 Windows 应用图标 (build/icon.ico)...');
  ensureIcon();
  console.log('  OK -> build/icon.ico\n');

  console.log('[3/4] 正在定位本机 Electron 与 electron-builder...');
  const electronDir = findPackageDir('electron');
  const builderDir = findPackageDir('electron-builder');
  if (!electronDir) {
    throw new Error('未找到 electron，请先执行: npm install electron --save-dev');
  }
  if (!builderDir) {
    throw new Error('未找到 electron-builder，请先执行: npm install electron-builder --save-dev');
  }

  const electronPkg = JSON.parse(fs.readFileSync(path.join(electronDir, 'package.json'), 'utf8'));
  const electronVersion = electronPkg.version;
  // Ensure Electron binary exists (triggers lazy download once if missing)
  const electronBin = require(electronDir);
  const electronDist = path.dirname(electronBin);
  const builderCli = path.join(builderDir, 'cli.js');

  console.log(`  Electron: v${electronVersion} (${electronDist})`);
  console.log(`  Builder : ${builderDir}\n`);

  const builderArgs = [builderCli, '--win'];
  if (target === 'portable') {
    builderArgs.push('portable');
  } else if (target === 'nsis') {
    builderArgs.push('nsis');
  } else if (target === 'all') {
    builderArgs.push('portable', 'nsis');
  }

  builderArgs.push('--x64', '--publish', publish);
  if (target === 'dir') {
    builderArgs.push('--dir');
  }

  builderArgs.push(
    `--config.electronVersion=${electronVersion}`,
    `--config.electronDist=${electronDist}`
  );

  if (noEditExe) {
    builderArgs.push('--config.win.signAndEditExecutable=false');
  }

  const env = {
    ...process.env,
    ELECTRON_MIRROR: process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/',
    ELECTRON_BUILDER_BINARIES_MIRROR:
      process.env.ELECTRON_BUILDER_BINARIES_MIRROR || 'https://npmmirror.com/mirrors/electron-builder-binaries/'
  };

  console.log('[4/4] 正在调用 electron-builder 打包（首次可能下载 NSIS 组件，请稍候）...\n');
  const buildRes = spawnSync(process.execPath, builderArgs, {
    cwd: PROJECT_ROOT,
    env,
    stdio: 'inherit'
  });

  if (buildRes.status !== 0) {
    // Fallback tip if Windows symlink privilege blocked winCodeSign extraction
    console.error('\n[打包失败] 常见原因排查：');
    console.error('  1. 若提示 dist 内文件被占用，请先关闭已运行的打包版 Antigravity Neko；');
    console.error('  2. 若提示 Cannot create symbolic link（Windows 未开开发者模式导致 winCodeSign 解压失败），');
    console.error('     可加参数 --no-edit-exe 跳过 exe 图标注入，或在 Windows 设置开启「开发者模式」后重试。');
    process.exit(buildRes.status || 1);
  }

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(`\n✅ 打包完成！耗时 ${elapsedSec}s`);
  console.log(`📂 输出目录: ${DIST_DIR}`);

  if (fs.existsSync(DIST_DIR)) {
    const entries = fs.readdirSync(DIST_DIR)
      .filter((name) => /\.(exe|blockmap)$/.test(name) || name === 'latest.yml' || name === 'win-unpacked')
      .map((name) => {
        const full = path.join(DIST_DIR, name);
        const st = fs.statSync(full);
        return st.isDirectory()
          ? `  - [文件夹] ${name}\\`
          : `  - [${name.endsWith('.exe') ? '可执行' : '文件'}] ${name} (${formatSize(st.size)})`;
      });
    if (entries.length > 0) {
      console.log('\n产出文件：');
      console.log(entries.join('\n'));
    }
  }

  if (openDist && process.platform === 'win32' && fs.existsSync(DIST_DIR)) {
    try {
      const child = spawn('explorer.exe', [DIST_DIR], { detached: true, stdio: 'ignore' });
      child.unref();
    } catch {}
  }
}

main().catch((err) => {
  console.error('\n❌ 打包中断:', err && err.message ? err.message : err);
  process.exit(1);
});
