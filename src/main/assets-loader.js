'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { FRAME_KEYS, BUILTIN_SKINS } = require('./prefs-store');

const SOUND_FILES = [
  'boing_press',
  'boing_release',
  'nya_press',
  'nya_release',
  'duck_press',
  'duck_release',
  'combo_chime',
  'review_alert'
];

const AUDIO_MIME_MAP = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm'
};

const IMAGE_MIME_MAP = {
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif'
};

function readBase64Asset(absPath, maxBytes = 8 * 1024 * 1024) {
  try {
    if (!absPath || !fs.existsSync(absPath)) return '';
    const st = fs.statSync(absPath);
    if (!st.isFile() || st.size <= 0 || st.size > maxBytes) return '';
    return fs.readFileSync(absPath).toString('base64');
  } catch {
    return '';
  }
}

function readImageDataUrl(absPath, maxBytes = 6 * 1024 * 1024) {
  if (!absPath) return '';
  const ext = path.extname(absPath).toLowerCase();
  const mime = IMAGE_MIME_MAP[ext];
  if (!mime) return '';
  const b64 = readBase64Asset(absPath, maxBytes);
  return b64 ? `data:${mime};base64,${b64}` : '';
}

function firstExistingFile(candidates) {
  for (const p of candidates) {
    try {
      if (p && fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    } catch {}
  }
  return '';
}

function loadBootAssets(prefs, { bundledAssetsDir, pluginAssetsDir }) {
  const roots = [bundledAssetsDir, pluginAssetsDir].filter(Boolean);
  const builtinSkins = Object.fromEntries(BUILTIN_SKINS.map((id) => [id, {}]));

  for (const name of FRAME_KEYS) {
    const purplePath = firstExistingFile(roots.map((r) => path.join(r, 'frames', `${name}.webp`)));
    const purpleUrl = readImageDataUrl(purplePath, 2 * 1024 * 1024);
    if (purpleUrl) builtinSkins.purple[name] = purpleUrl;

    for (const skinId of BUILTIN_SKINS) {
      if (skinId === 'purple') continue;
      const skinPath = firstExistingFile(roots.map((r) => path.join(r, 'skins', skinId, `${name}.webp`)));
      const skinUrl = readImageDataUrl(skinPath, 2 * 1024 * 1024);
      if (skinUrl) builtinSkins[skinId][name] = skinUrl;
      else if (purpleUrl) builtinSkins[skinId][name] = purpleUrl;
    }
  }

  const activeSkin = (prefs && BUILTIN_SKINS.includes(prefs.skin)) ? prefs.skin : 'purple';
  const defaultFrames = {};
  const frames = {};
  const customFrames = (prefs && prefs.customFrames) || {};

  for (const name of FRAME_KEYS) {
    const defUrl = builtinSkins[activeSkin][name] || builtinSkins.purple[name] || '';
    if (defUrl) defaultFrames[name] = defUrl;
    const customUrl = customFrames[name] ? readImageDataUrl(customFrames[name], 6 * 1024 * 1024) : '';
    if (customUrl) frames[name] = customUrl;
    else if (defUrl) frames[name] = defUrl;
  }

  const sounds = {};
  for (const name of SOUND_FILES) {
    const sp = firstExistingFile(roots.map((r) => path.join(r, 'sounds', `${name}.wav`)));
    const b64 = readBase64Asset(sp, 2 * 1024 * 1024);
    if (b64) sounds[name] = b64;
  }

  let customAudio = null;
  if (prefs && prefs.customAudioPath) {
    const ext = path.extname(prefs.customAudioPath).toLowerCase();
    const mime = AUDIO_MIME_MAP[ext] || '';
    const b64 = mime ? readBase64Asset(prefs.customAudioPath, 8 * 1024 * 1024) : '';
    if (b64) {
      customAudio = {
        path: prefs.customAudioPath,
        name: path.basename(prefs.customAudioPath),
        mime,
        b64
      };
    }
  }

  const iconPath = firstExistingFile(roots.map((r) => path.join(r, 'logo.png')));
  return { frames, defaultFrames, builtinSkins, sounds, customAudio, iconPath };
}

module.exports = {
  SOUND_FILES,
  AUDIO_MIME_MAP,
  IMAGE_MIME_MAP,
  readBase64Asset,
  readImageDataUrl,
  loadBootAssets
};
