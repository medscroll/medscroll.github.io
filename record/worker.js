// Transcription dans un fil séparé : l'écran ne se fige pas.
const TRANSFORMERS = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/';
const OMNI = 'https://huggingface.co/OpenVoiceOS/omnilingual-asr-ctc-300m-onnx/resolve/main/';
const VAD = 'https://huggingface.co/onnx-community/silero-vad/resolve/main/onnx/model.onnx';

let engine = null;   // (audio, langue) => texte
let vad = null;      // détecteur de voix Silero

// Téléchargement écrit directement sur le téléphone, avec progression
async function cached(url, size = 0) {
  const store = await caches.open('asr-models');
  let res = await store.match(url);
  if (!res) {
    const net = await fetch(url);
    if (!net.ok) throw new Error(`téléchargement refusé (${net.status})`);
    const total = Number(net.headers.get('content-length')) || size;
    let loaded = 0;
    const counted = net.body.pipeThrough(new TransformStream({
      transform(chunk, out) {
        loaded += chunk.length;
        if (size) self.postMessage({ type: 'progress', loaded, total });
        out.enqueue(chunk);
      },
    }));
    await store.put(url, new Response(counted));
    res = await store.match(url);
  }
  return res;
}

function parseVocab(text) {
  const vocab = [];
  text.split('\n').forEach((line, i) => {
    const clean = line.replace(/\r$/, '');
    const m = clean.match(/^([\s\S]*)[ \t](\d+)$/);   // « symbole numéro » ou un symbole par ligne
    if (m) vocab[Number(m[2])] = m[1]; else vocab[i] = clean;
  });
  return vocab;
}

// Décodage CTC : meilleur symbole par image, sans répétitions ni blancs (indice 0)
function ctcDecode(scores, frames, size, vocab) {
  let text = '', previous = -1;
  for (let f = 0; f < frames; f++) {
    let best = 0, max = -Infinity;
    for (let k = 0; k < size; k++) {
      if (scores[f * size + k] > max) { max = scores[f * size + k]; best = k; }
    }
    if (best !== previous && best !== 0) {
      const token = vocab[best] || '';
      if (!/^<.*>$/.test(token)) text += token;
    }
    previous = best;
  }
  return text.replace(/▁/g, ' ').replace(/\s+/g, ' ').trim();
}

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

async function loadWhisper(model, device) {
  const { pipeline, AutoModel, Tensor, env } = await import(TRANSFORMERS);
  env.allowLocalModels = false;
  const files = {};
  const dtype = device === 'webgpu' ? 'q4' : 'q8';
  const whisper = await pipeline('automatic-speech-recognition', model, {
    device,
    dtype: { encoder_model: dtype, decoder_model_merged: dtype },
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
}

async function loadOmni() {
  const ort = await import(`${ORT}ort.wasm.min.mjs`);
  ort.env.wasm.wasmPaths = ORT;
  ort.env.wasm.numThreads = 1;
  const open = async (res) => ort.InferenceSession.create(new Uint8Array(await res.arrayBuffer()),
    { executionProviders: ['wasm'] });
  const vocab = parseVocab(await (await cached(`${OMNI}tokens.txt`)).text());
  const session = await open(await cached(`${OMNI}model.int8.onnx`, 328e6));
  engine = async (audio) => {
    let mean = 0, variance = 0;
    for (const v of audio) mean += v / audio.length;
    for (const v of audio) variance += ((v - mean) ** 2) / audio.length;
    const x = audio.map((v) => (v - mean) / Math.sqrt(variance + 1e-7));
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', x, [1, x.length]) });
    const logits = out[session.outputNames[0]];
    return ctcDecode(logits.data, logits.dims[1], logits.dims[2], vocab);
  };
  try {
    const silero = await open(await cached(VAD));
    vad = {
      Tensor: ort.Tensor,
      run: (feeds) => silero.run(feeds),
      rate: new ort.Tensor('int64', BigInt64Array.from([16000n]), []),
    };
  } catch (e) { vad = null; }
}

self.onmessage = async ({ data }) => {
  if (data.type === 'load') {
    try {
      if (data.model === 'omni') await loadOmni();
      else await loadWhisper(data.model, data.device);
      self.postMessage({ type: 'ready', vad: !!vad });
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
