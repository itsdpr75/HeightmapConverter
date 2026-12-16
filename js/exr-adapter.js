/* Heightmap Converter · adaptador de canales EXR para Three.js
   EXRLoader solo entiende canales Y (gris), YCbCr o R/G/B/A. Este módulo inspecciona
   la cabecera de un EXR scanline de una sola parte y, si hace falta, renombra el canal
   elegido a "Y" reescribiendo la cabecera y ajustando la tabla de offsets.
   Los datos del raster no se tocan. */

const HM_EXR_MAGIC = 20000630;
// líneas por bloque según el código de compresión (scanline)
const HM_EXR_LINES_PER_BLOCK = { 0: 1, 1: 1, 2: 1, 3: 16, 4: 32, 5: 16, 6: 32, 7: 32, 8: 32, 9: 256 };

function hmExrReadString(u8, start, end) {
  let s = '';
  for (let i = start; i < end; i++) s += String.fromCharCode(u8[i]);
  return s;
}
function hmExrAsU8(input) {
  return input instanceof Uint8Array ? input : new Uint8Array(input);
}
function hmExrBuffer(u8) {
  if (u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength) return u8.buffer;
  return u8.slice().buffer;
}

/* Parsea la cabecera de la primera parte. Lanza errores descriptivos si el archivo
   no es un EXR legible. No interpreta la tabla de offsets si el layout es exótico. */
function hmExrInspect(input) {
  const u8 = hmExrAsU8(input);
  if (u8.length < 8) throw new Error('EXR: archivo demasiado pequeño (' + u8.length + ' bytes); no es un EXR válido.');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (dv.getUint32(0, true) !== HM_EXR_MAGIC) throw new Error('EXR: firma mágica incorrecta; no parece un archivo OpenEXR.');
  const versionField = dv.getUint32(4, true);
  const spec = {
    version: versionField & 0xff,
    singleTile: !!(versionField & 0x200),
    longNames: !!(versionField & 0x400),
    deep: !!(versionField & 0x800),
    multiPart: !!(versionField & 0x1000)
  };
  if (spec.version !== 2) throw new Error('EXR: versión de formato ' + spec.version + ' no soportada (se esperaba la 2).');
  let p = 8;
  const attrs = {};
  const channels = [];
  let dataWindow = null, compression = null;
  while (p < u8.length) {
    const nameStart = p;
    while (p < u8.length && u8[p] !== 0) p++;
    if (p >= u8.length) throw new Error('EXR: cabecera truncada (atributo sin terminar).');
    const name = hmExrReadString(u8, nameStart, p); p++;
    if (name === '') break;
    const typeStart = p;
    while (p < u8.length && u8[p] !== 0) p++;
    if (p >= u8.length) throw new Error('EXR: cabecera truncada en el atributo "' + name + '".');
    const type = hmExrReadString(u8, typeStart, p); p++;
    if (p + 4 > u8.length) throw new Error('EXR: cabecera truncada en el tamaño del atributo "' + name + '".');
    const size = dv.getInt32(p, true); p += 4;
    if (size < 0 || p + size > u8.length) throw new Error('EXR: atributo "' + name + '" corrupto (tamaño ' + size + ' fuera del archivo).');
    attrs[name] = { type, size, start: p };
    if (name === 'channels') {
      let q = p;
      const end = p + size;
      while (q < end) {
        const cnStart = q;
        while (q < end && u8[q] !== 0) q++;
        const cn = hmExrReadString(u8, cnStart, q); q++;
        if (cn === '') break;
        const dataStart = q;
        if (q + 16 > end) throw new Error('EXR: entrada de canal "' + cn + '" corrupta.');
        const pixelType = dv.getInt32(q, true); q += 4;
        q += 4; // pLinear + 3 bytes reservados
        const xSampling = dv.getInt32(q, true); q += 4;
        const ySampling = dv.getInt32(q, true); q += 4;
        if (pixelType < 0 || pixelType > 2) throw new Error('EXR: canal "' + cn + '" con tipo de píxel desconocido (' + pixelType + ').');
        if (!(xSampling > 0) || !(ySampling > 0)) throw new Error('EXR: canal "' + cn + '" con sampling inválido (' + xSampling + '×' + ySampling + ').');
        channels.push({ name: cn, pixelType, xSampling, ySampling, nameStart: cnStart, dataStart, entryEnd: q });
      }
    } else if (name === 'dataWindow' && size >= 16) {
      dataWindow = {
        xMin: dv.getInt32(p, true), yMin: dv.getInt32(p + 4, true),
        xMax: dv.getInt32(p + 8, true), yMax: dv.getInt32(p + 12, true)
      };
    } else if (name === 'compression' && size >= 1) {
      compression = u8[p];
    }
    p += size;
  }
  if (!dataWindow) throw new Error('EXR: falta el atributo dataWindow.');
  if (!channels.length) throw new Error('EXR: falta el atributo channels o está vacío.');
  if (compression === null) throw new Error('EXR: falta el atributo compression.');
  const width = dataWindow.xMax - dataWindow.xMin + 1;
  const height = dataWindow.yMax - dataWindow.yMin + 1;
  if (!(width > 0) || !(height > 0)) throw new Error('EXR: dataWindow inválido (' + width + '×' + height + ').');
  const linesPerBlock = HM_EXR_LINES_PER_BLOCK[compression];
  if (linesPerBlock === undefined) throw new Error('EXR: compresión desconocida (código ' + compression + ').');
  const simpleLayout = !spec.multiPart && !spec.deep && !spec.singleTile;
  return {
    width, height, dataWindow, compression, channels, spec, attrs,
    offsetTableStart: simpleLayout ? p : null,
    chunkCount: simpleLayout ? Math.ceil(height / linesPerBlock) : null
  };
}

