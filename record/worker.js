// Transcription dans un fil séparé : l'écran ne se fige pas.
const TRANSFORMERS = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';

let engine = null;   // (audio, langue) => texte
let vad = null;      // détecteur de voix Silero

// Ne garde que la parole (avec ≈ 0,3 s de marge) : moins de phrases inventées
async function speechOnly(audio, detector) {
  const { Tensor, run, rate } = detector;
  let state = new Tensor('float32', new Float32Array(256), [2, 1, 128]);
  const input = new Float32Array(576);          // 64 échantillons précédents + 512
  const speech = [];
  for (let i = 0; i + 512 <= audio.length; i += 512) {
    input.copyWithin(0, 512);
    input.set(audio.subarray(i, i + 512), 64);
    const out = await run({ input: new Tensor('float32', input.slice(), [1, 576]), sr: rate, state });
    state = out.stateN;
    speech.push(out.output.data[0] > 0.3);      // seuil bas : voix lointaines
  }
  if (speech.filter(Boolean).length < 8) return new Float32Array(0);
  const keep = new Array(speech.length).fill(false);
  speech.forEach((s, i) => { if (s) keep.fill(true, Math.max(0, i - 10), i + 11); });
  keep.length = speech.length;
  const out = new Float32Array(keep.filter(Boolean).length * 512);
  let offset = 0;
  keep.forEach((k, i) => {
    if (k) { out.set(audio.subarray(i * 512, (i + 1) * 512), offset); offset += 512; }
  });
  return out;
}

// data = { model: dépôt Hugging Face, device: 'wasm' | 'webgpu', dtype: { encoder_model, decoder_model_merged }, threads }
async function loadWhisper(data) {
  const { pipeline, AutoModel, Tensor, env } = await import(TRANSFORMERS);
  env.allowLocalModels = false;
  // Plusieurs cœurs : possible seulement si la page est « isolée » (voir sw.js) ; sinon un seul
  let threads = 1;
  const wasmEnv = env.backends && env.backends.onnx && env.backends.onnx.wasm;
  if (data.device === 'wasm' && wasmEnv && self.crossOriginIsolated && data.threads > 1) {
    threads = data.threads;
    wasmEnv.numThreads = threads;
  }
  const files = {};
  const whisper = await pipeline('automatic-speech-recognition', data.model, {
    device: data.device,
    dtype: data.dtype,
    progress_callback: (p) => {
      if (p.status !== 'progress' || !p.total) return;
      files[p.file] = [p.loaded, p.total];
      let loaded = 0, total = 0;
      for (const [l, t] of Object.values(files)) { loaded += l; total += t; }
      self.postMessage({ type: 'progress', loaded, total });
    },
  });
  engine = async (audio, language) => (await whisper(audio, {
    language,
    task: 'transcribe',
    do_sample: false,                 // température 0
    chunk_length_s: 30,
    stride_length_s: 5,
    no_repeat_ngram_size: 6,
  })).text || '';
  try {
    const silero = await AutoModel.from_pretrained('onnx-community/silero-vad',
      { config: { model_type: 'custom' }, dtype: 'fp32' });
    vad = { Tensor, run: (feeds) => silero(feeds), rate: new Tensor('int64', [16000], []) };
  } catch (e) { vad = null; }
  return threads;
}

self.onmessage = async ({ data }) => {
  if (data.type === 'load') {
    try {
      const threads = await loadWhisper(data);
      self.postMessage({ type: 'ready', vad: !!vad, threads, isolated: !!self.crossOriginIsolated });
    } catch (e) {
      self.postMessage({ type: 'loaderror', message: String(e?.message || e) });
    }
    return;
  }

  if (data.type === 'run') {
    try {
      let audio = data.audio;
      if (data.vad && vad) {
        // si le détecteur échoue, on transcrit le passage entier plutôt que de le perdre
        try { audio = await speechOnly(audio, vad); } catch (e) { vad = null; }
      }
      const text = audio.length ? await engine(audio, data.language) : '';
      self.postMessage({ type: 'result', id: data.id, text: text.trim() });
    } catch (e) {
      self.postMessage({ type: 'runerror', id: data.id, message: String(e?.message || e) });
    }
  }
};
