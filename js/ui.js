/* Heightmap Converter · estado, carga de archivos, conversión/descarga y sincronización de la UI */
const $ = (id) => document.getElementById(id);
const fmtBytes = (n) => {
  if (!Number.isFinite(n)) return '—';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(2) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
};
const fmtF = (v, d) => Number.isFinite(v) ? v.toFixed(d) : '—';
const S = {
  phase: 'empty', file: null, data: null, meta: null, stats: null,
  isDemo: false, busyDecode: false, busyEncode: false, paramsDirty: false,
  view2d: 'heat', fit: null, nameDirty: false, history: []
};
const EXT_KIND = {
  r32: 'raw', graw: 'raw', raw: 'raw', r16: 'raw', pfm: 'pfm', png: 'png', hdr: 'hdr',
  jpg: 'image', jpeg: 'image', webp: 'image', bmp: 'image', gif: 'image',
  tif: 'unsupported', tiff: 'unsupported', exr: 'exr'
};
const FORMATS = {
  r32: { ext: 'r32', bpp: 4, label: 'RAW Float32 · .r32' },
  graw: { ext: 'graw', bpp: 4, label: 'Gaea RAW · .graw' },
  r16: { ext: 'r16', bpp: 2, label: 'RAW UInt16 · .r16/.raw' },
  pfm: { ext: 'pfm', bpp: 4, label: 'PFM float · .pfm' },
  png16: { ext: 'png', bpp: 2, label: 'PNG 16-bit gris' },
  png8: { ext: 'png', bpp: 1, label: 'PNG 8-bit gris' },
  exr: { ext: 'exr', bpp: 16, label: 'EXR float32 · .exr' }
};
function toast(type, msg, opts) {
  const box = $('toasts');
  const t = document.createElement('div');
  t.className = 'toast toast-' + type;
  const icons = { success: 'ph-check-circle', error: 'ph-warning-circle', info: 'ph-info', warning: 'ph-warning' };
  const ic = document.createElement('i');
  ic.className = 'ph ' + (icons[type] || 'ph-info');
  const body = document.createElement('div');
  body.className = 'toast-body'; body.textContent = msg;
  t.appendChild(ic); t.appendChild(body);
  let dismissed = false;
  const dismiss = () => { if (dismissed) return; dismissed = true; t.classList.remove('show'); setTimeout(() => t.remove(), 380); };
  if (opts && opts.action) {
    const b = document.createElement('button');
    b.className = 'toast-action'; b.textContent = opts.action.label;
    b.addEventListener('click', () => { opts.action.fn(); dismiss(); });
    t.appendChild(b);
  }
  box.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(dismiss, (opts && opts.sticky) ? 12000 : 5600);
  t.addEventListener('click', (e) => { if (e.target === t || e.target === body) dismiss(); });
}

