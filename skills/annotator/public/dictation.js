// Speech to text with the browser's own recogniser.
// Uses recognition on this computer when the browser offers it; otherwise the browser's online service.
export function createDictation({ onText, onState, onError }) {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null, target = null, fixed = '', ended = null;

  const join = (a, b) => (a && b && !/\s$/.test(a) && !/^[\s.,!?;:]/.test(b) ? `${a} ${b}` : a + b);

  async function start(to, existing) {
    if (!Recognition) return onError('This browser has no dictation. Use Chrome, Edge or Safari, or your computer’s own dictation key.');
    await stop();
    const r = (rec = new Recognition());
    target = to;
    fixed = existing.trim();
    r.lang = navigator.language || 'en-US';
    r.continuous = true;
    r.interimResults = true;
    try {
      if (Recognition.available && await Recognition.available({ langs: [r.lang], processLocally: true }) === 'available') r.processLocally = true;
    } catch { /* older browsers only have the online service */ }
    if (rec !== r) return;
    r.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const said = e.results[i][0].transcript.trim();
        if (e.results[i].isFinal) fixed = join(fixed, said);
        else interim = join(interim, said);
      }
      onText(to, join(fixed, interim));
    };
    r.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      onError({
        'not-allowed': 'The microphone is blocked. Allow it for this page in the browser’s address bar.',
        'service-not-allowed': 'Dictation is turned off in this browser.',
        'audio-capture': 'No microphone was found.',
        network: 'Dictation could not reach the browser’s speech service.',
      }[e.error] || `Dictation stopped: ${e.error}.`);
    };
    r.onend = () => {
      if (rec === r) { rec = null; target = null; }
      onState(to, false);
      ended?.();
    };
    try { r.start(); onState(to, true); } catch (e) { rec = target = null; onError(e.message); }
  }

  /** Resolves once the last words are in. */
  function stop() {
    if (!rec) return Promise.resolve();
    const r = rec;
    return new Promise((ok) => {
      const t = setTimeout(() => { r.abort(); ok(); }, 1500);
      ended = () => { clearTimeout(t); ended = null; ok(); };
      r.stop();
    });
  }

  return { start, stop, get target() { return target; } };
}