/* Qué layout entiende EXRLoader sin tocar nada: 'rgb' | 'y' | 'other'. */
function hmExrLayout(info) {
  const names = info.channels.map((c) => c.name);
  if (names.indexOf('R') !== -1 && names.indexOf('G') !== -1 && names.indexOf('B') !== -1) return 'rgb';
  if (names.indexOf('Y') !== -1) return 'y';
  return 'other';
}

/* Convierte la textura que devuelve EXRLoader (filas en orden de textura, abajo→arriba)
   a un heightmap en orden de archivo (fila 0 = arriba), extrayendo el canal pedido.
   components = nº de componentes por píxel (4 RGBA, 2 RG, 1 R). */
function hmExrTextureToHeight(tex, channelMode, components) {
  const w = tex.width, h = tex.height;
  const src = tex.data;
  const comps = components || (src.length / (w * h));
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const srcRow = h - 1 - y; // EXRLoader entrega las filas ya invertidas
    for (let x = 0; x < w; x++) {
      const o = (srcRow * w + x) * comps;
      const r = src[o];
      const g = comps > 1 ? src[o + 1] : r;
      const b = comps > 2 ? src[o + 2] : r;
      out[y * w + x] = channelMode === 'r' ? r : channelMode === 'g' ? g : channelMode === 'b' ? b
        : channelMode === 'avg' ? (r + g + b) / 3 : 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
  }
  return out;
}

/* Devuelve { buffer, renamed, info }: el EXR listo para EXRLoader.
   Si el layout ya es compatible devuelve los bytes originales sin tocar. */
function hmExrAdaptForThree(input, preferName) {
  const u8 = hmExrAsU8(input);
  const info = hmExrInspect(u8);
  // Si el layout ya es compatible con EXRLoader, no se toca nada (aunque sea multipart/tiled/deep).
  if (hmExrLayout(info) !== 'other') return { buffer: hmExrBuffer(u8), renamed: null, info };
  if (info.spec.multiPart) throw new Error('EXR: archivos multipart no soportados por el adaptador de canales (solo scanline de una parte).');
  if (info.spec.deep) throw new Error('EXR: archivos deep no soportados.');
  if (info.spec.singleTile) throw new Error('EXR: archivos tiled no soportados.');

  const names = info.channels.map((c) => c.name);
  let pick = null;
  if (preferName) pick = info.channels.find((c) => c.name === preferName) || null;
  if (!pick && info.channels.length === 1) pick = info.channels[0];
  if (!pick) throw new Error('EXR: no hay canal Y ni R/G/B. Canales disponibles: ' + names.join(', ') + '. Elige uno como canal de altura.');
  if (pick.xSampling !== 1 || pick.ySampling !== 1) throw new Error('EXR: el canal "' + pick.name + '" está submuestreado (' + pick.xSampling + '×' + pick.ySampling + ') y no puede interpretarse como altura.');

  // Reconstruye la chlist renombrando el canal elegido a "Y" (el resto queda igual).
  const chAttr = info.attrs.channels;
  const oldList = u8.subarray(chAttr.start, chAttr.start + chAttr.size);
  const newList = new Uint8Array(chAttr.size + (1 - pick.name.length));
  let q = 0;
  for (const c of info.channels) {
    const nm = c.name === pick.name ? 'Y' : c.name;
    for (let i = 0; i < nm.length; i++) newList[q++] = nm.charCodeAt(i);
    newList[q++] = 0;
    const entryTail = oldList.subarray(c.dataStart - chAttr.start, c.entryEnd - chAttr.start);
    newList.set(entryTail, q);
    q += entryTail.length;
  }
  newList[q++] = 0; // terminador de la chlist
  if (q !== newList.length) throw new Error('EXR: error interno al reconstruir la lista de canales.');

  const delta = newList.length - chAttr.size;
  const oldOffsetTable = info.offsetTableStart;
  const oldChunkStart = oldOffsetTable + info.chunkCount * 8;
  const newOffsetTable = oldOffsetTable + delta;
  const out = new Uint8Array(u8.length + delta);
  out.set(u8.subarray(0, chAttr.start), 0);
  out.set(newList, chAttr.start);
  out.set(u8.subarray(chAttr.start + chAttr.size, oldOffsetTable), chAttr.start + newList.length);
  const dvIn = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const dvOut = new DataView(out.buffer);
  dvOut.setInt32(chAttr.start - 4, newList.length, true);
  for (let i = 0; i < info.chunkCount; i++) {
    const off = dvIn.getBigUint64(oldOffsetTable + i * 8, true);
    dvOut.setBigUint64(newOffsetTable + i * 8, off + BigInt(delta), true);
  }
  out.set(u8.subarray(oldChunkStart), newOffsetTable + info.chunkCount * 8);
  return { buffer: out.buffer, renamed: { from: pick.name, to: 'Y' }, info };
}
