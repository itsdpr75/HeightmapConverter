/* Heightmap Converter · preview 3D del terreno (Three.js WebGPURenderer + TSL) */
/* ---------- (f) THREE.JS · WebGPURenderer + TSL (fallback WebGL2) ---------- */
const V = {
  THREE: null, TSL: null, ready: false, failed: false, renderer: null, scene: null, camera: null, controls: null,
  mesh: null, slab: null, geo: null, tex: null, u: null, key: null, rim: null, segs: 256, wire: false, running: false, ro: null
};
function setGpuBadge(state) {
  const b = $('badgeGpu'); const dot = b.querySelector('.dot'); const txt = b.querySelector('.btxt'); const b3 = $('badge3d');
  if (state === 'webgpu') { dot.className = 'dot dot-ok'; txt.textContent = 'WebGPU'; b3.textContent = 'WebGPU'; b3.className = 'mini-badge ok'; }
  else if (state === 'webgl') { dot.className = 'dot dot-info'; txt.textContent = 'WebGL2 · fallback'; b3.textContent = 'WebGL2'; b3.className = 'mini-badge info'; }
  else if (state === 'fail') { dot.className = 'dot dot-err'; txt.textContent = '3D no disponible'; b3.textContent = 'sin 3D'; b3.className = 'mini-badge err'; }
  else { dot.className = 'dot dot-warn'; txt.textContent = 'GPU…'; b3.textContent = '…'; b3.className = 'mini-badge'; }
  $('ftGpu').textContent = 'GPU: ' + txt.textContent;
}
function set3DOverlay(html) { const ov = $('ov3d'); if (!html) { ov.classList.add('hidden'); return; } ov.classList.remove('hidden'); $('ov3dMsg').innerHTML = html; }
async function init3D() {
  setGpuBadge('load');
  set3DOverlay('<i class="ph ph-spinner-gap spin"></i> Cargando Three.js r187 (WebGPU)…');
  try {
    const THREE = await import('three/webgpu');
    const TSL = await import('three/tsl');
    const OC = await import('three/addons/controls/OrbitControls.js');
    V.THREE = THREE; V.TSL = TSL;
    const wrap = $('wrap3d');
    const renderer = new THREE.WebGPURenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(Math.max(2, wrap.clientWidth), Math.max(2, wrap.clientHeight), false);
    await renderer.init();
    V.renderer = renderer;
    renderer.domElement.classList.add('cv3d-el');
    wrap.appendChild(renderer.domElement);
    const isGPU = !!(renderer.backend && renderer.backend.isWebGPUBackend);
    setGpuBadge(isGPU ? 'webgpu' : 'webgl');
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0721);
    scene.fog = new THREE.Fog(0x0b0721, 3.4, 8.5);
    const camera = new THREE.PerspectiveCamera(45, Math.max(2, wrap.clientWidth) / Math.max(2, wrap.clientHeight), 0.05, 60);
    camera.position.set(2.15, 1.55, 2.15);
    const controls = new OC.OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.22, 0);
    controls.enableDamping = true; controls.dampingFactor = 0.06;
    controls.minDistance = 1.1; controls.maxDistance = 9;
    controls.maxPolarAngle = Math.PI * 0.495;
    controls.autoRotate = $('tgRotate').checked && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    controls.autoRotateSpeed = parseFloat($('rotSpeed').value);
    const hemi = new THREE.HemisphereLight(0x9d8cff, 0x140a2e, 0.55);
    const key = new THREE.DirectionalLight(0xffeaf5, 2.4);
    const rim = new THREE.DirectionalLight(0x4f7dff, 1.5);
    rim.position.set(-2.4, 1.6, -2.2);
    const glow = new THREE.PointLight(0xff2ea6, 5, 12, 2);
    glow.position.set(0, 2.8, 0);
    scene.add(hemi); scene.add(key); scene.add(rim); scene.add(glow);
    V.key = key; V.rim = rim;
    updateKeyLight();
    const slab = new THREE.Mesh(new THREE.BoxGeometry(2.04, 0.06, 2.04), new THREE.MeshStandardNodeMaterial({ color: 0x171132, roughness: 0.92, metalness: 0.08 }));
    slab.position.y = -0.032;
    scene.add(slab); V.slab = slab;
    V.u = { height: TSL.uniform(0.45), mode: TSL.uniform(1), texel: TSL.uniform(new THREE.Vector2(1 / 1024, 1 / 1024)) };
    V.segs = parseInt($('meshRes').value, 10);
    rebuildGeometry();
    V.scene = scene; V.camera = camera; V.controls = controls;
    V.ready = true;
    if (S.data) rebuildTerrain();
    else set3DOverlay('<i class="ph ph-mountains"></i> Sin heightmap: carga un archivo o genera la demo.');
    V.ro = new ResizeObserver(() => { const w = wrap.clientWidth, h = wrap.clientHeight; if (w > 0 && h > 0 && V.ready) { V.renderer.setSize(w, h, false); V.camera.aspect = w / h; V.camera.updateProjectionMatrix(); } });
    V.ro.observe(wrap);
    startLoop();
    document.addEventListener('visibilitychange', () => { if (document.hidden) stopLoop(); else if (!$('body3d').classList.contains('collapsed')) startLoop(); });
  } catch (err) {
    V.failed = true; setGpuBadge('fail');
    set3DOverlay('<i class="ph ph-warning"></i> Preview 3D no disponible.<br><small>' + (err && err.message ? String(err.message).slice(0, 140) : 'No se pudo cargar Three.js desde el CDN.') + '</small><br><small>La conversión de heightmaps sigue funcionando con normalidad.</small>');
  }
}
function rebuildGeometry() {
  if (!V.THREE) return;
  const g = new V.THREE.PlaneGeometry(2, 2, V.segs, V.segs);
  g.rotateX(-Math.PI / 2);
  if (V.geo) V.geo.dispose();
  V.geo = g;
  if (V.mesh) V.mesh.geometry = g;
}
function rebuildTerrain() {
  if (!V.ready) return;
  if (!S.data) {
    if (V.mesh) { V.scene.remove(V.mesh); V.mesh.material.dispose(); V.mesh = null; }
    if (V.tex) { V.tex.dispose(); V.tex = null; }
    set3DOverlay('<i class="ph ph-mountains"></i> Sin heightmap: carga un archivo o genera la demo.');
    return;
  }
  set3DOverlay(null);
  const THREE = V.THREE, TSL = V.TSL;
  let w = S.meta.width, h = S.meta.height;
  let src = S.data;
  const cap = 2048;
  if (Math.max(w, h) > cap) {
    const f = cap / Math.max(w, h);
    const nw = Math.max(1, Math.round(w * f)), nh = Math.max(1, Math.round(h * f));
    const ds = new Float32Array(nw * nh);
    for (let y = 0; y < nh; y++) { const sy = Math.min(h - 1, Math.floor(y * h / nh)); for (let x = 0; x < nw; x++) { const sx = Math.min(w - 1, Math.floor(x * w / nw)); ds[y * nw + x] = src[sy * w + sx]; } }
    src = ds; w = nw; h = nh;
  }
  const flipped = new Float32Array(w * h);
  for (let y = 0; y < h; y++) flipped.set(src.subarray(y * w, (y + 1) * w), (h - 1 - y) * w);
  const tex = new THREE.DataTexture(flipped, w, h, THREE.RedFormat, THREE.FloatType);
  let filter = THREE.LinearFilter;
  try {
    const b = V.renderer.backend;
    if (b && b.isWebGPUBackend) { if (b.device && b.device.features && !b.device.features.has('float32-filterable')) filter = THREE.NearestFilter; }
    else if (b && b.gl && !b.gl.getExtension('OES_texture_float_linear')) filter = THREE.NearestFilter;
  } catch (e) {}
  tex.magFilter = filter; tex.minFilter = filter;
  tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.NoColorSpace; tex.generateMipmaps = false; tex.needsUpdate = true;
  V.u.texel.value.set(1 / w, 1 / h);
  const texture = TSL.texture, uv = TSL.uv, positionLocal = TSL.positionLocal;
  const vec3 = TSL.vec3, vec2 = TSL.vec2, mix = TSL.mix, smoothstep = TSL.smoothstep;
  const uvN = uv();
  const hC = texture(tex, uvN).r;
  const hL = texture(tex, uvN.sub(vec2(V.u.texel.x, 0))).r;
  const hR = texture(tex, uvN.add(vec2(V.u.texel.x, 0))).r;
  const hD = texture(tex, uvN.sub(vec2(0, V.u.texel.y))).r;
  const hU = texture(tex, uvN.add(vec2(0, V.u.texel.y))).r;
  const kx = V.u.height.div(V.u.texel.x.mul(4));
  const kz = V.u.height.div(V.u.texel.y.mul(4));
  const nObj = vec3(hL.sub(hR).mul(kx), 1, hU.sub(hD).mul(kz)).normalize();
  const mat = new THREE.MeshStandardNodeMaterial();
  mat.positionNode = positionLocal.add(vec3(0, hC.mul(V.u.height), 0));
  mat.normalNode = TSL.transformNormalToView(nObj);
  const c0 = vec3(0.055, 0.02, 0.16), c1 = vec3(0.85, 0.10, 0.58), c2 = vec3(0.72, 0.55, 1.0), c3 = vec3(1, 1, 1);
  let ramp = mix(c0, c1, smoothstep(0.0, 0.42, hC));
  ramp = mix(ramp, c2, smoothstep(0.42, 0.74, hC));
  ramp = mix(ramp, c3, smoothstep(0.74, 1.0, hC));
  mat.colorNode = mix(vec3(0.70, 0.66, 0.80), ramp, V.u.mode);
  mat.roughness = 0.86; mat.metalness = 0.04; mat.wireframe = V.wire; mat.side = THREE.DoubleSide;
  if (V.mesh) { V.scene.remove(V.mesh); V.mesh.material.dispose(); }
  if (V.tex) V.tex.dispose();
  V.tex = tex;
  const mesh = new THREE.Mesh(V.geo, mat);
  const aspect = S.meta.width / S.meta.height;
  mesh.scale.set(aspect >= 1 ? 1 : aspect, 1, aspect >= 1 ? 1 / aspect : 1);
  V.slab.scale.set(mesh.scale.x, 1, mesh.scale.z);
  V.scene.add(mesh); V.mesh = mesh;
}
function startLoop() { if (!V.ready || V.running) return; V.running = true; V.renderer.setAnimationLoop(() => { V.controls.update(); V.renderer.render(V.scene, V.camera); }); }
function stopLoop() { if (!V.ready || !V.running) return; V.running = false; V.renderer.setAnimationLoop(null); }
function updateKeyLight() {
  if (!V.key) return;
  const a = parseFloat($('lightAng').value) * Math.PI / 180;
  const k = parseFloat($('lightInt').value);
  V.key.position.set(Math.cos(a) * 3, 2.2, Math.sin(a) * 3);
  V.key.intensity = 2.4 * k; V.rim.intensity = 1.5 * k;
  $('lightAngVal').textContent = Math.round(parseFloat($('lightAng').value)) + '°';
  $('lightIntVal').textContent = k.toFixed(2) + '×';
}