/* Heightmap Converter · codecs de heightmap (compartidos entre hilo principal y worker)
   (a) decodificación de entrada  (b) normalización/estadísticas  (c) codificación de salida
   Funciones autocontenidas: se serializan con Function.prototype.toString() para
   construir el Worker sin módulos ES (compatible con file://). */
/* =====================================================================
   (a)(b)(c) CÓDECS COMPARTIDOS · se ejecutan TAL CUAL en el Worker y,
   como fallback, en el hilo principal. Funciones autocontenidas que se
   serializan con Function.prototype.toString() para construir el Worker
   sin módulos ES (compatible file://).
   ===================================================================== */
function hmClamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
function hmCrc32(bytes) {
  let t = hmCrc32.table;
  if (!t) {
    t = hmCrc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c; }
  }
  let crc = -1;
  for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ t[(crc ^ bytes[i]) & 255];
  return (crc ^ -1) >>> 0;
}
function hmAdler32(bytes) {
  let a = 1, b = 0;
  for (let i = 0; i < bytes.length; i++) { a += bytes[i]; b += a; if ((i % 5552) === 5551) { a %= 65521; b %= 65521; } }
  a %= 65521; b %= 65521;
  return ((b * 65536) + a) >>> 0;
}
function hmZlibStored(bytes) {
  const blocks = Math.max(1, Math.ceil(bytes.length / 65535));
  const out = new Uint8Array(2 + bytes.length + blocks * 5 + 4);
  let p = 0; out[p++] = 0x78; out[p++] = 0x01;
  let off = 0;
  for (let b = 0; b < blocks; b++) {
    const len = Math.min(65535, bytes.length - off);
    out[p++] = (b === blocks - 1) ? 1 : 0;
    out[p++] = len & 255; out[p++] = (len >>> 8) & 255;
    out[p++] = (~len) & 255; out[p++] = ((~len) >>> 8) & 255;
    out.set(bytes.subarray(off, off + len), p); p += len; off += len;
  }
  const ad = hmAdler32(bytes);
  out[p++] = (ad >>> 24) & 255; out[p++] = (ad >>> 16) & 255; out[p++] = (ad >>> 8) & 255; out[p++] = ad & 255;
  return out;
}
async function hmZlibCompress(bytes) {
  if (typeof CompressionStream !== 'undefined') {
    try { const cs = new CompressionStream('deflate'); const stream = new Blob([bytes]).stream().pipeThrough(cs); const buf = await new Response(stream).arrayBuffer(); return new Uint8Array(buf); } catch (e) {}
  }
  return hmZlibStored(bytes);
}
async function hmZlibInflate(bytes) {
  if (typeof DecompressionStream === 'undefined') { const e = new Error('DecompressionStream no disponible en este navegador.'); e.code = 'NO_INFLATE'; throw e; }
  const ds = new DecompressionStream('deflate');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}
