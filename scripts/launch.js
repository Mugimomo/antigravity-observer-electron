#!/usr/bin/env node
'use strict';

const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { spawn } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const rawArgs = process.argv.slice(2);
const detached = rawArgs.includes('--detached');
const passArgs = rawArgs.filter((a) => a !== '--detached');

function findElectronPackageDir() {
  try {
    return path.dirname(require.resolve('electron/package.json'));
  } catch {}
  const candidates = [
    path.join(PROJECT_ROOT, 'node_modules', 'electron'),
    path.join(os.homedir(), 'node_modules', 'electron')
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.js'))) return dir;
  }
  return '';
}

function resolveElectronBinary() {
  const pkgDir = findElectronPackageDir();
  if (!pkgDir) {
    throw new Error('未找到已安装的 electron 包。请先执行: npm install electron --save-dev');
  }
  const pathTxt = path.join(pkgDir, 'path.txt');
  if (!fs.existsSync(pathTxt)) {
    console.log('[Antigravity Neko Desktop] 首次启动检测到 Electron 二进制尚未下载，正在自动拉取（仅首次需要）...');
  }
  return require(pkgDir);
}

try {
  const electronBin = resolveElectronBinary();
  if (typeof electronBin !== 'string' || !fs.existsSync(electronBin)) {
    throw new Error(`Electron 可执行文件不可用: ${String(electronBin)}`);
  }

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  const child = spawn(electronBin, [PROJECT_ROOT, ...passArgs], {
    cwd: PROJECT_ROOT,
    env,
    detached,
    stdio: detached ? 'ignore' : 'inherit',
    windowsHide: false
  });

  if (detached) {
    child.unref();
    process.exit(0);
  } else {
    child.on('exit', (code) => process.exit(code ?? 0));
  }
} catch (err) {
  console.error('[Antigravity Neko Desktop] 启动失败:', err.message);
  process.exit(1);
}
