// voice.js — speech in, speech out, using only what the browser already has.
//
// Zero API cost and no extra keys. The tradeoffs, honestly:
//  - iOS Safari's SpeechRecognition stops on its own every few seconds, so
//    continuous wake-word listening is a restart loop, not a real always-on
//    service. It works while the app is open and the screen is on. Background
//    wake word needs a native app; that's a platform limit, not a code one.
//  - speechSynthesis needs one real user tap before it will ever speak. We
//    unlock it on the first interaction.
//  - Barge-in is handled here: if you start talking, it stops talking.

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

/** True when running as an installed home-screen app rather than in a tab. */
export const standalone =
  window.matchMedia?.('(display-mode: standalone)')?.matches || navigator.standalone === true;

export const supported = {
  recognition: !!SR,
  synthesis: 'speechSynthesis' in window,
  wakeLock: 'wakeLock' in navigator,
};

// ---------------------------------------------------------------------------
// Screen wake lock
//
// iOS cannot listen in the background at all, so wake-word mode is only alive
// while the app is open and the screen is on. Holding a wake lock stops the
// phone dimming out from under it, which is the difference between the wake
// word being useful and being a toy. Supported on iOS 16.4+, and 18.4+ for
// installed home-screen apps.
// ---------------------------------------------------------------------------

let _lock = null;

export async function keepScreenAwake(on) {
  if (!supported.wakeLock) return false;
  try {
    if (on) {
      if (_lock) return true;
      _lock = await navigator.wakeLock.request('screen');
      _lock.addEventListener('release', () => { _lock = null; });
      return true;
    }
    await _lock?.release();
    _lock = null;
    return false;
  } catch {
    _lock = null;
    return false;
  }
}

// The lock is dropped whenever the app is backgrounded; take it again on return.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && _lock === null && window.__orbitWantsWakeLock) {
    keepScreenAwake(true);
  }
});

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

let unlocked = false;
let voices = [];

export function loadVoices() {
  return new Promise((resolve) => {
    if (!supported.synthesis) return resolve([]);
    const get = () => speechSynthesis.getVoices();
    voices = get();
    if (voices.length) return resolve(voices);
    // Chrome populates asynchronously.
    const onChange = () => {
      voices = get();
      if (voices.length) {
        speechSynthesis.removeEventListener('voiceschanged', onChange);
        resolve(voices);
      }
    };
    speechSynthesis.addEventListener('voiceschanged', onChange);
    setTimeout(() => resolve(voices = get()), 1200);
  });
}

export function getVoices() { return voices; }

/** Must be called from inside a real user gesture, once per page load. */
export function unlock() {
  if (unlocked || !supported.synthesis) return;
  try {
    const u = new SpeechSynthesisUtterance('');
    u.volume = 0;
    speechSynthesis.speak(u);
    unlocked = true;
  } catch { /* ignore */ }
}

export class Speaker {
  constructor() {
    this.queue = [];
    this.speaking = false;
    this.onEnvelope = null;   // (0-1) for the character's aperture
    this.onStart = null;
    this.onEnd = null;
    this.persona = {};
    this._envTimer = null;
  }

  setPersona(p) { this.persona = p || {}; }

  _pickVoice() {
    if (!voices.length) voices = speechSynthesis.getVoices();
    const want = this.persona.voiceURI;
    if (want) {
      const match = voices.find((v) => v.voiceURI === want || v.name === want);
      if (match) return match;
    }
    // Reasonable default: a local English voice, preferring the nicer ones.
    const en = voices.filter((v) => /^en/i.test(v.lang));
    const nice = en.find((v) => /samantha|serena|moira|google uk english female|aria|jenny/i.test(v.name));
    return nice || en.find((v) => v.localService) || en[0] || voices[0] || null;
  }