/* ---------- CARGA + DECODIFICACIÓN ---------- */
function guessResolution(count) {
  const widths = [8192, 4096, 2048, 1024, 512, 256];
  for (let i = 0; i < widths.length; i++) { const w = widths[i]; if (count % w === 0) { const h = count / w; if (h >= 1 && h <= 16384) return [w, h]; } }
  return null;
}
async function loadFile(file) {
  if (!file || S.busyDecode) return;
  if (file.size === 0) { toast('error', 'El archivo está vacío.'); return; }
  if (file.size > 600 * 1024 * 1024) { toast('error', 'Archivo demasiado grande (>600 MB).'); return; }
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const kind = EXT_KIND[ext];
  if (!kind) { toast('error', 'Extensión .' + ext + ' no soportada. Formatos: RAW, R16, R32, GRAW, PFM, PNG, HDR, EXR.'); return; }
  let bytes;
  try { bytes = await file.arrayBuffer(); } catch (e) { toast('error', 'No se pudo leer el archivo.'); return; }
  S.isDemo = false;
  S.file = { name: file.name, size: file.size, ext, kind, bytes };
  if (kind === 'pfm') S.file.pfmChannels = hmPeekPfmChannels(bytes);
  S.data = null; S.stats = null; S.meta = null; S.nameDirty = false;
  clearInputError();
  if (kind === 'unsupported') { S.phase = 'unsupported'; syncUI(); toast('warning', '.' + ext.toUpperCase() + ' requiere conversión previa (ver guía).'); return; }
  S.phase = 'params';
  if (kind === 'raw') {
    const locked32 = (ext === 'r32' || ext === 'graw');
    $('bitDepth').value = locked32 ? '32' : '16';
    $('bitDepth').disabled = locked32;
    $('endian').value = 'le';
    const bpp = locked32 ? 4 : 2;
    const count = Math.floor(file.size / bpp);
    const side = Math.sqrt(count);
    if (file.size % bpp === 0 && Number.isInteger(side)) { $('sqCheck').checked = true; $('inW').value = side; $('inH').value = side; }
    else { $('sqCheck').checked = false; const g = guessResolution(count); if (g) { $('inW').value = g[0]; $('inH').value = g[1]; } }
    $('rangeMode').value = 'raw';
    updateRawControls(); syncUI();
    if (canDecodeRaw()) decodeCurrent();
    else showInputError('RAW sin cabecera: define ancho × alto y profundidad de bits correctas. Los bytes deben cuadrar exactamente.');
  } else {
    $('rangeMode').value = (kind === 'pfm' || kind === 'hdr') ? 'autolevel' : 'raw';
    if (kind === 'exr') {
      try { S.file.exrInfo = hmExrInspect(bytes); fillExrChanSelect(S.file.exrInfo); }
      catch (err) { S.phase = 'params'; showInputError(err.message); toast('error', err.message); syncUI(); return; }
    }
    syncUI(); decodeCurrent();
  }
}
function currentRawDims() {
  const bd = parseInt($('bitDepth').value, 10);
  const bpp = bd / 8;
  const size = S.file ? S.file.size : 0;
  if (size % bpp !== 0) return { ok: false, reason: 'div', bpp, count: size / bpp };
  const count = size / bpp;
  if ($('sqCheck').checked) { const side = Math.sqrt(count); if (!Number.isInteger(side)) return { ok: false, reason: 'square', count, side }; return { ok: true, w: side, h: side, bd, count }; }
  const w = parseInt($('inW').value, 10); const h = parseInt($('inH').value, 10);
  if (!(w > 0 && h > 0)) return { ok: false, reason: 'dims', count };
  if (w * h !== count) return { ok: false, reason: 'mismatch', count, w, h };
  return { ok: true, w, h, bd, count };
}
function canDecodeRaw() {
  if (!S.file || S.file.kind !== 'raw') return false;
  const d = currentRawDims();
  return d.ok && d.w <= 16384 && d.h <= 16384;
}
function updateRawControls() {
  if (!S.file || S.file.kind !== 'raw') return;
  const sq = $('sqCheck').checked;
  $('inW').disabled = sq; $('inH').disabled = sq;
  const bd = parseInt($('bitDepth').value, 10);
  $('endian').disabled = bd === 8;
  const bpp = bd / 8; const size = S.file.size;
  const row = $('suggestRow'); row.innerHTML = '';
  if (size % bpp !== 0) { $('rawHint').textContent = size + ' bytes no es divisible por ' + bpp + ' B/píxel: prueba otra profundidad de bits.'; $('rawHint').classList.add('hint-warn'); return; }
  $('rawHint').classList.remove('hint-warn');
  const count = size / bpp;
  $('rawHint').textContent = count.toLocaleString('es') + ' píxeles a ' + bd + ' bits (' + fmtBytes(size) + ').';
  const side = Math.sqrt(count);
  const opts = [];
  if (Number.isInteger(side)) opts.push([side, side]);
  const widths = [4096, 2048, 1024, 512];
  for (let i = 0; i < widths.length; i++) { const w = widths[i]; if (count % w === 0) { const h = count / w; if (h >= 1 && h <= 16384 && !(w === side && h === side)) opts.push([w, h]); } }
  opts.slice(0, 4).forEach((o) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'chip chip-btn'; b.textContent = o[0] + '×' + o[1];
    b.addEventListener('click', () => { $('sqCheck').checked = o[0] === o[1]; $('inW').value = o[0]; $('inH').value = o[1]; updateRawControls(); decodeCurrent(); });
    row.appendChild(b);
  });
  if (sq && Number.isInteger(side)) { $('inW').value = side; $('inH').value = side; }
}
function showInputError(msg) { const e = $('inputError'); e.textContent = msg; e.classList.remove('hidden'); }
function clearInputError() { $('inputError').classList.add('hidden'); }
async function browserImageFallback() {
  const f = S.file;
  const mimes = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', bmp: 'image/bmp', gif: 'image/gif' };
  const blob = new Blob([f.bytes], { type: mimes[f.ext] || 'image/png' });
  let bmp;
  if (typeof createImageBitmap === 'function') bmp = await createImageBitmap(blob);
  else {
    bmp = await new Promise((res, rej) => {
      const img = new Image(); const u = URL.createObjectURL(blob);
      img.onload = () => { URL.revokeObjectURL(u); res(img); };
      img.onerror = () => { URL.revokeObjectURL(u); rej(new Error('El navegador no pudo decodificar la imagen.')); };
      img.src = u;
    });
  }
  const w = bmp.width, h = bmp.height;
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  cx.drawImage(bmp, 0, 0);
  if (bmp.close) bmp.close();
  const id = cx.getImageData(0, 0, w, h); const px = id.data;
  const data = new Float32Array(w * h);
  const ch = $('channelSel').value;
  for (let i = 0, j = 0; i < data.length; i++, j += 4) {
    const r = px[j] / 255, g = px[j + 1] / 255, b = px[j + 2] / 255;
    data[i] = ch === 'r' ? r : ch === 'g' ? g : ch === 'b' ? b : ch === 'avg' ? (r + g + b) / 3 : (0.2126 * r + 0.7152 * g + 0.0722 * b);
  }
  hmApplyRange(data, $('rangeMode').value, $('invertCheck').checked);
  const warnings = ['Decodificación vía navegador: precisión limitada a 8 bits por canal (sin corrección sRGB aplicada).'];
  if (f.ext === 'png') { const u8 = new Uint8Array(f.bytes); if (u8.length > 24 && u8[24] === 16) warnings.push('El PNG original es de 16 bits y esta ruta de rescate pierde precisión. Usa un navegador con DecompressionStream para 16 bits reales.'); }
  return { data, width: w, height: h, stats: hmAnalyze(data), meta: { sourceBits: 8, browserDecode: true }, warnings };
}
function fillExrChanSelect(info) {
  const sel = $('exrChan');
  sel.innerHTML = '';
  info.channels.forEach((c) => {
    const o = document.createElement('option');
    o.value = c.name;
    o.textContent = c.name + ' · ' + (c.pixelType === 1 ? 'half' : c.pixelType === 2 ? 'float' : 'uint') + ((c.xSampling !== 1 || c.ySampling !== 1) ? ' · sampling ' + c.xSampling + '×' + c.ySampling : '');
    sel.appendChild(o);
  });
  const names = info.channels.map((c) => c.name);
  if (names.indexOf('Y') !== -1) sel.value = 'Y';
  else { const full = info.channels.find((c) => c.xSampling === 1 && c.ySampling === 1); if (full) sel.value = full.name; }
}
async function decodeExrFile() {
  const info = S.file.exrInfo || hmExrInspect(S.file.bytes);
  const adapt = hmExrAdaptForThree(S.file.bytes, $('exrChan').value || null);
  let THREE, EXRLoader;
  try {
    THREE = await import('three');
    ({ EXRLoader } = await import('three/addons/loaders/EXRLoader.js'));
  } catch (err) {
    throw new Error('EXR: no se pudo cargar el decodificador de Three.js desde el CDN (' + err.message + '). Comprueba tu conexión; el resto de formatos sigue funcionando.');
  }
  let tex;
  try {
    const loader = new EXRLoader();
    loader.type = THREE.FloatType;
    tex = loader.parse(adapt.buffer);
  } catch (err) {
    throw new Error('EXR: error al decodificar (' + err.message + '). Canales: ' + info.channels.map((c) => c.name).join(', ') + '; compresión: ' + info.compression + '. Si persiste, exporta desde Gaea como .r32 o PNG de 16 bits.');
  }
  const comps = tex.format === THREE.RGBAFormat ? 4 : tex.format === THREE.RGFormat ? 2 : 1;
  let texData = tex.data;
  if (!(texData instanceof Float32Array)) {
    // por si el loader devolviera half floats sin convertir
    texData = Float32Array.from(texData, (v) => THREE.DataUtils.fromHalfFloat(v));
  }
  const data = hmExrTextureToHeight({ width: tex.width, height: tex.height, data: texData }, $('channelSel').value, comps);
  hmApplyRange(data, $('rangeMode').value, $('invertCheck').checked);
  let maxType = 0;
  for (const c of info.channels) maxType = Math.max(maxType, c.pixelType);
  const warnings = [];
  if (adapt.renamed) warnings.push('EXR: el canal "' + adapt.renamed.from + '" se interpreta como "Y" (altura).');
  return {
    data, width: tex.width, height: tex.height,
    stats: hmAnalyze(data),
    meta: { sourceBits: maxType === 1 ? 16 : 32, exrChannels: info.channels.map((c) => c.name), exrRenamed: adapt.renamed, exrCompression: info.compression },
    warnings
  };
}
async function encodeExrFile(data, width, height) {
  let THREE, EXRExporter, ZIP_COMPRESSION;
  try {
    THREE = await import('three');
    ({ EXRExporter, ZIP_COMPRESSION } = await import('three/addons/exporters/EXRExporter.js'));
  } catch (err) {
    throw new Error('EXR: no se pudo cargar el codificador de Three.js desde el CDN (' + err.message + '). Comprueba tu conexión; el resto de formatos sigue funcionando.');
  }
  const rgba = new Float32Array(width * height * 4);
  for (let i = 0; i < width * height; i++) { const v = data[i]; rgba[i * 4] = v; rgba[i * 4 + 1] = v; rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = 1; }
  const tex = new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat, THREE.FloatType);
  tex.needsUpdate = true;
  const out = await new EXRExporter().parse(tex, { type: THREE.FloatType, compression: ZIP_COMPRESSION });
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
}
async function decodeCurrent() {
  if (!S.file || S.busyDecode) return;
  const kind = S.file.kind;
  clearInputError();
  let payload = null;
  if (kind !== 'image' && kind !== 'exr') {
    payload = { kind, bytes: S.file.bytes.slice(0), channel: $('channelSel').value, rangeMode: $('rangeMode').value, invert: $('invertCheck').checked };
  }
  if (kind === 'raw') {
    const d = currentRawDims();
    if (!d.ok) {
      if (d.reason === 'div') showInputError('RAW: ' + S.file.size + ' bytes no es divisible por ' + d.bpp + ' bytes/píxel. Cambia la profundidad de bits.');
      else if (d.reason === 'square') showInputError('No es cuadrado: √' + d.count + ' = ' + d.side.toFixed(4) + '. Desmarca «Cuadrado» e indica ancho × alto.');
      else if (d.reason === 'mismatch') showInputError('RAW: ' + d.w + '×' + d.h + ' = ' + (d.w * d.h) + ' px, pero el archivo contiene ' + d.count + ' px. Ajusta la resolución.');
      else showInputError('Introduce ancho y alto válidos (enteros > 0).');
      S.phase = 'params'; syncUI(); return;
    }
    if (d.w > 16384 || d.h > 16384) { showInputError('Resolución máxima soportada: 16384×16384.'); return; }
    payload.width = d.w; payload.height = d.h; payload.bitDepth = d.bd; payload.little = $('endian').value === 'le';
  }
  S.busyDecode = true; setDecodeOverlay(true); syncUI();
  try {
    let res;
    if (kind === 'exr') res = await decodeExrFile();
    else if (kind === 'image') res = await browserImageFallback();
    else {
      try { res = await hmRunJob('decode', payload, [payload.bytes]); }
      catch (err) { if (err.code === 'NO_INFLATE' && kind === 'png') res = await browserImageFallback(); else throw err; }
    }
    applyDataset(res.data, Object.assign({ width: res.width, height: res.height }, res.meta || {}), res.stats, false);
    if (res.warnings) res.warnings.forEach((w) => toast('warning', w));
    if (res.meta && res.meta.nonFinite) toast('warning', res.meta.nonFinite + ' valores no finitos (NaN/∞) sustituidos por 0.');
    if (S.meta.sourceBits === 8 && kind !== 'raw') toast('warning', 'Fuente de 8 bits: posible banding. Para terreno real usa 16/32 bits.');
    toast('success', 'Heightmap decodificado: ' + res.width + '×' + res.height + ' px.');
  } catch (err) { S.phase = 'params'; showInputError(err.message); toast('error', err.message); }
  finally { S.busyDecode = false; setDecodeOverlay(false); syncUI(); }
}
async function loadDemo() {
  if (S.busyDecode) return;
  S.busyDecode = true; setDecodeOverlay(true); syncUI();
  try {
    const seed = (Math.random() * 1e9) | 0;
    const res = await hmRunJob('demo', { size: 1024, seed });
    S.file = null;
    applyDataset(res.data, { width: res.width, height: res.height, sourceBits: 32, demo: true, seed }, res.stats, true);
    toast('info', 'Terreno de demostración generado (1024×1024 · Float32). Arrastra tu heightmap para reemplazarlo.');
  } catch (err) { toast('error', 'No se pudo generar la demo: ' + err.message); }
  finally { S.busyDecode = false; setDecodeOverlay(false); syncUI(); }
}
function applyDataset(data, meta, stats, isDemo) {
  S.data = data; S.meta = meta; S.stats = stats; S.isDemo = isDemo;
  S.phase = 'ready'; S.paramsDirty = false;
  clearInputError();
  render2D(); renderHistogram(); updateStats(); suggestName(); updateSizeEstimate(); rebuildTerrain();
}
function removeFile() {
  const snap = { file: S.file, data: S.data, meta: S.meta, stats: S.stats, isDemo: S.isDemo, phase: S.phase };
  S.file = null; S.data = null; S.meta = null; S.stats = null; S.isDemo = false; S.phase = 'empty';
  syncUI(); clear2D(); rebuildTerrain();
  toast('info', 'Archivo quitado.', { action: { label: 'Deshacer', fn: () => {
    S.file = snap.file; S.data = snap.data; S.meta = snap.meta; S.stats = snap.stats; S.isDemo = snap.isDemo; S.phase = snap.phase;
    syncUI();
    if (S.data) { render2D(); renderHistogram(); updateStats(); rebuildTerrain(); }
  } } });
}

