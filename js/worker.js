/* Heightmap Converter · Web Worker embebido (compatible con file://)
   El código del worker se genera a partir de las funciones de codecs.js. */
/* ---------- (d) WEB WORKER · fuente embebida, compatible file:// ---------- */
const HM_CODEC_FNS = [
  hmClamp01, hmCrc32, hmAdler32, hmZlibStored, hmZlibCompress, hmZlibInflate,
  hmDecodeRaw, hmDecodePfm, hmDecodePng, hmDecodeHdr,
  hmEncodeR32, hmEncodeR16, hmEncodePfm, hmEncodePng,
  hmApplyRange, hmAnalyze, hmHash2, hmValueNoise, hmFbm, hmGenerateDemo, hmHandleJob
];
const hmWorkerSource = '"use strict";\n' + HM_CODEC_FNS.map((f) => f.toString()).join('\n\n') +
  '\nself.onmessage = async function (e) {\n  const m = e.data;\n  try {\n    const out = await hmHandleJob(m.cmd, m.payload);\n    const tr = out._transfer || []; delete out._transfer;\n    self.postMessage({ id: m.id, ok: true, result: out }, tr);\n  } catch (err) {\n    self.postMessage({ id: m.id, ok: false, error: { message: String(err && err.message ? err.message : err), code: (err && err.code) || null } });\n  }\n};\n';
let hmWorker = null; let hmWorkerMode = 'init'; let hmJobSeq = 0;
const hmPending = new Map();
function setWorkerBadge(mode) {
  const b = $('badgeWorker');
  const dot = b.querySelector('.dot'); const txt = b.querySelector('.btxt');
  dot.className = 'dot ' + (mode === 'main' ? 'dot-warn' : 'dot-ok');
  txt.textContent = mode === 'data-url' ? 'Worker · data URL' : mode === 'blob' ? 'Worker · blob' : 'Worker · hilo principal';
  b.title = mode === 'main' ? 'Worker no disponible: procesamiento en el hilo principal (fallback).' : 'Procesamiento pesado en un Web Worker (' + mode + ').';
  $('ftWorker').textContent = mode === 'main' ? 'CPU: hilo principal (fallback)' : 'CPU: Web Worker (' + mode + ')';
}
function hmRunJob(cmd, payload, transfer) {
  if (hmWorker) {
    return new Promise((resolve, reject) => {
      const id = ++hmJobSeq;
      hmPending.set(id, { resolve, reject });
      try { hmWorker.postMessage({ id, cmd, payload }, transfer || []); }
      catch (e) { hmPending.delete(id); reject(e); }
    });
  }
  return hmHandleJob(cmd, payload).then((out) => { delete out._transfer; return out; });
}
function hmSetupWorker() {
  return new Promise((done) => {
    const isFile = location.protocol === 'file:';
    let w = null, mode = 'main', blobUrl = null;
    try {
      if (isFile) { w = new Worker('data:text/javascript;charset=utf-8,' + encodeURIComponent(hmWorkerSource)); mode = 'data-url'; }
      else { blobUrl = URL.createObjectURL(new Blob([hmWorkerSource], { type: 'text/javascript' })); w = new Worker(blobUrl); mode = 'blob'; }
    } catch (e) { w = null; }
    if (!w) { hmWorkerMode = 'main'; setWorkerBadge('main'); done(); return; }
    hmWorker = w; hmWorkerMode = mode;
    w.onmessage = (e) => {
      const m = e.data; const p = hmPending.get(m.id);
      if (!p) return;
      hmPending.delete(m.id);
      if (m.ok) p.resolve(m.result);
      else { const err = new Error(m.error.message); err.code = m.error.code; p.reject(err); }
    };
    w.onerror = () => {
      try { w.terminate(); } catch (e) {}
      hmWorker = null; hmWorkerMode = 'main'; setWorkerBadge('main');
      hmPending.forEach((p) => p.reject(new Error('Worker interrumpido; usando hilo principal.')));
      hmPending.clear();
    };
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000));
    Promise.race([hmRunJob('ping', {}), timeout])
      .then(() => { setWorkerBadge(mode); if (blobUrl) URL.revokeObjectURL(blobUrl); done(); })
      .catch(() => {
        try { w.terminate(); } catch (e) {}
        hmWorker = null; hmWorkerMode = 'main'; setWorkerBadge('main');
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        done();
      });
  });
}