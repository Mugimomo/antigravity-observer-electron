(function () {
  const AUDIO_IDLE_MS = 60000;
  const RELEASE_LEAD_MS = 28;

  class NekoAudioEngine {
    constructor() {
      this.audioCtx = null;
      this.suspendTimer = null;
      this.decoded = Object.create(null);
      this.decoding = Object.create(null);
      this.soundsB64 = {};
      this.customAudio = null;
      this.prefs = { soundEnabled: true, soundSet: 'boing', volume: 0.78 };
      this.lastPress = { startedAt: 0, duration: 0, key: '' };
    }

    updateConfig({ prefs, soundsB64, customAudio }) {
      if (prefs) this.prefs = { ...this.prefs, ...prefs };
      if (soundsB64) this.soundsB64 = soundsB64;
      if (customAudio !== undefined) {
        if (!this.customAudio || !customAudio || this.customAudio.path !== customAudio.path) {
          delete this.decoded.custom;
          delete this.decoding.custom;
        }
        this.customAudio = customAudio;
      }
      if (!this.prefs.soundEnabled) this.suspendNow();
      else this.warmActive();
    }

    suspendNow() {
      if (this.suspendTimer) {
        clearTimeout(this.suspendTimer);
        this.suspendTimer = null;
      }
      if (this.audioCtx && this.audioCtx.state === 'running') {
        try { this.audioCtx.suspend(); } catch {}
      }
    }

    armIdle() {
      if (this.suspendTimer) clearTimeout(this.suspendTimer);
      this.suspendTimer = setTimeout(() => {
        this.suspendTimer = null;
        this.suspendNow();
      }, AUDIO_IDLE_MS);
    }

    getCtx(createIfNeeded = true) {
      if (!this.prefs.soundEnabled) return null;
      if (!this.audioCtx && createIfNeeded) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        try {
          this.audioCtx = new AC({ latencyHint: 'interactive' });
        } catch {
          return null;
        }
      }
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        try { this.audioCtx.resume(); } catch {}
      }
      if (this.audioCtx) this.armIdle();
      return this.audioCtx;
    }

    base64ToArrayBuffer(b64) {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes.buffer;
    }

    decodeKey(key, b64) {
      if (!key || !b64) return Promise.resolve(null);
      if (this.decoded[key]) return Promise.resolve(this.decoded[key]);
      if (this.decoding[key]) return this.decoding[key];
      const ctx = this.getCtx(true);
      if (!ctx) return Promise.resolve(null);
      try {
        const rawBuf = this.base64ToArrayBuffer(b64);
        this.decoding[key] = new Promise((resolve) => {
          try {
            ctx.decodeAudioData(
              rawBuf,
              (buf) => {
                this.decoded[key] = buf;
                delete this.decoding[key];
                resolve(buf);
              },
              () => {
                delete this.decoding[key];
                resolve(null);
              }
            );
          } catch {
            delete this.decoding[key];
            resolve(null);
          }
        });
        return this.decoding[key];
      } catch {
        return Promise.resolve(null);
      }
    }

    warmActive() {
      if (!this.prefs.soundEnabled) return;
      const set = this.prefs.soundSet || 'boing';
      if (set === 'custom' && this.customAudio && this.customAudio.b64) {
        void this.decodeKey('custom', this.customAudio.b64);
      } else {
        const active = ['boing', 'nya', 'duck'].includes(set) ? set : 'boing';
        if (this.soundsB64[`${active}_press`]) void this.decodeKey(`${active}_press`, this.soundsB64[`${active}_press`]);
        if (this.soundsB64[`${active}_release`]) void this.decodeKey(`${active}_release`, this.soundsB64[`${active}_release`]);
      }
      if (this.soundsB64.combo_chime) void this.decodeKey('combo_chime', this.soundsB64.combo_chime);
      if (this.soundsB64.review_alert) void this.decodeKey('review_alert', this.soundsB64.review_alert);
    }

    playOscFallback(kind) {
      const ctx = this.getCtx(true);
      if (!ctx) return;
      const vol = Math.max(0, Math.min(1, Number(this.prefs.volume) ?? 0.78)) * 0.22;
      if (vol <= 0.001) return;
      const now = ctx.currentTime;
      try {
        if (kind === 'alert') {
          [880, 1108.73, 1318.51].forEach((freq, idx) => {
            const t0 = now + idx * 0.095;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(freq, t0);
            gain.gain.setValueAtTime(0.001, t0);
            gain.gain.linearRampToValueAtTime(vol, t0 + 0.012);
            gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.14);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(t0);
            osc.stop(t0 + 0.15);
          });
          return;
        }
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        if (kind === 'press') {
          osc.frequency.setValueAtTime(340, now);
          osc.frequency.exponentialRampToValueAtTime(240, now + 0.055);
          gain.gain.setValueAtTime(0.001, now);
          gain.gain.linearRampToValueAtTime(vol, now + 0.008);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now);
          osc.stop(now + 0.065);
        } else {
          osc.frequency.setValueAtTime(520, now);
          osc.frequency.exponentialRampToValueAtTime(860, now + 0.09);
          gain.gain.setValueAtTime(0.001, now);
          gain.gain.linearRampToValueAtTime(vol, now + 0.01);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now);
          osc.stop(now + 0.15);
        }
      } catch {}
    }

    playDecoded(buf, delaySec = 0) {
      const ctx = this.getCtx(true);
      if (!ctx || !buf) return false;
      const vol = Math.max(0, Math.min(1, Number(this.prefs.volume) ?? 0.78));
      if (vol <= 0.001) return true;
      try {
        const gain = ctx.createGain();
        gain.gain.value = vol;
        gain.connect(ctx.destination);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(gain);
        src.start(delaySec > 0 ? ctx.currentTime + delaySec : 0);
        return true;
      } catch {
        return false;
      }
    }

    playKeyed(key, b64, delaySec = 0, fallbackKind = 'release') {
      if (!this.prefs.soundEnabled) return;
      const vol = Math.max(0, Math.min(1, Number(this.prefs.volume) ?? 0.78));
      if (vol <= 0.001) return;
      if (this.decoded[key]) {
        this.playDecoded(this.decoded[key], delaySec);
        return;
      }
      if (b64) {
        this.decodeKey(key, b64).then((buf) => {
          if (buf) this.playDecoded(buf, 0);
          else this.playOscFallback(fallbackKind);
        });
        return;
      }
      this.playOscFallback(fallbackKind);
    }

    playPress() {
      if (!this.prefs.soundEnabled) return;
      const set = this.prefs.soundSet || 'boing';
      if (set === 'custom') return;
      const key = `${set}_press`;
      const b64 = this.soundsB64[key];
      const buf = this.decoded[key];
      if (buf) {
        this.lastPress = { startedAt: performance.now(), duration: buf.duration, key };
        this.playDecoded(buf, 0);
      } else {
        this.lastPress = { startedAt: performance.now(), duration: 0.06, key };
        this.playKeyed(key, b64, 0, 'press');
      }
    }

    playRelease(isCombo = false) {
      if (!this.prefs.soundEnabled) return;
      if (isCombo && this.soundsB64.combo_chime) {
        this.playKeyed('combo_chime', this.soundsB64.combo_chime, 0.02, 'release');
        return;
      }
      const set = this.prefs.soundSet || 'boing';
      if (set === 'custom' && this.customAudio && this.customAudio.b64) {
        this.playKeyed('custom', this.customAudio.b64, 0, 'release');
        return;
      }
      const active = ['boing', 'nya', 'duck'].includes(set) ? set : 'boing';
      const key = `${active}_release`;
      const b64 = this.soundsB64[key];
      let delaySec = 0;
      if (this.lastPress.startedAt > 0 && this.lastPress.duration > 0) {
        const elapsed = (performance.now() - this.lastPress.startedAt) / 1000;
        const remain = this.lastPress.duration - elapsed;
        if (remain > 0.005) delaySec = Math.max(0, remain - RELEASE_LEAD_MS / 1000);
      }
      this.playKeyed(key, b64, delaySec, 'release');
    }

    playCompletion() {
      if (!this.prefs.soundEnabled) return;
      if (this.soundsB64.combo_chime) {
        this.playKeyed('combo_chime', this.soundsB64.combo_chime, 0, 'release');
      }
    }

    playUpdateAlert() {
      if (!this.prefs.soundEnabled) return;
      this.playKeyed('combo_chime', this.soundsB64.combo_chime, 0, 'release');
    }

    playReviewAlert() {
      if (!this.prefs.soundEnabled) return;
      this.playKeyed('review_alert', this.soundsB64.review_alert, 0, 'alert');
    }
  }

  window.NekoAudioEngine = NekoAudioEngine;
})();
