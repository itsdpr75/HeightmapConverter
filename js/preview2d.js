/* Heightmap Converter · preview 2D, histograma y sonda del heightmap */
/* ---------- PREVIEW 2D + HISTOGRAMA + SONDA ---------- */
const scratch2d = document.createElement('canvas');
const heatLUT = (() => {
  const stops = [[0.00, 13, 5, 38], [0.22, 92, 18, 128], [0.45, 233, 53, 216], [0.68, 199, 134, 252], [0.86, 246, 218, 255], [1.00, 255, 255, 255]];
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255; let s = 0;
    while (s < stops.length - 2 && t > stops[s + 1][0]) s++;
    const a = stops[s], b = stops[s + 1];
    const f = Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0])));
    lut[i * 3] = Math.round(a[1] + (b[1] - a[1]) * f);
    lut[i * 3 + 1] = Math.round(a[2] + (b[2] - a[2]) * f);
    lut[i * 3 + 2] = Math.round(a[3] + (b[3] - a[3]) * f);
  }
  return lut;
})();
function render2D() {
  if (!S.data) return;
  const wrap = $('wrap2d'), cv = $('cv2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cw = Math.max(60, wrap.clientWidth), ch = Math.max(60, wrap.clientHeight);
  cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr);
  const w = S.meta.width, h = S.meta.height;
  const scale = Math.min(cv.width / w, cv.height / h);
  const dw = Math.max(1, Math.round(w * scale)), dh = Math.max(1, Math.round(h * scale));
  const dx = Math.round((cv.width - dw) / 2), dy = Math.round((cv.height - dh) / 2);
  S.fit = { dx, dy, dw, dh };
  const factor = Math.min(1, 1024 / Math.max(w, h));
  const pw = Math.max(1, Math.round(w * factor)), ph = Math.max(1, Math.round(h * factor));
  scratch2d.width = pw; scratch2d.height = ph;
  const scx = scratch2d.getContext('2d');
  const img = scx.createImageData(pw, ph); const d = img.data;
  const heat = S.view2d === 'heat';
  for (let y = 0; y < ph; y++) {
    const sy = Math.min(h - 1, Math.floor(y * h / ph));
    for (let x = 0; x < pw; x++) {
      const sx = Math.min(w - 1, Math.floor(x * w / pw));
      const v = hmClamp01(S.data[sy * w + sx]);
      const o = (y * pw + x) * 4;
      if (heat) { const li = Math.round(v * 255) * 3; d[o] = heatLUT[li]; d[o + 1] = heatLUT[li + 1]; d[o + 2] = heatLUT[li + 2]; }
      else { const g = Math.round(v * 255); d[o] = g; d[o + 1] = g; d[o + 2] = g; }
      d[o + 3] = 255;
    }
  }
  scx.putImageData(img, 0, 0);
  draw2DFrame(null);
}
function draw2DFrame(probe) {
  const cv = $('cv2d'); const cx = cv.getContext('2d');
  cx.clearRect(0, 0, cv.width, cv.height);
  cx.fillStyle = 'rgba(8,5,26,0.55)'; cx.fillRect(0, 0, cv.width, cv.height);
  if (!S.fit || !S.data) return;
  cx.imageSmoothingEnabled = true; cx.imageSmoothingQuality = 'high';
  const f = S.fit;
  cx.drawImage(scratch2d, f.dx, f.dy, f.dw, f.dh);
  cx.strokeStyle = 'rgba(196,181,253,0.28)'; cx.lineWidth = 1;
  cx.strokeRect(f.dx + 0.5, f.dy + 0.5, f.dw - 1, f.dh - 1);
  if (probe) {
    cx.strokeStyle = 'rgba(255,46,166,0.85)'; cx.lineWidth = 1;
    cx.beginPath();
    cx.moveTo(f.dx, probe.py + 0.5); cx.lineTo(f.dx + f.dw, probe.py + 0.5);
    cx.moveTo(probe.px + 0.5, f.dy); cx.lineTo(probe.px + 0.5, f.dy + f.dh);
    cx.stroke();
    cx.fillStyle = '#ffffff'; cx.beginPath(); cx.arc(probe.px, probe.py, 3.2, 0, Math.PI * 2); cx.fill();
    cx.strokeStyle = '#ff2ea6'; cx.stroke();
  }
}
function clear2D() {
  const cv = $('cv2d'); cv.getContext('2d').clearRect(0, 0, cv.width, cv.height);
  S.fit = null;
  const hcv = $('histCv'); hcv.getContext('2d').clearRect(0, 0, hcv.width, hcv.height);
  $('histMin').textContent = '—'; $('histMax').textContent = '—';
  ['stRes', 'stRange', 'stMean', 'stPrec', 'stPixels'].forEach((id) => { $(id).textContent = '—'; });
  $('probeChip').textContent = 'Sin datos';
}
let probeRaf = false;
function onProbeMove(e) {
  if (!S.data || !S.fit || probeRaf) return;
  probeRaf = true;
  const cx0 = e.clientX, cy0 = e.clientY;
  requestAnimationFrame(() => {
    probeRaf = false;
    const cv = $('cv2d'); const rect = cv.getBoundingClientRect();
    if (rect.width === 0) return;
    const px = (cx0 - rect.left) * (cv.width / rect.width);
    const py = (cy0 - rect.top) * (cv.height / rect.height);
    const f = S.fit;
    if (px < f.dx || py < f.dy || px >= f.dx + f.dw || py >= f.dy + f.dh) { $('probeChip').textContent = 'Fuera del mapa'; draw2DFrame(null); return; }
    const mx = Math.min(S.meta.width - 1, Math.floor((px - f.dx) / f.dw * S.meta.width));
    const my = Math.min(S.meta.height - 1, Math.floor((py - f.dy) / f.dh * S.meta.height));
    const v = S.data[my * S.meta.width + mx];
    $('probeChip').textContent = 'x ' + mx + ' · y ' + my + '  →  ' + fmtF(v, 4) + '  ·  u16 ' + Math.round(hmClamp01(v) * 65535);
    draw2DFrame({ px, py });
  });
}
function renderHistogram() {
  if (!S.stats) return;
  const cv = $('histCv'); const wrap = cv.parentElement;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cw = Math.max(60, wrap.clientWidth), ch = 74;
  cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr);
  cv.style.height = ch + 'px';
  const cx = cv.getContext('2d');
  cx.clearRect(0, 0, cv.width, cv.height);
  const hist = S.stats.hist;
  let maxC = 1;
  for (let i = 0; i < 64; i++) if (hist[i] > maxC) maxC = hist[i];
  const logMax = Math.log(1 + maxC);
  const bw = cv.width / 64;
  const heat = S.view2d === 'heat';
  for (let i = 0; i < 64; i++) {
    const v = Math.log(1 + hist[i]) / logMax;
    const bh = Math.max(hist[i] > 0 ? 2 : 0, v * (cv.height - 6));
    const x = i * bw;
    if (heat) { const li = Math.round((i + 0.5) / 64 * 255) * 3; cx.fillStyle = 'rgb(' + heatLUT[li] + ',' + heatLUT[li + 1] + ',' + heatLUT[li + 2] + ')'; }
    else { const g = Math.round(90 + (i / 64) * 165); cx.fillStyle = 'rgb(' + g + ',' + g + ',' + Math.min(255, g + 14) + ')'; }
    cx.globalAlpha = 0.92;
    cx.fillRect(x + 1, cv.height - bh, Math.max(1, bw - 2), bh);
  }
  cx.globalAlpha = 1;
  cx.fillStyle = 'rgba(196,181,253,0.35)'; cx.fillRect(0, cv.height - 1, cv.width, 1);
  $('histMin').textContent = fmtF(S.stats.min, 3);
  $('histMax').textContent = fmtF(S.stats.max, 3);
}
function updateStats() {
  if (!S.stats || !S.meta) return;
  $('stRes').textContent = S.meta.width + '×' + S.meta.height;
  $('stRange').textContent = fmtF(S.stats.min, 3) + ' – ' + fmtF(S.stats.max, 3);
  $('stMean').textContent = fmtF(S.stats.mean, 4);
  const p = S.meta.sourceBits || S.stats.precision;
  $('stPrec').textContent = p + ' bits' + (p === 8 ? ' ⚠' : '');
  $('stPrec').classList.toggle('stat-warn', p === 8);
  const n = S.meta.width * S.meta.height;
  $('stPixels').textContent = n >= 1e6 ? (n / 1e6).toFixed(2) + ' M' : (n / 1e3).toFixed(0) + ' K';
}

function set2DMode(mode) {
  S.view2d = mode;
  $('modeGray').classList.toggle('active', mode === 'gray');
  $('modeHeat').classList.toggle('active', mode === 'heat');
  if (S.data) { render2D(); renderHistogram(); }
}