  /**
   * Speak text. Long replies are split on sentence boundaries so the first
   * words start quickly instead of waiting on the whole utterance.
   */
  speak(text) {
    if (!supported.synthesis || !text?.trim()) return;
    this.cancel();
    const clean = text
      .replace(/\*\*/g, '')
      .replace(/[*_`#]/g, '')
      .replace(/\[(.*?)\]\(.*?\)/g, '$1')
      .trim();
    const chunks = clean.match(/[^.!?…]+[.!?…]+|\S[^.!?…]*$/g) || [clean];

    const voice = this._pickVoice();
    this.speaking = true;
    this.onStart?.();
    this._startEnvelope();

    chunks.forEach((chunk, i) => {
      const u = new SpeechSynthesisUtterance(chunk.trim());
      if (voice) { u.voice = voice; u.lang = voice.lang; }
      u.rate = Number(this.persona.rate ?? 1);
      u.pitch = Number(this.persona.pitch ?? 1);
      // Boundary events give us a real syllable pulse where supported.
      u.onboundary = () => this._pulse();
      if (i === chunks.length - 1) {
        u.onend = () => this._finish();
        u.onerror = () => this._finish();
      }
      speechSynthesis.speak(u);
    });
  }

  _startEnvelope() {
    clearInterval(this._envTimer);
    let v = 0.4;
    this._envTimer = setInterval(() => {
      // Decay between boundary pulses; the character reads this as loudness.
      v = Math.max(0.12, v * 0.82);
      this.onEnvelope?.(v);
      this._env = v;
    }, 60);
    this._pulse = () => { v = 0.95; this.onEnvelope?.(v); };
  }

  _finish() {
    this.speaking = false;
    clearInterval(this._envTimer);
    this.onEnvelope?.(0);
    this.onEnd?.();
  }

  cancel() {
    if (!supported.synthesis) return;
    try { speechSynthesis.cancel(); } catch {}
    if (this.speaking) this._finish();
  }
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

/**
 * Two modes over one recognizer:
 *   'wake'  — always restarting, listening only for the wake phrase
 *   'turn'  — capturing an actual utterance, ends on silence
 */
export class Listener {
  constructor() {
    this.mode = 'off';
    this.rec = null;
    this.wakeWord = 'hey vesper';
    this.onWake = null;
    this.onPartial = null;
    this.onFinal = null;
    this.onStateChange = null;
    this.onSpeechStart = null;     // used for barge-in
    this.onError = null;
    this._restartTimer = null;
    this._stopping = false;
    this._lastFinal = '';
  }

  get available() { return supported.recognition; }

  _make(continuous) {
    const rec = new SR();
    rec.lang = navigator.language || 'en-US';
    rec.continuous = continuous;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    return rec;
  }

  _emit(state) { this.onStateChange?.(state); }

  /** Begin (or resume) wake-word listening. */
  startWake(wakeWord) {
    if (!this.available) return false;
    if (wakeWord) this.wakeWord = wakeWord.toLowerCase().trim();
    this.mode = 'wake';
    this._start();
    return true;
  }

  /** Capture one utterance now (push-to-talk, or after a wake hit). */
  startTurn() {
    if (!this.available) return false;
    this.mode = 'turn';
    this._start();
    return true;
  }

  stop() {
    this.mode = 'off';
    this._stopping = true;
    clearTimeout(this._restartTimer);
    try { this.rec?.stop(); } catch {}
    this._emit('off');
  }

  _start() {
    clearTimeout(this._restartTimer);
    this._stopping = false;
    try { this.rec?.abort(); } catch {}

    const turnMode = this.mode === 'turn';
    const rec = this._make(!turnMode);
    this.rec = rec;
    let finalText = '';
    let sawSpeech = false;

    rec.onstart = () => this._emit(turnMode ? 'listening' : 'waking');

    rec.onaudiostart = () => {};
    rec.onspeechstart = () => {
      sawSpeech = true;
      this.onSpeechStart?.();     // barge-in hook
    };

    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      const heard = (finalText + ' ' + interim).toLowerCase();

      if (this.mode === 'wake') {
        if (this._matchesWake(heard)) {
          // Hand off: stop wake listening and open a real turn.
          const after = this._afterWake(heard);
          try { rec.abort(); } catch {}
          this.onWake?.(after);
          return;
        }
        // Don't let the buffer grow forever while idling.
        if (finalText.length > 240) finalText = '';
        return;
      }

      this.onPartial?.((finalText + interim).trim());
    };

    rec.onerror = (e) => {
      // 'no-speech' and 'aborted' are normal in a restart loop; don't shout.
      if (!['no-speech', 'aborted', 'audio-capture'].includes(e.error)) {
        this.onError?.(e.error);
      }
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        this.mode = 'off';
        this.onError?.('mic-denied');
        this._emit('off');
      }
    };

    rec.onend = () => {
      if (this.mode === 'turn') {
        const text = finalText.trim();
        this.mode = 'off';
        this._emit('off');
        if (text && text !== this._lastFinal) {
          this._lastFinal = text;
          this.onFinal?.(text);
        } else if (!sawSpeech) {
          this.onFinal?.('');
        }
        return;
      }
      if (this.mode === 'wake' && !this._stopping) {
        // iOS and Chrome both end the session on their own schedule.
        // Restarting is the only way to approximate always-on.
        this._restartTimer = setTimeout(() => this._start(), 350);
      }
    };

    try { rec.start(); } catch (e) { this.onError?.(String(e.message || e)); }
  }

  _normalize(s) {
    return s.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
  }

  _matchesWake(heard) {
    const h = this._normalize(heard);
    const w = this._normalize(this.wakeWord);
    if (!w) return false;
    if (h.includes(w)) return true;
    // Recognizers mangle invented names. Accept a close-enough match on the
    // last word, which is usually the companion's name.
    const parts = w.split(' ');
    const name = parts[parts.length - 1];
    if (name.length >= 4) {
      const words = h.split(' ');
      for (const word of words) {
        if (word.length >= 4 && levenshtein(word, name) <= Math.floor(name.length / 3)) {
          // Require the preceding carrier word too, if there is one.
          if (parts.length === 1) return true;
          if (h.includes(parts[0])) return true;
        }
      }
    }
    return false;
  }

  _afterWake(heard) {
    const h = this._normalize(heard);
    const w = this._normalize(this.wakeWord);
    const i = h.indexOf(w);
    if (i >= 0) return h.slice(i + w.length).trim();
    return '';
  }
}

function levenshtein(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    prev = cur;
  }
  return prev[n];
}
