'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const TARGETS = ['src', 'scripts', 'test'];

function collectJsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectJsFiles(full, out);
    else if (entry.isFile() && /\.(js|cjs|mjs)$/i.test(entry.name)) out.push(full);
  }
  return out;
}

const files = TARGETS.flatMap((t) => collectJsFiles(path.join(ROOT, t)));
let failed = 0;
for (const fp of files) {
  try {
    execFileSync(process.execPath, ['--check', fp], { stdio: 'pipe' });
  } catch (err) {
    failed += 1;
    console.error(`SYNTAX ERROR in ${path.relative(ROOT, fp)}:\n${err.stderr ? err.stderr.toString() : err.message}`);
  }
}

if (failed > 0) {
  console.error(`\nFailed: ${failed}/${files.length} files had syntax errors.`);
  process.exit(1);
}
console.log(`OK: ${files.length} JS files passed syntax check.`);