/* ---------- DECODIFICACIÓN DE ENTRADA → Float32 lineal ---------- */
function hmDecodeRaw(bytes, width, height, bitDepth, littleEndian) {
  const u8 = new Uint8Array(bytes);
  const bpp = bitDepth / 8;
  if (u8.length % bpp !== 0) throw new Error('RAW: ' + u8.length + ' bytes no es divisible por ' + bpp + ' bytes/píxel (' + bitDepth + ' bits). Revisa la profundidad de bits.');
  const count = u8.length / bpp;
  if (width * height !== count) throw new Error('RAW: ' + width + '×' + height + ' = ' + (width * height) + ' píxeles, pero el archivo contiene ' + count + ' píxeles a ' + bitDepth + ' bits.');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const out = new Float32Array(count);
  let nonFinite = 0;
  if (bitDepth === 8) { for (let i = 0; i < count; i++) out[i] = u8[i] / 255; }
  else if (bitDepth === 16) { for (let i = 0; i < count; i++) out[i] = dv.getUint16(i * 2, littleEndian) / 65535; }
  else { for (let i = 0; i < count; i++) { const v = dv.getFloat32(i * 4, littleEndian); if (Number.isFinite(v)) out[i] = v; else { out[i] = 0; nonFinite++; } } }
  return { data: out, width: width, height: height, nonFinite: nonFinite };
}
function hmDecodePfm(bytes, channelMode) {
  const u8 = new Uint8Array(bytes);
  let pos = 0;
  function isWs(c) { return c === 32 || c === 10 || c === 13 || c === 9; }
  function readToken() {
    for (;;) {
      while (pos < u8.length && isWs(u8[pos])) pos++;
      if (pos < u8.length && u8[pos] === 35) { while (pos < u8.length && u8[pos] !== 10) pos++; continue; }
      break;
    }
    let s = '';
    while (pos < u8.length && !isWs(u8[pos])) { s += String.fromCharCode(u8[pos]); pos++; }
    return s;
  }
  const magic = readToken();
  if (magic !== 'PF' && magic !== 'Pf') throw new Error('PFM: cabecera inválida (se esperaba PF o Pf).');
  const channels = magic === 'PF' ? 3 : 1;
  const width = parseInt(readToken(), 10);
  const height = parseInt(readToken(), 10);
  const scaleTok = parseFloat(readToken());
  if (!(width > 0) || !(height > 0) || !Number.isFinite(scaleTok) || scaleTok === 0) throw new Error('PFM: dimensiones o escala inválidas en la cabecera.');
  if (pos < u8.length && u8[pos] === 13) pos++;
  if (pos < u8.length && u8[pos] === 10) pos++; else pos++;
  const little = scaleTok < 0;
  const scale = Math.abs(scaleTok);
  const need = width * height * channels * 4;
  if (u8.length - pos < need) throw new Error('PFM: raster incompleto (' + (u8.length - pos) + ' bytes disponibles, ' + need + ' necesarios).');
  const dv = new DataView(u8.buffer, u8.byteOffset + pos, need);
  const out = new Float32Array(width * height);
  let nonFinite = 0;
  for (let y = 0; y < height; y++) {
    const srcRow = height - 1 - y;
    for (let x = 0; x < width; x++) {
      const si = (srcRow * width + x) * channels;
      let v;
      if (channels === 3) {
        const r = dv.getFloat32(si * 4, little), g = dv.getFloat32((si + 1) * 4, little), b = dv.getFloat32((si + 2) * 4, little);
        if (channelMode === 'r') v = r; else if (channelMode === 'g') v = g; else if (channelMode === 'b') v = b; else if (channelMode === 'avg') v = (r + g + b) / 3; else v = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      } else v = dv.getFloat32(si * 4, little);
      v *= scale;
      if (Number.isFinite(v)) out[y * width + x] = v; else { out[y * width + x] = 0; nonFinite++; }
    }
  }
  return { data: out, width: width, height: height, scale: scale, channels: channels, little: little, nonFinite: nonFinite };
}
function hmPeekPfmChannels(bytes) {
  const u8 = new Uint8Array(bytes);
  if (u8.length >= 2 && u8[0] === 80 && u8[1] === 70) return 3; // "PF" · color
  if (u8.length >= 2 && u8[0] === 80 && u8[1] === 102) return 1; // "Pf" · gris
  return null;
}
async function hmDecodePng(bytes, channelMode) {
  const u8 = new Uint8Array(bytes);
  if (u8.length < 8 || u8[0] !== 137 || u8[1] !== 80 || u8[2] !== 78 || u8[3] !== 71 || u8[4] !== 13 || u8[5] !== 10 || u8[6] !== 26 || u8[7] !== 10) throw new Error('PNG: firma inválida.');
  let pos = 8, width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  let palette = null; const idat = []; let idatLen = 0;
  while (pos + 8 <= u8.length) {
    const len = ((u8[pos] << 24) | (u8[pos + 1] << 16) | (u8[pos + 2] << 8) | u8[pos + 3]) >>> 0;
    const type = String.fromCharCode(u8[pos + 4], u8[pos + 5], u8[pos + 6], u8[pos + 7]);
    const ds = pos + 8;
    if (type === 'IHDR') {
      width = ((u8[ds] << 24) | (u8[ds + 1] << 16) | (u8[ds + 2] << 8) | u8[ds + 3]) >>> 0;
      height = ((u8[ds + 4] << 24) | (u8[ds + 5] << 16) | (u8[ds + 6] << 8) | u8[ds + 7]) >>> 0;
      bitDepth = u8[ds + 8]; colorType = u8[ds + 9]; interlace = u8[ds + 12];
    } else if (type === 'PLTE') palette = u8.subarray(ds, ds + len);
    else if (type === 'IDAT') { idat.push(u8.subarray(ds, ds + len)); idatLen += len; }
    else if (type === 'IEND') break;
    pos = ds + len + 4;
  }
  if (!(width > 0) || !(height > 0)) throw new Error('PNG: chunk IHDR no encontrado.');
  const channelsOf = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channelsOf) throw new Error('PNG: tipo de color no soportado (' + colorType + ').');
  const allowed = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] }[colorType];
  if (allowed.indexOf(bitDepth) < 0) throw new Error('PNG: profundidad de bits no válida para este tipo de color.');
  if (colorType === 3 && !palette) throw new Error('PNG: falta la paleta PLTE.');
  const zipped = new Uint8Array(idatLen); let zp = 0;
  for (let i = 0; i < idat.length; i++) { zipped.set(idat[i], zp); zp += idat[i].length; }
  const raw = await hmZlibInflate(zipped);
  const bitsPerPixel = channelsOf * bitDepth;
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const bytesPerSample = bitDepth === 16 ? 2 : 1;
  const maxVal = (1 << bitDepth) - 1;
  const out = new Float32Array(width * height);
  function unfilterRow(filter, cur, prev) {
    if (filter === 0) return;
    if (filter === 1) { for (let i = bpp; i < cur.length; i++) cur[i] = (cur[i] + cur[i - bpp]) & 255; return; }
    if (filter === 2) { if (prev) for (let i = 0; i < cur.length; i++) cur[i] = (cur[i] + prev[i]) & 255; return; }
    if (filter === 3) { for (let i = 0; i < cur.length; i++) { const left = i >= bpp ? cur[i - bpp] : 0; const up = prev ? prev[i] : 0; cur[i] = (cur[i] + ((left + up) >> 1)) & 255; } return; }
    if (filter === 4) { for (let i = 0; i < cur.length; i++) { const a = i >= bpp ? cur[i - bpp] : 0; const b = prev ? prev[i] : 0; const c = (prev && i >= bpp) ? prev[i - bpp] : 0; const p = a + b - c; const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); const pred = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c); cur[i] = (cur[i] + pred) & 255; } return; }
    throw new Error('PNG: tipo de filtro desconocido (' + filter + ').');
  }
  function emitRow(row, y, xOff, xStep, passW) {
    for (let px = 0; px < passW; px++) {
      const x = xOff + px * xStep; let v;
      if (colorType === 0 || colorType === 4) {
        let g;
        if (bitDepth === 16) { const o = px * channelsOf * 2; g = (row[o] << 8) | row[o + 1]; }
        else if (bitDepth === 8) g = row[px * channelsOf];
        else { const bp = px * bitDepth; g = (row[bp >> 3] >> (8 - bitDepth - (bp & 7))) & maxVal; }
        v = g / maxVal;
      } else {
        let r, g, b;
        if (colorType === 3) {
          let idx;
          if (bitDepth === 8) idx = row[px]; else { const bp = px * bitDepth; idx = (row[bp >> 3] >> (8 - bitDepth - (bp & 7))) & maxVal; }
          r = palette[idx * 3] / 255; g = palette[idx * 3 + 1] / 255; b = palette[idx * 3 + 2] / 255;
        } else {
          const stride = channelsOf * bytesPerSample; const o = px * stride;
          if (bitDepth === 16) { r = ((row[o] << 8) | row[o + 1]) / 65535; g = ((row[o + 2] << 8) | row[o + 3]) / 65535; b = ((row[o + 4] << 8) | row[o + 5]) / 65535; }
          else { r = row[o] / 255; g = row[o + 1] / 255; b = row[o + 2] / 255; }
        }
        if (channelMode === 'r') v = r; else if (channelMode === 'g') v = g; else if (channelMode === 'b') v = b; else if (channelMode === 'avg') v = (r + g + b) / 3; else v = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
      out[y * width + x] = v;
    }
  }
  const passes = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
  let expected = 0;
  if (interlace === 0) expected = height * (1 + Math.ceil(width * bitsPerPixel / 8));
  else { for (let i = 0; i < 7; i++) { const pw = Math.ceil((width - passes[i][0]) / passes[i][2]); const ph = Math.ceil((height - passes[i][1]) / passes[i][3]); if (pw > 0 && ph > 0) expected += ph * (1 + Math.ceil(pw * bitsPerPixel / 8)); } }
  if (raw.length < expected) throw new Error('PNG: datos IDAT incompletos o corruptos.');
  let rp = 0;
  if (interlace === 0) {
    const rowLen = Math.ceil(width * bitsPerPixel / 8); let prev = null;
    for (let y = 0; y < height; y++) { const f = raw[rp++]; const cur = raw.slice(rp, rp + rowLen); rp += rowLen; unfilterRow(f, cur, prev); emitRow(cur, y, 0, 1, width); prev = cur; }
  } else {
    for (let i = 0; i < 7; i++) {
      const xOff = passes[i][0], yOff = passes[i][1], xStep = passes[i][2], yStep = passes[i][3];
      const pw = Math.ceil((width - xOff) / xStep), ph = Math.ceil((height - yOff) / yStep);
      if (pw <= 0 || ph <= 0) continue;
      const rowLen = Math.ceil(pw * bitsPerPixel / 8); let prev = null;
      for (let py = 0; py < ph; py++) { const f = raw[rp++]; const cur = raw.slice(rp, rp + rowLen); rp += rowLen; unfilterRow(f, cur, prev); emitRow(cur, yOff + py * yStep, xOff, xStep, pw); prev = cur; }
    }
  }
  return { data: out, width: width, height: height, bitDepth: bitDepth, colorType: colorType, interlace: interlace };
}
function hmDecodeHdr(bytes, channelMode) {
  const u8 = new Uint8Array(bytes);
  let pos = 0;
  function readLine() { let s = ''; while (pos < u8.length && u8[pos] !== 10) { s += String.fromCharCode(u8[pos]); pos++; } pos++; return s; }
  const magic = readLine();
  if (magic.indexOf('#?') !== 0) throw new Error('HDR: firma inválida (se esperaba #?RADIANCE).');
  let format = ''; let guard = 0;
  for (;;) {
    if (pos >= u8.length || guard++ > 4096) throw new Error('HDR: cabecera incompleta.');
    const line = readLine();
    if (line.trim() === '') break;
    if (line.indexOf('FORMAT=') === 0) format = line.slice(7).trim();
  }
  if (format && format !== '32-bit_rle_rgbe' && format !== '32-bit_rle_xyze') throw new Error('HDR: formato no soportado (' + format + ').');
  const res = readLine().trim().split(/\s+/);
  if (res.length !== 4 || res[0] !== '-Y' || res[2] !== '+X') throw new Error('HDR: orientación no soportada (se esperaba -Y alto +X ancho).');
  const height = parseInt(res[1], 10), width = parseInt(res[3], 10);
  if (!(width > 0) || !(height > 0)) throw new Error('HDR: resolución inválida.');
  const out = new Float32Array(width * height);
  const scan = new Uint8Array(width * 4);
  for (let y = 0; y < height; y++) {
    if (width >= 8 && width <= 32767 && pos + 4 <= u8.length && u8[pos] === 2 && u8[pos + 1] === 2 && ((u8[pos + 2] << 8) | u8[pos + 3]) === width) {
      pos += 4;
      for (let c = 0; c < 4; c++) {
        let x = 0;
        while (x < width) {
          const code = u8[pos++];
          if (code > 128) { let count = code - 128; const val = u8[pos++]; while (count-- > 0 && x < width) scan[c * width + x++] = val; }
          else { let count = code; while (count-- > 0 && x < width) scan[c * width + x++] = u8[pos++]; }
        }
      }
    } else {
      let x = 0;
      while (x < width) {
        if (pos + 4 > u8.length) throw new Error('HDR: datos incompletos.');
        const r = u8[pos], g = u8[pos + 1], b = u8[pos + 2], e = u8[pos + 3];
        if (r === 1 && g === 1 && b === 1 && x > 0) {
          pos += 4;
          for (let k = 0; k < e && x < width; k++) { scan[x] = scan[x - 1]; scan[width + x] = scan[width + x - 1]; scan[2 * width + x] = scan[2 * width + x - 1]; scan[3 * width + x] = scan[3 * width + x - 1]; x++; }
        } else { pos += 4; scan[x] = r; scan[width + x] = g; scan[2 * width + x] = b; scan[3 * width + x] = e; x++; }
      }
    }
    for (let x = 0; x < width; x++) {
      const e = scan[3 * width + x]; let v = 0;
      if (e !== 0) {
        const f = Math.pow(2, e - 128) / 256;
        const r = scan[x] * f, g = scan[width + x] * f, b = scan[2 * width + x] * f;
        if (channelMode === 'r') v = r; else if (channelMode === 'g') v = g; else if (channelMode === 'b') v = b; else if (channelMode === 'avg') v = (r + g + b) / 3; else v = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
      out[y * width + x] = v;
    }
  }
  return { data: out, width: width, height: height };
}
/* ---------- CODIFICACIÓN DE SALIDA (Float32 → formato destino) ---------- */
function hmEncodeR32(data) { const buf = new ArrayBuffer(data.length * 4); const dv = new DataView(buf); for (let i = 0; i < data.length; i++) dv.setFloat32(i * 4, data[i], true); return buf; }
function hmEncodeR16(data, littleEndian) { const buf = new ArrayBuffer(data.length * 2); const dv = new DataView(buf); for (let i = 0; i < data.length; i++) dv.setUint16(i * 2, Math.round(hmClamp01(data[i]) * 65535), littleEndian); return buf; }
function hmEncodePfm(data, width, height, scale, littleEndian) {
  const header = 'Pf\n' + width + ' ' + height + '\n' + (littleEndian ? '-' : '') + scale + '\n';
  const hBytes = new Uint8Array(header.length);
  for (let i = 0; i < header.length; i++) hBytes[i] = header.charCodeAt(i);
  const buf = new ArrayBuffer(hBytes.length + data.length * 4);
  new Uint8Array(buf).set(hBytes, 0);
  const dv = new DataView(buf, hBytes.length);
  let p = 0;
  for (let y = height - 1; y >= 0; y--) for (let x = 0; x < width; x++) { dv.setFloat32(p, data[y * width + x], littleEndian); p += 4; }
  return buf;
}
async function hmEncodePng(data, width, height, bitDepth) {
  const bps = bitDepth === 16 ? 2 : 1;
  const rowLen = width * bps;
  const raw = new Uint8Array((rowLen + 1) * height);
  const maxV = bitDepth === 16 ? 65535 : 255;
  let p = 0;
  for (let y = 0; y < height; y++) {
    raw[p++] = 1; const rowStart = p;
    for (let x = 0; x < width; x++) { const q = Math.round(hmClamp01(data[y * width + x]) * maxV); if (bps === 2) { raw[p++] = (q >>> 8) & 255; raw[p++] = q & 255; } else raw[p++] = q; }
    for (let i = rowStart + rowLen - 1; i >= rowStart + bps; i--) raw[i] = (raw[i] - raw[i - bps]) & 255;
  }
  const zipped = await hmZlibCompress(raw);
  function chunk(type, payload) {
    const out = new Uint8Array(12 + payload.length); const dv = new DataView(out.buffer);
    dv.setUint32(0, payload.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(payload, 8);
    dv.setUint32(8 + payload.length, hmCrc32(out.subarray(4, 8 + payload.length)));
    return out;
  }
  const ihdr = new Uint8Array(13); const idv = new DataView(ihdr.buffer);
  idv.setUint32(0, width); idv.setUint32(4, height);
  ihdr[8] = bitDepth; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [sig, chunk('IHDR', ihdr), chunk('IDAT', zipped), chunk('IEND', new Uint8Array(0))];
  let total = 0; for (let i = 0; i < parts.length; i++) total += parts[i].length;
  const file = new Uint8Array(total); let fp = 0;
  for (let i = 0; i < parts.length; i++) { file.set(parts[i], fp); fp += parts[i].length; }
  return file.buffer;
}
/* ---------- NORMALIZACIÓN / ESTADÍSTICAS ---------- */
function hmApplyRange(data, mode, invert) {
  const n = data.length;
  if (mode === 'autolevel') {
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < n; i++) { const v = data[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
    const span = mx - mn;
    if (span > 1e-12) { const inv = 1 / span; for (let i = 0; i < n; i++) data[i] = (data[i] - mn) * inv; }
    else { for (let i = 0; i < n; i++) data[i] = 0; }
  } else if (mode === 'clamp') { for (let i = 0; i < n; i++) data[i] = hmClamp01(data[i]); }
  if (invert) for (let i = 0; i < n; i++) data[i] = 1 - hmClamp01(data[i]);
  return data;
}
function hmAnalyze(data) {
  const n = data.length;
  let min = Infinity, max = -Infinity, sum = 0;
  for (let i = 0; i < n; i++) { const v = data[i]; if (v < min) min = v; if (v > max) max = v; sum += v; }
  const mean = n ? sum / n : 0;
  const range = max - min;
  const lo = range > 0 ? min : 0; const span = range > 0 ? range : 1;
  const hist = new Array(64).fill(0);
  for (let i = 0; i < n; i++) { let b = Math.floor((data[i] - lo) / span * 64); if (b < 0) b = 0; if (b > 63) b = 63; hist[b]++; }
  let is8 = true, is16 = true;
  const step = Math.max(1, Math.floor(n / 4096));
  for (let i = 0; i < n; i += step) { const v = hmClamp01(data[i]); if (Math.abs(v * 255 - Math.round(v * 255)) > 1e-4) is8 = false; if (Math.abs(v * 65535 - Math.round(v * 65535)) > 1e-3) is16 = false; if (!is8 && !is16) break; }
  return { min: min, max: max, mean: mean, hist: hist, histLo: lo, histSpan: span, precision: is8 ? 8 : (is16 ? 16 : 32) };
}
/* ---------- TERRENO DE DEMOSTRACIÓN (fbm ridged + domain warp) ---------- */
function hmHash2(ix, iy, seed) { let n = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 974634)) | 0; n = Math.imul(n ^ (n >>> 13), 1274126177); n = n ^ (n >>> 16); return (n >>> 0) / 4294967296; }
function hmValueNoise(x, y, seed) {
  const ix = Math.floor(x), iy = Math.floor(y); const fx = x - ix, fy = y - iy;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10), uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = hmHash2(ix, iy, seed), b = hmHash2(ix + 1, iy, seed), c = hmHash2(ix, iy + 1, seed), d = hmHash2(ix + 1, iy + 1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}
function hmFbm(x, y, seed, oct) { let amp = 0.5, freq = 1, sum = 0, norm = 0; for (let o = 0; o < oct; o++) { sum += amp * hmValueNoise(x * freq, y * freq, seed + o * 101); norm += amp; amp *= 0.5; freq *= 2.02; } return sum / norm; }
function hmGenerateDemo(size, seed) {
  const out = new Float32Array(size * size); const s = 4 / size;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const nx = x * s, ny = y * s;
    const wx = hmFbm(nx + 5.2, ny + 1.3, seed + 7, 4) - 0.5, wy = hmFbm(nx - 3.7, ny + 9.1, seed + 13, 4) - 0.5;
    const px = nx + wx * 1.6, py = ny + wy * 1.6;
    let amp = 0.5, freq = 1, sum = 0, weight = 1;
    for (let o = 0; o < 6; o++) { let n = hmValueNoise(px * freq, py * freq, seed + o * 31); n = 1 - Math.abs(2 * n - 1); n = n * n * weight; weight = Math.min(1, n * 2.2); sum += n * amp; amp *= 0.5; freq *= 2.07; }
    let h = sum * 0.85 + hmFbm(px * 0.5, py * 0.5, seed + 99, 4) * 0.3;
    const dx = (x / size - 0.5) * 2, dy = (y / size - 0.5) * 2; const d = Math.sqrt(dx * dx + dy * dy);
    const fall = Math.min(1, Math.max(0, (d - 0.72) / 0.5)); h *= 1 - fall * fall;
    out[y * size + x] = h;
  }
  hmApplyRange(out, 'autolevel', false);
  return out;
}
/* ---------- DISPATCHER DE TRABAJOS (worker + fallback comparten esto) ---------- */
async function hmHandleJob(cmd, p) {
  if (cmd === 'ping') return { pong: true };
  if (cmd === 'decode') {
    let res; let meta = {};
    if (p.kind === 'raw') { res = hmDecodeRaw(p.bytes, p.width, p.height, p.bitDepth, p.little); meta = { sourceBits: p.bitDepth, nonFinite: res.nonFinite }; }
    else if (p.kind === 'pfm') { res = hmDecodePfm(p.bytes, p.channel); meta = { sourceBits: 32, pfmScale: res.scale, pfmLittle: res.little, pfmChannels: res.channels, nonFinite: res.nonFinite }; }
    else if (p.kind === 'png') { res = await hmDecodePng(p.bytes, p.channel); meta = { sourceBits: res.bitDepth, colorType: res.colorType, interlace: res.interlace }; }
    else if (p.kind === 'hdr') { res = hmDecodeHdr(p.bytes, p.channel); meta = { sourceBits: 32 }; }
    else throw new Error('Tipo de entrada desconocido: ' + p.kind);
    const data = res.data; hmApplyRange(data, p.rangeMode, p.invert);
    return { data: data, width: res.width, height: res.height, stats: hmAnalyze(data), meta: meta, _transfer: [data.buffer] };
  }
  if (cmd === 'transform') { const data = new Float32Array(p.buffer); hmApplyRange(data, p.rangeMode, p.invert); return { data: data, stats: hmAnalyze(data), _transfer: [data.buffer] }; }
  if (cmd === 'encode') {
    const data = new Float32Array(p.buffer);
    if (p.autolevel) hmApplyRange(data, 'autolevel', false);
    if (p.clamp) hmApplyRange(data, 'clamp', false);
    let fileBuffer; const warnings = [];
    if (p.format === 'r32' || p.format === 'graw') fileBuffer = hmEncodeR32(data);
    else if (p.format === 'r16') fileBuffer = hmEncodeR16(data, p.little);
    else if (p.format === 'pfm') fileBuffer = hmEncodePfm(data, p.width, p.height, p.scale, p.little);
    else if (p.format === 'png16') fileBuffer = await hmEncodePng(data, p.width, p.height, 16);
    else if (p.format === 'png8') { fileBuffer = await hmEncodePng(data, p.width, p.height, 8); warnings.push('PNG de 8 bits: útil para previews/masks, produce banding en terreno real.'); }
    else throw new Error('Formato de salida desconocido: ' + p.format);
    return { fileBuffer: fileBuffer, bytes: fileBuffer.byteLength, warnings: warnings, _transfer: [fileBuffer] };
  }
  if (cmd === 'demo') { const data = hmGenerateDemo(p.size, p.seed); return { data: data, width: p.size, height: p.size, stats: hmAnalyze(data), _transfer: [data.buffer] }; }
  throw new Error('Comando desconocido: ' + cmd);
}