/* ---------- SALIDA + CONVERSIÓN ---------- */
function suggestName() {
  if (S.nameDirty) return;
  const base = S.file ? S.file.name.replace(/\.[^.]+$/, '') : 'demo_procedural';
  const dims = S.meta ? '_' + S.meta.width + 'x' + S.meta.height : '';
  const fmt = $('outFormat').value;
  const ext = fmt === 'r16' ? $('r16Ext').value : FORMATS[fmt].ext;
  $('outName').value = base + dims + '.' + ext;
}
function updateOutputRows() {
  const fmt = $('outFormat').value;
  $('outEndianRow').classList.toggle('hidden', !(fmt === 'r16' || fmt === 'pfm'));
  $('pfmScaleRow').classList.toggle('hidden', fmt !== 'pfm');
  $('r16ExtRow').classList.toggle('hidden', fmt !== 'r16');
  $('outWarn').classList.toggle('hidden', fmt !== 'png8');
  $('outEndianLabel').textContent = fmt === 'pfm' ? 'Endianness (signo de escala)' : 'Endianness';
  updateSizeEstimate(); suggestName();
}
function updateSizeEstimate() {
  if (!S.data || !S.meta) { $('sizeEst').textContent = '—'; return; }
  const fmt = $('outFormat').value;
  const n = S.meta.width * S.meta.height;
  const bytes = n * FORMATS[fmt].bpp + (fmt === 'pfm' ? 32 : fmt.indexOf('png') === 0 ? 96 : fmt === 'exr' ? 400 : 0);
  const approx = fmt.indexOf('png') === 0 || fmt === 'exr';
  $('sizeEst').textContent = (approx ? '≈ ' : '') + fmtBytes(bytes) + (approx ? ' antes de comprimir' : '');
}
function setConvertBusy(b) {
  const btn = $('btnConvert');
  btn.classList.toggle('is-busy', b);
  btn.disabled = b || !S.data;
  btn.querySelector('.btn-label').textContent = b ? 'Convirtiendo…' : 'Convertir y descargar';
  btn.querySelector('.btn-ic').className = 'btn-ic ph ' + (b ? 'ph-spinner-gap spin' : 'ph-download-simple');
}
async function convertAndDownload() {
  if (!S.data || S.busyEncode) return;
  S.busyEncode = true; setConvertBusy(true);
  try {
    const fmt = $('outFormat').value;
    let res;
    if (fmt === 'exr') {
      const copy = S.data.slice(0);
      if ($('outAutolevel').checked) hmApplyRange(copy, 'autolevel', false);
      if ($('outClamp').checked) hmApplyRange(copy, 'clamp', false);
      const fileBuffer = await encodeExrFile(copy, S.meta.width, S.meta.height);
      res = { fileBuffer, bytes: fileBuffer.byteLength, warnings: [] };
    } else {
      const copy = S.data.slice(0);
      const payload = { buffer: copy.buffer, width: S.meta.width, height: S.meta.height, format: fmt, little: $('outEndian').value === 'le', scale: Math.abs(parseFloat($('pfmScale').value)) || 1, autolevel: $('outAutolevel').checked, clamp: $('outClamp').checked };
      res = await hmRunJob('encode', payload, [copy.buffer]);
    }
    const ext = fmt === 'r16' ? $('r16Ext').value : FORMATS[fmt].ext;
    let name = ($('outName').value.trim() || 'heightmap').replace(/\.(r32|r16|raw|graw|pfm|png|hdr|exr)$/i, '');
    name += '.' + ext;
    const mime = fmt.indexOf('png') === 0 ? 'image/png' : fmt === 'exr' ? 'image/x-exr' : 'application/octet-stream';
    const blob = new Blob([res.fileBuffer], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    addHistory({ name, fmt, size: res.bytes, url, time: new Date() });
    toast('success', 'Descarga iniciada: ' + name + ' (' + fmtBytes(res.bytes) + ').');
    if (res.warnings) res.warnings.forEach((w) => toast('warning', w));
  } catch (err) { toast('error', 'Error al convertir: ' + err.message); }
  finally { S.busyEncode = false; setConvertBusy(false); }
}
function addHistory(entry) {
  S.history.unshift(entry);
  while (S.history.length > 12) { const old = S.history.pop(); URL.revokeObjectURL(old.url); }
  renderHistory();
}
function renderHistory() {
  const list = $('historyList'); list.innerHTML = '';
  $('histEmpty').classList.toggle('hidden', S.history.length > 0);
  $('btnClearHist').classList.toggle('hidden', S.history.length === 0);
  S.history.forEach((h) => {
    const li = document.createElement('li'); li.className = 'hist-item';
    const ic = document.createElement('i'); ic.className = 'ph ' + (h.fmt.indexOf('png') === 0 ? 'ph-image' : 'ph-file-arrow-down');
    const info = document.createElement('div'); info.className = 'hist-info';
    const nm = document.createElement('span'); nm.className = 'hist-name'; nm.textContent = h.name;
    const mt = document.createElement('span'); mt.className = 'hist-meta';
    mt.textContent = fmtBytes(h.size) + ' · ' + h.time.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    info.appendChild(nm); info.appendChild(mt);
    const dl = document.createElement('button'); dl.className = 'icon-btn'; dl.title = 'Volver a descargar';
    dl.innerHTML = '<i class="ph ph-download-simple"></i>';
    dl.addEventListener('click', () => { const a = document.createElement('a'); a.href = h.url; a.download = h.name; document.body.appendChild(a); a.click(); a.remove(); toast('info', 'Re-descargando ' + h.name); });
    li.appendChild(ic); li.appendChild(info); li.appendChild(dl);
    list.appendChild(li);
  });
}
/* ---------- SINCRONIZACIÓN DE UI ---------- */
function syncUI() {
  const hasFile = !!S.file; const hasData = !!S.data;
  $('dropHero').classList.toggle('hidden', hasFile);
  $('dropHero').classList.toggle('hero-demo', S.isDemo);
  $('demoRibbon').classList.toggle('hidden', !S.isDemo);
  $('fileBar').classList.toggle('hidden', !hasFile);
  if (hasFile) {
    $('fbName').textContent = S.file.name;
    $('fbSize').textContent = fmtBytes(S.file.size);
    $('fbKind').textContent = '.' + S.file.ext;
    $('fbDims').textContent = S.meta ? S.meta.width + '×' + S.meta.height : 'sin resolver';
  }
  const showBody = hasFile || S.isDemo;
  $('inputEmpty').classList.toggle('hidden', showBody);
  $('inputBody').classList.toggle('hidden', !showBody);
  $('demoInfo').classList.toggle('hidden', !S.isDemo);
  $('paramGroups').classList.toggle('hidden', S.isDemo || !hasFile);
  if (hasFile) {
    const kind = S.file.kind;
    $('srcBadge').textContent = '.' + S.file.ext;
    $('rawGroup').classList.toggle('hidden', kind !== 'raw');
    const pfm3 = kind === 'pfm' && (((S.file && S.file.pfmChannels) || (S.meta && S.meta.pfmChannels)) === 3);
    const showChannel = kind === 'png' || kind === 'hdr' || kind === 'image' || kind === 'exr' || pfm3;
    $('imgGroup').classList.toggle('hidden', !showChannel);
    $('exrChanRow').classList.toggle('hidden', !(kind === 'exr' && S.file.exrInfo && hmExrLayout(S.file.exrInfo) === 'other'));
    $('unsupportedNote').classList.toggle('hidden', kind !== 'unsupported');
  }
  $('btnApply').disabled = !hasFile || S.busyDecode || S.file.kind === 'unsupported';
  $('btnApply').classList.toggle('pulse', S.paramsDirty && hasFile && !S.busyDecode);
  $('outputEmpty').classList.toggle('hidden', hasData);
  $('outputBody').classList.toggle('hidden', !hasData);
  $('btnConvert').disabled = !hasData || S.busyEncode;
  const ov = $('ov2d');
  if (S.busyDecode) { ov.classList.remove('hidden'); $('ov2dMsg').innerHTML = '<i class="ph ph-spinner-gap spin"></i> Decodificando…'; }
  else if (!hasData) {
    ov.classList.remove('hidden');
    $('ov2dMsg').innerHTML = S.phase === 'unsupported'
      ? '<i class="ph ph-file-x"></i> Formato no decodificable aquí.<br><small>Convierte a R32/R16/PFM/PNG16 desde Gaea.</small>'
      : S.phase === 'params'
        ? '<i class="ph ph-sliders-horizontal"></i> Define los parámetros RAW y pulsa «Aplicar y decodificar».'
        : '<i class="ph ph-mountains"></i> Carga un heightmap o genera la demo.';
  } else ov.classList.add('hidden');
  $('ftMem').textContent = 'Buffer: ' + (S.data ? fmtBytes(S.data.byteLength + (S.file ? S.file.size : 0)) : '—');
  updateSizeEstimate();
}
function setDecodeOverlay(b) { if (b) { $('ov2d').classList.remove('hidden'); $('ov2dMsg').innerHTML = '<i class="ph ph-spinner-gap spin"></i> Decodificando…'; } }
function markDirty() { S.paramsDirty = true; syncUI(); }

/* ---------- BINDINGS + ARRANQUE ---------- */
function bindUI() {
  const picker = $('fileInput');
  $('btnPick').addEventListener('click', () => picker.click());
  $('btnReplace').addEventListener('click', () => picker.click());
  $('dropHero').addEventListener('click', (e) => { if (e.target.closest('button') || e.target.closest('a')) return; picker.click(); });
  $('dropHero').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); picker.click(); } });
  picker.addEventListener('change', () => { if (picker.files && picker.files[0]) loadFile(picker.files[0]); picker.value = ''; });
  $('btnDemo').addEventListener('click', (e) => { e.stopPropagation(); loadDemo(); });
  $('btnDemo2').addEventListener('click', () => loadDemo());
  $('btnRemove').addEventListener('click', removeFile);
  ['sqCheck', 'bitDepth', 'endian'].forEach((id) => $(id).addEventListener('change', () => { updateRawControls(); markDirty(); }));
  ['inW', 'inH'].forEach((id) => $(id).addEventListener('input', markDirty));
  ['channelSel', 'exrChan', 'rangeMode', 'invertCheck'].forEach((id) => $(id).addEventListener('change', markDirty));
  document.querySelectorAll('#presetRow .chip-btn').forEach((b) => {
    b.addEventListener('click', () => { const s = parseInt(b.dataset.size, 10); $('sqCheck').checked = true; $('inW').value = s; $('inH').value = s; updateRawControls(); markDirty(); });
  });
  $('btnApply').addEventListener('click', decodeCurrent);
  $('outFormat').addEventListener('change', updateOutputRows);
  $('r16Ext').addEventListener('change', () => { suggestName(); updateSizeEstimate(); });
  $('outName').addEventListener('input', () => { S.nameDirty = true; });
  $('btnConvert').addEventListener('click', convertAndDownload);
  $('btnClearHist').addEventListener('click', () => { S.history.forEach((h) => URL.revokeObjectURL(h.url)); S.history = []; renderHistory(); toast('info', 'Registro de conversiones vaciado.'); });
  $('modeGray').addEventListener('click', () => set2DMode('gray'));
  $('modeHeat').addEventListener('click', () => set2DMode('heat'));
  $('cv2d').addEventListener('pointermove', onProbeMove);
  $('cv2d').addEventListener('pointerleave', () => { if (S.data) { $('probeChip').textContent = 'Pasa el cursor para sondear'; draw2DFrame(null); } });
  $('meshRes').addEventListener('change', () => { V.segs = parseInt($('meshRes').value, 10); if (V.ready) rebuildGeometry(); });
  $('hScale').addEventListener('input', () => { const v = parseFloat($('hScale').value); $('hScaleVal').textContent = v.toFixed(2) + '×'; if (V.u) V.u.height.value = v; });
  $('rotSpeed').addEventListener('input', () => { const v = parseFloat($('rotSpeed').value); $('rotSpeedVal').textContent = v.toFixed(1); if (V.controls) V.controls.autoRotateSpeed = v; });
  $('lightAng').addEventListener('input', updateKeyLight);
  $('lightInt').addEventListener('input', updateKeyLight);
  $('tgWire').addEventListener('change', () => { V.wire = $('tgWire').checked; if (V.mesh) V.mesh.material.wireframe = V.wire; });
  $('tgHeat').addEventListener('change', () => { if (V.u) V.u.mode.value = $('tgHeat').checked ? 1 : 0; });
  $('tgRotate').addEventListener('change', () => { if (V.controls) V.controls.autoRotate = $('tgRotate').checked; });
  $('btnResetCam').addEventListener('click', () => { if (!V.ready) return; V.camera.position.set(2.15, 1.55, 2.15); V.controls.target.set(0, 0.22, 0); V.controls.update(); });
  $('btnCollapse').addEventListener('click', () => {
    const body = $('body3d');
    const collapsed = body.classList.toggle('collapsed');
    $('btnCollapse').querySelector('i').className = 'ph ' + (collapsed ? 'ph-caret-down' : 'ph-caret-up');
    $('btnCollapse').setAttribute('aria-expanded', String(!collapsed));
    if (collapsed) stopLoop();
    else { startLoop(); setTimeout(() => { if (!V.ready) return; const wrap = $('wrap3d'); const w = wrap.clientWidth, h = wrap.clientHeight; if (w > 0 && h > 0) { V.renderer.setSize(w, h, false); V.camera.aspect = w / h; V.camera.updateProjectionMatrix(); } }, 380); }
  });
  $('btnGuide').addEventListener('click', () => $('guideModal').classList.remove('hidden'));
  $('btnCloseGuide').addEventListener('click', () => $('guideModal').classList.add('hidden'));
  $('guideModal').addEventListener('click', (e) => { if (e.target === $('guideModal')) $('guideModal').classList.add('hidden'); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') $('guideModal').classList.add('hidden');
    if ((e.ctrlKey || e.metaKey) && (e.key === 'o' || e.key === 'O')) { e.preventDefault(); picker.click(); }
  });
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf('Files') !== -1;
  window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('dragOverlay').classList.remove('hidden'); $('dropHero').classList.add('dragover'); });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (dragDepth === 0) { $('dragOverlay').classList.add('hidden'); $('dropHero').classList.remove('dragover'); } });
  window.addEventListener('drop', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth = 0; $('dragOverlay').classList.add('hidden'); $('dropHero').classList.remove('dragover'); if (e.dataTransfer.files && e.dataTransfer.files[0]) loadFile(e.dataTransfer.files[0]); });
  let rzRaf = false;
  window.addEventListener('resize', () => { if (rzRaf) return; rzRaf = true; requestAnimationFrame(() => { rzRaf = false; if (S.data) { render2D(); renderHistogram(); } }); });
}