// Transcription Whisper dans un fil séparé : l'écran ne se fige pas.
const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';
let transcriber = null;

self.onmessage = async ({ data }) => {
  if (data.type === 'load') {
    try {
      const { pipeline, env } = await import(LIB);
      env.allowLocalModels = false;
      const files = {};
      transcriber = await pipeline('automatic-speech-recognition', data.model, {
        device: 'wasm',
        dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' },
        progress_callback: (p) => {
          if (p.status !== 'progress' || !p.total) return;
          files[p.file] = [p.loaded, p.total];
          let loaded = 0, total = 0;
          for (const [l, t] of Object.values(files)) { loaded += l; total += t; }
          self.postMessage({ type: 'progress', loaded, total });
        },
      });
      self.postMessage({ type: 'ready' });
    } catch (e) {
      self.postMessage({ type: 'loaderror', message: String(e?.message || e) });
    }
    return;
  }

  if (data.type === 'run') {
    try {
      const out = await transcriber(data.audio, {
        language: data.language,
        task: 'transcribe',
        chunk_length_s: 30,
        stride_length_s: 5,
        no_repeat_ngram_size: 6,
      });
      self.postMessage({ type: 'result', id: data.id, text: (out.text || '').trim() });
    } catch (e) {
      self.postMessage({ type: 'runerror', id: data.id, message: String(e?.message || e) });
    }
  }
};
