// ============================================================================
// MENINO LANCHE — cliente completo (Three.js + Socket.IO), tela VERTICAL:
// streamer de máscara em facecam grande em cima (1/3), jogo embaixo (2/3).
// O Ortiz pula de plataforma flutuante em plataforma colhendo lanches e
// engordando até virar o Gordão (130 kg); aí a plataforma quebra, ele cai
// de bunda e a rodada recomeça magrinho. O Ortiz NÃO fala (sem voz, sem
// balão): quem conversa com o chat é só o streamer, e só por voz.
//
// Parâmetros da URL:
//   ?user=@arroba   live do TikTok que o servidor deve ouvir
//   ?auto=1         começa sem clique (para o TikTok LIVE Studio)
//   ?teste=1        mostra o painel de teste (sem isso ele NUNCA aparece)
//   ?voz=<id>       id de voz Fish repassado ao servidor no 'iniciar'
//   ?volume=0..1    volume geral (áudio do servidor, TTS e sons sintetizados)
//
// Modelos 3D: os .glb da biblioteca vão EMBUTIDOS como texto base64 em
// public/modelos/*.b64 (a ferramenta de push do GitHub só aceita texto);
// o cliente baixa, decodifica e faz GLTFLoader.parse — ver carregaGLB64.
// Ortiz (lutador mascarado roxo do Mixamo, já nasce gordão) é o
// personagem; pecinhas são o fallback se algo falhar. Animações em
// public/modelos/anim/*.b64 (esqueleto mixamorig* nativo: corrida
// bêbada, pulo mutante e pulo de escudo vieram com ele; os outros
// clipes da biblioteca também são Mixamo e tocam direto). Para trocar
// um modelo: tools/empacota-modelos.mjs (ver README).
// Engordar: deformação no shader do próprio modelo (barriga para a
// frente, tronco/quadril/coxas/braços/bochechas alargando no espaço de
// bind, antes do skinning) + leve abertura de ombros/quadril nos ossos.
// Em 40 kg ele é o "magrinho dele"; em 130 kg, uma bola roxa. A cor
// dos detalhes roxos (máscara/cinto/cueca) muda por fase no shader.
//
// Protocolo Socket.IO: cliente emite 'iniciar'/'tocou'/'cenaFim'/'comeu'/
// 'teste*'; recebe 'status'/'papel'/'estado'/'peso'/'cena'/'fala'/'social'.
// Só a tela com papel.voz toca áudio, emite tocou/cenaFim e conta o lanche
// do piloto ('comeu').
// ============================================================================
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { CENAS, PESO_INICIAL, PESO_META, FASES_PESO, faseDoPeso } from '../presentes-mapa.js';

// ---------------------------------------------------------------- parâmetros
const qs = new URLSearchParams(location.search);
const PARAM = {
  usuario: (qs.get('user') || '').replace(/^@/, '').trim(),
  auto: qs.get('auto') === '1',
  teste: qs.get('teste') === '1',
  voz: qs.get('voz') || '',
  // só para validar visual (prints): ?kg=80&foto=1|pulo|comendo congela
  // a pose/peso sem conectar no servidor; sem esses parâmetros, nada muda
  kg: (() => { const v = parseFloat(qs.get('kg') ?? ''); return Number.isFinite(v) ? Math.max(PESO_INICIAL, Math.min(PESO_META, v)) : null; })(),
  foto: qs.get('foto') || '',
  item: qs.get('item') || '', // ?foto=comendo&item=burger|batata|refri (print)
  volume: (() => { const v = parseFloat(qs.get('volume') ?? '0.9'); return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : .9; })(),
};
// ordem do cardápio/teclas 1-6: Rosa, Finger Heart, Tiny Dino, Slow Motion,
// Capivara, Chapéu e Bigode (o lanche surpresa não entra no cardápio)
const ORDEM_CENAS = ['gigante', 'chuva', 'trampolim', 'salada', 'combo', 'rei'];
const CENAS_ORD = ORDEM_CENAS.map((chave) => ({ chave, ...CENAS[chave] }));
const DUR_CENA = { gigante: 6, chuva: 7, trampolim: 7, salada: 6.5, combo: 8, rei: 9, lanche: 5 };
// ritmo geral ~1,6x mais rápido (pedido do Messias): pulo/esperas do
// piloto encurtados na fonte, relógio das cenas 1,35x (chip continua
// legível) e festa 1,25x; engordar ainda pesa, mas não arrasta
const RITMO_CENA = 1.35, RITMO_FESTA = 1.25;

// ---------------------------------------------------------------- utilidades
const rnd = (a, b) => a + Math.random() * (b - a);
const sorteia = (arr) => arr[Math.floor(Math.random() * arr.length)];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, k) => a + (b - a) * k;
const M = (c, extra = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: .85, flatShading: true, ...extra });
function caixa(w, h, d, cor, x = 0, y = 0, z = 0, mat = null) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat || M(cor));
  m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; return m;
}
function bola(r, cor, x = 0, y = 0, z = 0, extra) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, 18, 14), M(cor, extra));
  m.position.set(x, y, z); m.castShadow = true; return m;
}
function cil(r1, r2, h, cor, x = 0, y = 0, z = 0, seg = 16, mat = null) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r1, r2, h, seg), mat || M(cor));
  m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; return m;
}
// contorno escuro (casca BackSide) para destacar lanches/personagem
const MAT_CONTORNO = new THREE.MeshBasicMaterial({ color: 0x2b1608, side: THREE.BackSide });
function contorna(grupo, escala = 1.07) {
  const alvos = [];
  grupo.traverse((o) => { if (o.isMesh && o.material !== MAT_CONTORNO) alvos.push(o); });
  for (const o of alvos) {
    const casca = new THREE.Mesh(o.geometry, MAT_CONTORNO);
    casca.scale.copy(o.scale).multiplyScalar(escala);
    casca.position.copy(o.position); casca.rotation.copy(o.rotation);
    o.parent.add(casca);
  }
  return grupo;
}
function texCanvas(w, h, desenha, repX = 1, repY = 1) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  desenha(cv.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repX, repY);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
const ruidoTex = (base, manchas, n = 900) => (g, w, h) => {
  g.fillStyle = base; g.fillRect(0, 0, w, h);
  for (let i = 0; i < n; i++) {
    g.fillStyle = sorteia(manchas); g.globalAlpha = rnd(.05, .22);
    g.fillRect(rnd(0, w), rnd(0, h), rnd(2, 9), rnd(2, 9));
  }
  g.globalAlpha = 1;
};

// ---------------------------------------------------------------- renderer
const container = document.getElementById('cena');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
container.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xa8d4f0, 30, 85);
const camera = new THREE.PerspectiveCamera(50, .75, .1, 300);
camera.userData.dist = 7.1;
camera.userData.distAlvo = 7.1;
function redimensiona() {
  const w = container.clientWidth || innerWidth, h = container.clientHeight || innerHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  // largura visível alvo ~6,0 unid.: o menino (2,05 unid.) é o herói,
  // com ~1/3 da altura da área do jogo; ilha atual e a próxima com o
  // hambúrguer continuam no quadro (área do jogo ~0,84 de aspecto)
  camera.userData.distAlvo = Math.min(8.6, Math.max(6.3,
    6.15 / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect)));
  camera.updateProjectionMatrix();
}
addEventListener('resize', redimensiona);
scene.add(new THREE.HemisphereLight(0xdff0ff, 0x8a7a5a, 1.05));
const solLuz = new THREE.DirectionalLight(0xfff2d8, 2.4);
solLuz.castShadow = true;
solLuz.shadow.mapSize.set(2048, 2048);
solLuz.shadow.camera.left = -14; solLuz.shadow.camera.right = 14;
solLuz.shadow.camera.top = 14; solLuz.shadow.camera.bottom = -14;
solLuz.shadow.camera.far = 70; solLuz.shadow.bias = -0.0006;
scene.add(solLuz); scene.add(solLuz.target);

// céu em gradiente (shader) + sol + nuvens fofas + passarinhos + pólen
const ceu = new THREE.Mesh(new THREE.SphereGeometry(140, 24, 16), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { topo: { value: new THREE.Color('#3d8fd1') }, meio: { value: new THREE.Color('#87c5e8') }, baixo: { value: new THREE.Color('#dff3ff') } },
  vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `varying vec3 vP; uniform vec3 topo; uniform vec3 meio; uniform vec3 baixo;
    void main(){ float h = normalize(vP).y;
      vec3 c = h > 0.18 ? mix(meio, topo, smoothstep(0.18, 0.75, h)) : mix(baixo, meio, smoothstep(-0.12, 0.18, h));
      gl_FragColor = vec4(c, 1.0); }`,
}));
scene.add(ceu);
const solMesh = new THREE.Group();
{
  const disco = new THREE.Mesh(new THREE.CircleGeometry(2.1, 32),
    new THREE.MeshBasicMaterial({ color: 0xffe9a8, fog: false }));
  const brilho = new THREE.Mesh(new THREE.CircleGeometry(3.4, 32),
    new THREE.MeshBasicMaterial({ color: 0xfff3c4, transparent: true, opacity: .35, fog: false }));
  brilho.position.z = -.1;
  solMesh.add(brilho, disco);
  solMesh.position.set(-16, 13, -55);
  scene.add(solMesh);
}
const nuvens = [];
function nuvem() {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({ color: 0xf4faff, transparent: true, opacity: .92 });
  const n = 4 + Math.floor(Math.random() * 3);
  for (let i = 0; i < n; i++) {
    const b = new THREE.Mesh(new THREE.SphereGeometry(rnd(.55, 1.05), 14, 10), mat);
    b.position.set(i * rnd(.9, 1.3) - n * .55, rnd(-.25, .3), rnd(-.4, .4));
    b.scale.y = .62;
    g.add(b);
  }
  g.position.set(rnd(-32, 32), rnd(6.5, 12), rnd(-34, -22));
  g.userData.vel = rnd(.12, .35);
  scene.add(g); nuvens.push(g);
  return g;
}
for (let i = 0; i < 16; i++) nuvem();
// nuvenzinhas baixas perto das plataformas (profundidade)
for (let i = 0; i < 7; i++) {
  const g = nuvem();
  g.position.set(rnd(-25, 25), rnd(-5.5, -3.4), rnd(-20, -14));
  g.scale.setScalar(rnd(.8, 1.25));
}
const passarinhos = [];
for (let i = 0; i < 6; i++) {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({ color: 0x2b3a55, side: THREE.DoubleSide });
  const asaGeo = new THREE.PlaneGeometry(.55, .2);
  const ae = new THREE.Mesh(asaGeo, mat); ae.position.x = -.27;
  const ad = new THREE.Mesh(asaGeo, mat); ad.position.x = .27;
  const pe = new THREE.Group(); pe.add(ae);
  const pd = new THREE.Group(); pd.add(ad);
  g.add(pe, pd);
  g.position.set(rnd(-20, 20), rnd(4.5, 8), rnd(-16, -8));
  g.userData = { pe, pd, vel: rnd(1.1, 1.9), fase: rnd(0, 9) };
  scene.add(g); passarinhos.push(g);
}
// pólen/brilho flutuante
const polen = (() => {
  const n = 220, pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    pos[i * 3] = rnd(-14, 14); pos[i * 3 + 1] = rnd(-2, 7); pos[i * 3 + 2] = rnd(-7, 4);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const pts = new THREE.Points(geo, new THREE.PointsMaterial({
    color: 0xfff3c4, size: .09, transparent: true, opacity: .75, depthWrite: false,
  }));
  scene.add(pts);
  return pts;
})();

// ---------------------------------------------------------------- lanches de pecinhas
// texturas procedurais do hambúrguer-herói (pão tostado + carne grelhada)
const texPao = texCanvas(256, 256, (g, w, h) => {
  const grad = g.createRadialGradient(w / 2, h / 2, 20, w / 2, h / 2, w / 2);
  grad.addColorStop(0, '#f7b955'); grad.addColorStop(.65, '#eda03a'); grad.addColorStop(1, '#c97a24');
  g.fillStyle = grad; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 700; i++) {
    g.fillStyle = sorteia(['#ffcf7d', '#d98a2e', '#b96a1c', '#ffe0a3']);
    g.globalAlpha = rnd(.05, .2);
    g.beginPath(); g.arc(rnd(0, w), rnd(0, h), rnd(2, 9), 0, 7); g.fill();
  }
  g.globalAlpha = 1;
});
const texCarne = texCanvas(256, 256, ruidoTex('#7a3f1d', ['#5a2c12', '#96603a', '#3f1f0c', '#a8743f'], 2200), 2, 1);
const MAT_PAO = new THREE.MeshPhysicalMaterial({
  map: texPao, roughness: .32, clearcoat: .65, clearcoatRoughness: .35, flatShading: false,
});
const MAT_CARNE = new THREE.MeshStandardMaterial({
  map: texCarne, bumpMap: texCarne, bumpScale: .6, roughness: .95, flatShading: false,
});
const MAT_QUEIJO = new THREE.MeshPhysicalMaterial({
  color: 0xffb81e, roughness: .28, clearcoat: .5, clearcoatRoughness: .3, flatShading: false,
});
const MAT_ALFACE = new THREE.MeshStandardMaterial({
  color: 0x69c93e, roughness: .55, flatShading: false, side: THREE.DoubleSide,
});
const texBrilho = texCanvas(128, 128, (g, w, h) => {
  const grad = g.createRadialGradient(w / 2, h / 2, 4, w / 2, h / 2, w / 2);
  grad.addColorStop(0, 'rgba(255,214,107,.85)');
  grad.addColorStop(.45, 'rgba(255,190,60,.32)');
  grad.addColorStop(1, 'rgba(255,190,60,0)');
  g.fillStyle = grad; g.fillRect(0, 0, w, h);
});
function hamburguer(s = 1) {
  const g = new THREE.Group();
  // pão de baixo dourado
  const base = new THREE.Mesh(new THREE.CylinderGeometry(.35, .3, .14, 26), MAT_PAO);
  base.position.y = .07; base.castShadow = true; g.add(base);
  const baseTopo = bola(.34, 0xffe0a3, 0, .14, 0); baseTopo.scale.y = .32; g.add(baseTopo);
  // carne grossa texturizada com borda irregular
  const carne = new THREE.Mesh(new THREE.CylinderGeometry(.385, .375, .16, 26), MAT_CARNE);
  carne.position.y = .22; carne.castShadow = true; g.add(carne);
  for (let i = 0; i < 9; i++) {
    const a = i / 9 * Math.PI * 2 + rnd(-.1, .1);
    const naco = bola(rnd(.05, .075), 0x6e3a1a, Math.cos(a) * .38, .2 + rnd(-.03, .03), Math.sin(a) * .38);
    naco.material = MAT_CARNE; g.add(naco);
  }
  // queijo derretendo: placa quadrada girada + escorridos compridos
  const placa = caixa(.74, .045, .74, 0xffb81e, 0, .315, 0, MAT_QUEIJO);
  placa.rotation.y = Math.PI / 4; g.add(placa);
  for (let i = 0; i < 8; i++) {
    const a = i / 8 * Math.PI * 2 + .39;
    const compr = rnd(.1, .24);
    const escorrido = bola(.062, 0xffb81e, Math.cos(a) * .4, .3 - compr / 2, Math.sin(a) * .4);
    escorrido.material = MAT_QUEIJO;
    escorrido.scale.set(.85, compr / .062 * .62, .85);
    g.add(escorrido);
    const ponta = bola(.045, 0xffc94d, Math.cos(a) * .4, .3 - compr, Math.sin(a) * .4);
    ponta.material = MAT_QUEIJO; g.add(ponta);
  }
  // tomate com brilho
  const tomate = new THREE.Mesh(new THREE.CylinderGeometry(.33, .33, .065, 26),
    new THREE.MeshPhysicalMaterial({ color: 0xe23b2e, roughness: .25, clearcoat: .7, clearcoatRoughness: .25 }));
  tomate.position.y = .365; tomate.castShadow = true; g.add(tomate);
  const tomateCentro = cil(.2, .2, .07, 0xf0604a, 0, .368, 0, 20); g.add(tomateCentro);
  // alface ondulada: saia com ondulação (cilindro deformado) + folhas na borda
  const saiaGeo = new THREE.CylinderGeometry(.42, .47, .13, 72, 1, true);
  {
    const pos = saiaGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i), y = pos.getY(i);
      const a = Math.atan2(z, x);
      const onda = Math.sin(a * 9) * .045 + Math.cos(a * 5) * .02;
      const r = Math.hypot(x, z) + onda;
      pos.setX(i, Math.cos(a) * r);
      pos.setZ(i, Math.sin(a) * r);
      pos.setY(i, y + Math.sin(a * 9 + 1.2) * .028 * (y < 0 ? 1 : .3));
    }
    saiaGeo.computeVertexNormals();
  }
  const saia = new THREE.Mesh(saiaGeo, MAT_ALFACE);
  saia.position.y = .42; saia.castShadow = true; g.add(saia);
  for (let i = 0; i < 12; i++) {
    const a = i / 12 * Math.PI * 2;
    const folha = bola(.105, i % 2 ? 0x7be04a : 0x58b83e, Math.cos(a) * .41, .45 + Math.sin(a * 3) * .025, Math.sin(a) * .41);
    folha.material = MAT_ALFACE;
    folha.scale.set(1.3, .4, 1.3);
    folha.rotation.y = -a;
    g.add(folha);
  }
  // pão de cima: cúpula dourada brilhante
  const topo = new THREE.Mesh(new THREE.SphereGeometry(.37, 30, 20), MAT_PAO);
  topo.position.y = .46; topo.scale.y = .78; topo.castShadow = true; g.add(topo);
  const topoBase = cil(.36, .365, .07, 0xf7b955, 0, .45, 0, 26, MAT_PAO); g.add(topoBase);
  // gergelim 3D espalhado na cúpula
  const MAT_GERGELIM = new THREE.MeshStandardMaterial({ color: 0xfff0c4, roughness: .45 });
  for (let i = 0; i < 26; i++) {
    const a = rnd(0, Math.PI * 2), r = Math.sqrt(Math.random()) * .3;
    const y = .46 + Math.sqrt(Math.max(0, .37 * .37 - r * r)) * .78;
    const ses = bola(.03, 0xfff0c4, Math.cos(a) * r, y + .004, Math.sin(a) * r);
    ses.material = MAT_GERGELIM;
    ses.scale.set(.75, .42, 1.45);
    ses.rotation.set(rnd(-.5, .5), rnd(0, Math.PI), rnd(-.5, .5));
    g.add(ses);
  }
  contorna(g, 1.055);
  // glow dourado + partículas brilhantes ao redor
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: texBrilho, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: .8,
  }));
  glow.scale.set(1.85, 1.85, 1);
  glow.position.y = .42;
  g.add(glow);
  const nBrilhos = 22, posB = new Float32Array(nBrilhos * 3);
  for (let i = 0; i < nBrilhos; i++) {
    const a = rnd(0, Math.PI * 2), r = rnd(.5, .78);
    posB[i * 3] = Math.cos(a) * r;
    posB[i * 3 + 1] = rnd(.05, .85);
    posB[i * 3 + 2] = Math.sin(a) * r;
  }
  const geoB = new THREE.BufferGeometry();
  geoB.setAttribute('position', new THREE.BufferAttribute(posB, 3));
  const brilhos = new THREE.Points(geoB, new THREE.PointsMaterial({
    color: 0xffd66b, size: .055, transparent: true, opacity: .95, depthWrite: false,
    blending: THREE.AdditiveBlending,
  }));
  g.add(brilhos);
  g.userData.brilhos = brilhos;
  g.scale.setScalar(s);
  return g;
}
function batataFrita(s = 1) {
  const g = new THREE.Group();
  const caixaM = caixa(.42, .4, .3, 0xe62117, 0, .2, 0); g.add(caixaM);
  const faixa = caixa(.44, .1, .32, 0xffffff, 0, .3, 0); g.add(faixa);
  for (let i = 0; i < 9; i++) {
    const palito = caixa(.07, rnd(.42, .62), .07, i % 2 ? 0xffd66b : 0xf7b733,
      rnd(-.15, .15), .52, rnd(-.09, .09));
    palito.rotation.z = rnd(-.22, .22); palito.rotation.x = rnd(-.15, .15);
    g.add(palito);
  }
  g.scale.setScalar(s);
  return contorna(g, 1.07);
}
function refrigerante(s = 1) {
  const g = new THREE.Group();
  const copo = cil(.2, .15, .52, 0xffffff, 0, .26, 0, 18); g.add(copo);
  const faixa = cil(.205, .19, .2, 0x37c3ff, 0, .3, 0, 18); g.add(faixa);
  const tampa = cil(.21, .21, .05, 0xe62117, 0, .545, 0, 18); g.add(tampa);
  const canudo = cil(.032, .032, .42, 0xe62117, .07, .72, 0, 8);
  canudo.rotation.z = -.28; g.add(canudo);
  g.scale.setScalar(s);
  return contorna(g, 1.07);
}
function saladaGigante(s = 1) {
  const g = new THREE.Group();
  const tigela = cil(.95, .55, .55, 0x2bb3c0, 0, .28, 0, 22); g.add(tigela);
  const borda = new THREE.Mesh(new THREE.TorusGeometry(.95, .09, 10, 26), M(0x1e8a94));
  borda.rotation.x = Math.PI / 2; borda.position.y = .56; borda.castShadow = true; g.add(borda);
  for (let i = 0; i < 16; i++) {
    const a = rnd(0, Math.PI * 2), r = rnd(0, .72);
    const folha = bola(rnd(.2, .34), sorteia([0x7be04a, 0x5cb83a, 0xa7e07a]),
      Math.cos(a) * r, .62 + rnd(0, .22), Math.sin(a) * r);
    folha.scale.y = .6; g.add(folha);
  }
  for (let i = 0; i < 5; i++) g.add(bola(.13, 0xe23b2e, rnd(-.6, .6), .78, rnd(-.6, .6)));
  for (let i = 0; i < 4; i++) {
    const cenoura = cil(.02, .07, .5, 0xf97316, rnd(-.6, .6), .85, rnd(-.6, .6), 8);
    cenoura.rotation.z = rnd(-.7, .7); g.add(cenoura);
  }
  // carinha assustadora engraçada na tigela
  const olhoE = bola(.09, 0xffffff, -.3, .34, .82); const olhoD = bola(.09, 0xffffff, .3, .34, .82);
  const pupE = bola(.04, 0x1b1e2a, -.3, .34, .9); const pupD = bola(.04, 0x1b1e2a, .3, .34, .9);
  g.add(olhoE, olhoD, pupE, pupD);
  g.scale.setScalar(s);
  return contorna(g, 1.05);
}
function trampolim() {
  const g = new THREE.Group();
  const aro = new THREE.Mesh(new THREE.TorusGeometry(.85, .11, 10, 28), M(0xe62117));
  aro.rotation.x = Math.PI / 2; aro.position.y = .42; aro.castShadow = true; g.add(aro);
  const lona = cil(.82, .82, .06, 0x2b3350, 0, .4, 0, 28); g.add(lona);
  const centro = cil(.34, .34, .075, 0xffd66b, 0, .405, 0, 22); g.add(centro);
  for (let i = 0; i < 4; i++) {
    const a = i / 4 * Math.PI * 2 + .4;
    const pe = cil(.05, .05, .42, 0x8a93a6, Math.cos(a) * .72, .2, Math.sin(a) * .72, 8);
    pe.rotation.z = Math.cos(a) * .18; pe.rotation.x = -Math.sin(a) * .18; g.add(pe);
  }
  g.userData.lona = lona;
  return g;
}
function mesaCombo() {
  const g = new THREE.Group();
  const tampo = caixa(2.3, .12, 1.15, 0xffffff, 0, .78, 0); g.add(tampo);
  const toalha = caixa(2.36, .3, 1.2, 0xe62117, 0, .66, 0); g.add(toalha);
  for (const [x, z] of [[-1, -.45], [1, -.45], [-1, .45], [1, .45]]) {
    g.add(cil(.05, .05, .78, 0x8a4b21, x, .39, z, 8));
  }
  const itens = [];
  const posicoes = [[-.85, 0], [-.3, .18], [.28, -.15], [.85, .05], [0, -.3]];
  posicoes.forEach(([x, z], i) => {
    const item = i % 3 === 0 ? hamburguer(1.05) : i % 3 === 1 ? batataFrita(1.05) : refrigerante(1.05);
    item.position.set(x, .84, z);
    g.add(item); itens.push(item);
  });
  g.userData.itens = itens;
  return g;
}

// ---------------------------------------------------------------- plataformas-ilhas
const texGrama = texCanvas(256, 256, ruidoTex('#58b83e', ['#7be04a', '#3f9430', '#a7e07a', '#2f7d24'], 1400), 3, 3);
const texTerra = texCanvas(256, 256, ruidoTex('#8a5a33', ['#6e4423', '#a8743f', '#5a3a1e', '#c08a4e'], 1100), 2, 2);
const MAT_GRAMA = new THREE.MeshStandardMaterial({ map: texGrama, roughness: .95, flatShading: true });
const MAT_TERRA = new THREE.MeshStandardMaterial({ map: texTerra, roughness: 1, flatShading: true });
const arvoresPecinhas = []; // para trocar por arvore.glb se existir
function arvorePecinha(s = 1) {
  const g = new THREE.Group();
  const tronco = cil(.11, .16, .95, 0x7a4a24, 0, .47, 0, 9); g.add(tronco);
  const cores = [0x3f9430, 0x58b83e, 0x7be04a];
  const copa1 = bola(.62, cores[0], 0, 1.3, 0);
  const copa2 = bola(.45, cores[1], .42, 1.05, .18);
  const copa3 = bola(.4, cores[2], -.4, 1.12, -.15);
  const copa4 = bola(.36, cores[1], .05, 1.68, -.05);
  g.add(copa1, copa2, copa3, copa4);
  for (let i = 0; i < 5; i++) { // frutinhas
    g.add(bola(.06, 0xe23b2e, rnd(-.55, .55), rnd(.95, 1.6), rnd(.3, .6)));
  }
  g.scale.setScalar(s);
  const pecas = new THREE.Group(); // embrulho p/ troca GLB
  pecas.add(g);
  const fora = new THREE.Group();
  fora.add(pecas);
  fora.userData.pecas = pecas;
  arvoresPecinhas.push(fora);
  return fora;
}
function decoracao() {
  const g = new THREE.Group();
  const tipo = Math.random();
  if (tipo < .34) {
    g.add(arvorePecinha(rnd(.4, .58)));
  } else if (tipo < .58) { // arbusto com flores
    for (let i = 0; i < 3; i++) g.add(bola(rnd(.24, .38), sorteia([0x58b83e, 0x3f9430, 0x7be04a]), rnd(-.3, .3), .24, rnd(-.2, .2)));
    for (let i = 0; i < 5; i++) g.add(bola(.055, sorteia([0xff8fab, 0xffd66b, 0xffffff]), rnd(-.45, .45), rnd(.35, .55), rnd(.15, .4)));
  } else if (tipo < .78) { // flores
    for (let i = 0; i < 6; i++) {
      const x = rnd(-.5, .5), z = rnd(-.35, .35);
      g.add(cil(.018, .018, .34, 0x3f9430, x, .17, z, 5));
      const cor = sorteia([0xff8fab, 0xffd66b, 0xb46bff, 0xff7b2e]);
      for (let p = 0; p < 5; p++) {
        const a = p / 5 * Math.PI * 2;
        g.add(bola(.05, cor, x + Math.cos(a) * .07, .36, z + Math.sin(a) * .07));
      }
      g.add(bola(.045, 0xfff3c4, x, .38, z));
    }
  } else if (tipo < .9) { // cogumelo
    g.add(cil(.09, .13, .3, 0xfff3e0, 0, .15, 0, 10));
    const chapeu = bola(.3, 0xe23b2e, 0, .34, 0); chapeu.scale.y = .62; g.add(chapeu);
    for (let i = 0; i < 4; i++) g.add(bola(.045, 0xffffff, rnd(-.2, .2), .46, rnd(-.15, .2)));
    const menor = cil(.05, .07, .18, 0xfff3e0, .34, .09, .12, 8); g.add(menor);
    const ch2 = bola(.16, 0xf97316, .34, .2, .12); ch2.scale.y = .62; g.add(ch2);
  } else { // pedra
    const pedra = bola(rnd(.28, .42), 0x9aa3b2, 0, .16, 0);
    pedra.scale.y = .65; pedra.rotation.y = rnd(0, 3); g.add(pedra);
  }
  return g;
}
const ESPACO = 3.4;
const plataformas = [];
function criaPlataforma(x) {
  const g = new THREE.Group();
  const raio = rnd(1.28, 1.58);
  const topo = new THREE.Mesh(new THREE.CylinderGeometry(raio, raio * .88, .42, 22), MAT_GRAMA);
  topo.position.y = -.21; topo.receiveShadow = true; topo.castShadow = true; g.add(topo);
  const borda = new THREE.Mesh(new THREE.TorusGeometry(raio * .97, .09, 8, 26), M(0x7be04a));
  borda.rotation.x = Math.PI / 2; borda.position.y = -.04; g.add(borda);
  const terra = new THREE.Mesh(new THREE.ConeGeometry(raio * .8, rnd(1.25, 1.75), 18), MAT_TERRA);
  terra.rotation.x = Math.PI; terra.position.y = -.42 - terra.geometry.parameters.height / 2 + .1;
  terra.castShadow = true; g.add(terra);
  const pedra = bola(.26, 0x8a93a6, rnd(-.5, .5), -1.15, rnd(-.3, .3));
  pedra.scale.y = 1.5; g.add(pedra);
  // decorações nas bordas (longe do centro onde ele pousa)
  const decor = new THREE.Group();
  const nDecor = 1 + Math.floor(Math.random() * 2);
  for (let i = 0; i < nDecor; i++) {
    const d = decoracao();
    const a = rnd(Math.PI * 1.08, Math.PI * 1.92); // arco de trás: nunca na frente dele
    d.position.set(Math.cos(a) * raio * .7, 0, Math.sin(a) * raio * .7 - .2);
    decor.add(d);
  }
  g.add(decor);
  // lanches possíveis (um visível por vez)
  const comidas = {
    burger: hamburguer(1.22), batata: batataFrita(1.12), refri: refrigerante(1.12),
  };
  for (const c of Object.values(comidas)) { c.visible = false; c.position.set(.35, .52, .32); g.add(c); }
  g.position.set(x, 0, 0);
  scene.add(g);
  const plat = {
    g, raio, comidas, comida: null, comidaKg: 0,
    baseY: 0, afunda: 0, afundaVel: 0, quebrada: 0, decor,
  };
  plataformas.push(plat);
  return plat;
}
function sorteiaComida(plat, forca = null) {
  for (const c of Object.values(plat.comidas)) c.visible = false;
  const r = Math.random();
  plat.comida = forca || (r < .52 ? 'burger' : r < .68 ? 'batata' : r < .79 ? 'refri' : null);
  plat.comidaKg = plat.comida === 'burger' ? .4 : plat.comida === 'batata' ? .2 : plat.comida === 'refri' ? .15 : 0;
  if (plat.comida) plat.comidas[plat.comida].visible = true;
}
let proxX = 0;
function posicionaPlataforma(plat, x) {
  plat.g.position.set(x, Math.sin(x * .32) * .55 + rnd(-.25, .45), rnd(-.55, .55));
  plat.baseY = plat.g.position.y;
  plat.afunda = 0; plat.afundaVel = 0; plat.quebrada = 0;
  plat.g.rotation.set(0, 0, 0); // sem girar: decoração fica atrás, comida na frente
  plat.g.scale.setScalar(1);
  plat.decor.visible = true;
  sorteiaComida(plat);
}
for (let i = 0; i < 14; i++) {
  const p = criaPlataforma(proxX);
  posicionaPlataforma(p, proxX);
  if (i === 0) { p.g.position.y = 0; p.baseY = 0; p.g.position.z = 0; sorteiaComida(p, null); p.comida = null; for (const c of Object.values(p.comidas)) c.visible = false; p.decor.visible = false; }
  if (i === 1) sorteiaComida(p, 'burger');
  proxX += ESPACO + rnd(-.3, .5);
}
const platPorX = () => [...plataformas].sort((a, b) => a.g.position.x - b.g.position.x);

// ---------------------------------------------------------------- partículas e textos flutuantes
const particulasAtivas = [];
function explosaoParticulas(pos, { n = 26, cor = 0xffffff, tam = .13, vel = 2.2, grav = -3.2, vida = .9, espalhaY = 1 } = {}) {
  const geo = new THREE.BufferGeometry();
  const p = new Float32Array(n * 3), v = [];
  for (let i = 0; i < n; i++) {
    p[i * 3] = pos.x; p[i * 3 + 1] = pos.y; p[i * 3 + 2] = pos.z;
    const a = rnd(0, Math.PI * 2), r = rnd(.2, 1) * vel;
    v.push([Math.cos(a) * r, rnd(.4, 1.3) * vel * espalhaY, Math.sin(a) * r * .7]);
  }
  geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
  const pts = new THREE.Points(geo, new THREE.PointsMaterial({
    color: cor, size: tam, transparent: true, opacity: .95, depthWrite: false,
  }));
  scene.add(pts);
  particulasAtivas.push({ pts, v, t: 0, vida, grav });
}
const textosFlutuantes = [];
function textoFlutuante(texto, pos, cor = '#16a34a') {
  const tex = texCanvas(384, 160, (g, w, h) => {
    g.font = '900 84px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.lineWidth = 16; g.strokeStyle = '#2b1608'; g.strokeText(texto, w / 2, h / 2);
    g.fillStyle = cor; g.fillText(texto, w / 2, h / 2);
  });
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  sp.scale.set(2.1, .88, 1);
  sp.position.copy(pos);
  scene.add(sp);
  textosFlutuantes.push({ sp, t: 0 });
}

// ---------------------------------------------------------------- o menino
// Estrutura: meninoG (posição no mundo) > corpoG (escala do peso/agachada)
// > glbRoot (modelo da biblioteca, engordando no shader) ou pecinhas.
// Cor dos detalhes roxos do Ortiz (máscara/cinto/cueca/botas) por fase:
// o roxo vai esquentando até virar rosa-choque na fase bola. O fallback
// de pecinhas usa a mesma cor na camiseta/shorts.
const PALETA_ROUPA = [
  { detalhe: '#7c3aed' }, // magrinho (para o padrão dele)
  { detalhe: '#9333ea' }, // barriguinha
  { detalhe: '#c026d3' }, // gordinho
  { detalhe: '#db2777' }, // gordão
  { detalhe: '#e11d78' }, // bola roxa/rosa
];
const meninoG = new THREE.Group();
const corpoG = new THREE.Group();
meninoG.add(corpoG);
scene.add(meninoG);
const menino = {
  pos: new THREE.Vector3(0, 0, 0), dirY: .55,
  estado: 'parado', tEstado: 0, espera: .6,
  de: new THREE.Vector3(), para: new THREE.Vector3(), durPulo: 1, alturaPulo: 1.6,
  platAtual: plataformas[0], platAlvo: null,
  comendo: 0, comendoTipo: 'burger', dancando: 0, caindo: 0,
  kgServidor: PESO_INICIAL, kgVisual: PESO_INICIAL, faseVisual: 0,
  ultimaCena: performance.now(), entediadoAte: 0, felizAte: 0,
};
meninoG.position.copy(menino.pos);

// --- pecinhas (fallback caprichado, articulado)
function meninoPecinhas() {
  const g = new THREE.Group();
  const pele = 0xf2c094;
  const quadril = new THREE.Group(); quadril.position.y = .92; g.add(quadril);
  const shorts = cil(.3, .34, .4, 0x1d4ed8, 0, -.08, 0, 16); quadril.add(shorts);
  const tronco = new THREE.Group(); tronco.position.y = .18; quadril.add(tronco);
  const peito = bola(.36, 0xff7a1a, 0, .3, 0); peito.scale.set(1, 1.18, .82); tronco.add(peito);
  const barriga = bola(.3, 0xff7a1a, 0, .02, .1); barriga.scale.set(1, .9, .9); tronco.add(barriga);
  const cabecaG = new THREE.Group(); cabecaG.position.y = .78; tronco.add(cabecaG);
  const cabeca = bola(.34, pele, 0, .22, 0); cabeca.scale.set(.94, 1.02, .96); cabecaG.add(cabeca);
  const cabelo = bola(.355, 0x5a3a1e, 0, .3, -.045); cabelo.scale.set(.98, .88, .98); cabecaG.add(cabelo);
  const franja = bola(.3, 0x5a3a1e, .05, .42, .14); franja.scale.set(1.05, .5, .8); cabecaG.add(franja);
  const olhoE = bola(.045, 0x1b1e2a, -.12, .24, .31); const olhoD = bola(.045, 0x1b1e2a, .12, .24, .31);
  const brilhoE = bola(.016, 0xffffff, -.105, .26, .345); const brilhoD = bola(.016, 0xffffff, .135, .26, .345);
  const bochechaE = bola(.085, 0xffa8a8, -.2, .1, .26); const bochechaD = bola(.085, 0xffa8a8, .2, .1, .26);
  bochechaE.scale.set(1, .75, .6); bochechaD.scale.set(1, .75, .6);
  const nariz = bola(.04, 0xe8a87c, 0, .16, .335);
  const boca = new THREE.Mesh(new THREE.TorusGeometry(.09, .022, 8, 18, Math.PI), M(0x8a3b2e));
  boca.position.set(0, .07, .31); boca.rotation.z = Math.PI; cabecaG.add(boca);
  cabecaG.add(olhoE, olhoD, brilhoE, brilhoD, bochechaE, bochechaD, nariz);
  function braco(lado) {
    const ombro = new THREE.Group(); ombro.position.set(.36 * lado, .52, 0); tronco.add(ombro);
    const manga = bola(.14, 0xff7a1a, .05 * lado, -.02, 0); ombro.add(manga);
    const ante = cil(.085, .075, .52, pele, .07 * lado, -.3, 0, 10); ombro.add(ante);
    const mao = bola(.095, pele, .08 * lado, -.6, 0); ombro.add(mao);
    ombro.rotation.z = .16 * lado;
    return ombro;
  }
  function perna(lado) {
    const quadrilP = new THREE.Group(); quadrilP.position.set(.16 * lado, -.24, 0); quadril.add(quadrilP);
    const coxa = cil(.13, .105, .42, pele, 0, -.2, 0, 10); quadrilP.add(coxa);
    const canela = cil(.09, .075, .4, pele, 0, -.58, 0, 10); quadrilP.add(canela);
    const tenis = caixa(.17, .11, .34, 0xe62117, 0, -.82, .07); quadrilP.add(tenis);
    const sola = caixa(.19, .05, .37, 0xffffff, 0, -.89, .07); quadrilP.add(sola);
    return quadrilP;
  }
  const partes = {
    quadril, tronco, cabecaG, peito, barriga, shorts, bochechaE, bochechaD,
    bracoE: braco(1), bracoD: braco(-1), pernaE: perna(1), pernaD: perna(-1),
    mangaE: null, mangaD: null,
  };
  partes.mangaE = partes.bracoE.children[0]; partes.mangaD = partes.bracoD.children[0];
  g.userData.partes = partes;
  return g;
}
const pecinhas = meninoPecinhas();
corpoG.add(pecinhas);

// Sem acessórios de pecinha sobre o GLB: camiseta/barriga/shorts em
// esferas por cima deformavam o tronco (o "blob verde" do print).
// Quem engorda é o próprio corpo, no shader — ver injetaEngordar.
// Único prop grudado nele: o lanche NA MÃO enquanto ele come — e é o
// item de verdade que ele coletou (antes era sempre um hambúrguer, e
// ainda de cabeça para baixo, mesmo pegando batata ou refri/leite).
// Cada variante é o mesmo modelo de pecinha dos coletáveis das ilhas,
// em escala de mão, centrado na origem para girar em pé junto ao rosto.
const lanchesMao = {
  burger: hamburguer(.5), batata: batataFrita(.55), refri: refrigerante(.5),
};
lanchesMao.burger.position.y = -.19;
lanchesMao.batata.position.y = -.24;
lanchesMao.refri.position.y = -.26;
const lancheMao = new THREE.Group();
for (const item of Object.values(lanchesMao)) { item.visible = false; lancheMao.add(item); }
lancheMao.visible = false;
// mostra na mão o item certo (burger|batata|refri; apelidos aceitos)
function mostraLancheMao(tipo) {
  const chave = tipo === 'hamburguer' ? 'burger'
    : tipo === 'leite' || tipo === 'copo' ? 'refri'
    : lanchesMao[tipo] ? tipo : 'burger';
  menino.comendoTipo = chave;
  for (const [nome, item] of Object.entries(lanchesMao)) item.visible = nome === chave;
}
// ele começa a comer um item: tipo certo na mão pelo tempo dado
function comeItem(tipo, segundos) {
  mostraLancheMao(tipo);
  menino.comendo = Math.max(menino.comendo, segundos);
}
// orientação do item na mão: EM PÉ no mundo, sempre. O osso da mão
// gira com a animação/overlay e a rotação fixa antiga (2.55 rad)
// deixava o lanche de cabeça para baixo; aqui a rotação local é
// recalculada a cada frame para compensar o osso, com uma leve
// inclinação de mastigada — nunca atravessa a máscara de ponta-cabeça.
const _qPai = new THREE.Quaternion(), _qAlvo = new THREE.Quaternion();
function orientaLancheMao(t) {
  if (!lancheMao.visible || !lancheMao.parent) return;
  lancheMao.parent.updateWorldMatrix(true, false);
  lancheMao.parent.getWorldQuaternion(_qPai);
  const mastiga = Math.sin(t * 15);
  _qAlvo.setFromEuler(_euler.set(-.12 + mastiga * .05, menino.dirY, mastiga * .04));
  lancheMao.quaternion.copy(_qPai.invert().multiply(_qAlvo));
}

// --- GLB do Ortiz + animações
const carregadorGLB = new GLTFLoader();
// tela de carregamento simples: progresso no overlay inicial/status
const carregamento = { feitos: 0, total: 0 };
function progressoCarregamento(deltaTotal, deltaFeito) {
  carregamento.total += deltaTotal;
  carregamento.feitos += deltaFeito;
  const pct = carregamento.total ? Math.round(carregamento.feitos / carregamento.total * 100) : 100;
  const sub = document.querySelector('#inicio .sub');
  if (sub && !iniciado) {
    sub.textContent = pct >= 100
      ? 'Ele pula atrás de hambúrguer até virar o Gordão…'
      : `Carregando os modelos… ${pct}% 🍔`;
  }
  if (pct >= 100 && iniciado) mostraStatus('Modelos carregados ✓', true, 3000);
}
// Modelos embutidos em base64 (public/modelos/*.b64): baixa o texto,
// decodifica para ArrayBuffer e entrega ao GLTFLoader.parse. Cache em
// memória + Cache API do navegador (chave com o hash do indice.json,
// para modelo novo não ficar preso no cache velho). Qualquer falha
// devolve null e o jogo segue nas pecinhas/procedural.
const cacheModelos = new Map();
let indiceModelos = null;
async function buscaIndiceModelos() {
  if (indiceModelos) return indiceModelos;
  try {
    const r = await fetch('modelos/indice.json');
    indiceModelos = r.ok ? await r.json() : {};
  } catch { indiceModelos = {}; }
  return indiceModelos;
}
function decodificaBase64(texto) {
  const limpo = texto.replace(/\s+/g, '');
  const bin = atob(limpo);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}
async function baixaModeloB64(nome, aoProgredir) {
  const indice = await buscaIndiceModelos();
  const url = `modelos/${nome}.b64`;
  const chaveCache = indice[nome] ? `${url}?v=${indice[nome].sha256}` : url;
  let cache = null;
  try { cache = await caches.open('menino-lanche-modelos'); } catch { /* sem Cache API */ }
  if (cache) {
    const guardado = await cache.match(chaveCache).catch(() => null);
    if (guardado) { aoProgredir(1); return guardado.text(); }
  }
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status} em ${url}`);
  let texto;
  const total = Number(r.headers.get('content-length')) || 0;
  if (r.body && total > 0) { // progresso real do download, em fração
    const leitor = r.body.getReader();
    const pedacos = [];
    let lidos = 0;
    for (;;) {
      const { done, value } = await leitor.read();
      if (done) break;
      pedacos.push(value);
      lidos += value.length;
      aoProgredir(Math.min(1, lidos / total));
    }
    texto = new TextDecoder().decode(
      pedacos.reduce((acc, p) => { const n = new Uint8Array(acc.length + p.length); n.set(acc); n.set(p, acc.length); return n; }, new Uint8Array(0)));
  } else {
    texto = await r.text();
  }
  aoProgredir(1);
  if (cache) cache.put(chaveCache, new Response(texto)).catch(() => {});
  return texto;
}
// nome sem extensão, ex.: 'menino', 'anim/correndo'. Conta 1 no progresso
// de carregamento (fração conforme baixa). Devolve o gltf ou null.
function carregaGLB64(nome) {
  if (cacheModelos.has(nome)) return cacheModelos.get(nome);
  let feito = 0;
  const promessa = (async () => {
    try {
      const texto = await baixaModeloB64(nome, (fracao) => {
        progressoCarregamento(0, Math.max(0, fracao - feito));
        feito = Math.max(feito, fracao);
      });
      const buffer = decodificaBase64(texto);
      return await new Promise((resolve, reject) =>
        carregadorGLB.parse(buffer, '', resolve, reject));
    } catch (e) {
      console.warn(`[menino-lanche] falha ao carregar modelo "${nome}":`, e && e.message);
      return null; // fallback: pecinhas/procedural, sem travar o jogo
    } finally {
      progressoCarregamento(0, 1 - feito);
    }
  })();
  cacheModelos.set(nome, promessa);
  return promessa;
}
const glb = {
  root: null, ossos: {}, rest: {}, mixer: null, acoes: {},
  atual: null, overrideAte: 0, overrideNome: null, carregou: false,
  // uniforms compartilhados do shader de engordar/detalhes do Ortiz
  uniforms: {
    uGordura: { value: 0 },
    corDetalhe: { value: new THREE.Color(PALETA_ROUPA[0].detalhe) },
  },
  comQuadril: new Set(), // clipes que já trazem sobe-e-desce do quadril
};
function normalizaGLB(obj, alturaAlvo) {
  const caixa3 = new THREE.Box3().setFromObject(obj);
  const tam = new THREE.Vector3(); caixa3.getSize(tam);
  const escala = tam.y > .01 ? alturaAlvo / tam.y : 1;
  obj.scale.setScalar(escala);
  const caixa2 = new THREE.Box3().setFromObject(obj);
  obj.position.y -= caixa2.min.y;
  obj.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return obj;
}
// Engordar no shader do próprio Ortiz (bind pose, 1,85 m, já gordão):
// vértice deslocado ANTES do skinning, então a gordura acompanha os
// ossos em qualquer animação. Em 130 kg: barriga enorme para a frente,
// tronco/quadril/coxas/braços muito mais grossos, pescoço sumindo e
// bochechas de máscara esticada — uma bola roxa de bracinhos/perninhas.
// A cor dos detalhes roxos (máscara/cinto/cueca) muda por fase: pixels
// onde o azul domina são repintados preservando o sombreamento.
function injetaEngordar(material) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uGordura = glb.uniforms.uGordura;
    shader.uniforms.corDetalhe = glb.uniforms.corDetalhe;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        uniform float uGordura;
        varying vec3 vBindPos;
        float gaussY(float y, float c, float w) { float d = (y - c) / w; return exp(-d * d); }
        vec3 engorda(vec3 p) {
          float g = uGordura;
          if (g < 0.001) return p;
          vec3 q = p;
          float ax = abs(p.x);
          // tronco: barriga (frente), peito e quadril/cueca
          float belly = gaussY(p.y, 1.00, 0.24);
          float chest = gaussY(p.y, 1.28, 0.20);
          float hips = gaussY(p.y, 0.80, 0.16);
          float torso = smoothstep(0.66, 0.80, p.y) * (1.0 - smoothstep(1.42, 1.54, p.y))
            * (1.0 - smoothstep(0.34, 0.50, ax));
          q.x *= 1.0 + g * torso * (0.58 * belly + 0.30 * chest + 0.34 * hips);
          q.z *= 1.0 + g * torso * (0.55 * belly + 0.26 * chest + 0.32 * hips);
          q.z += g * 0.20 * belly * torso * smoothstep(-0.02, 0.12, p.z);
          q.y -= g * 0.05 * belly * torso;
          // pescoço grosso sumindo entre ombros e máscara
          float neck = gaussY(p.y, 1.50, 0.08) * (1.0 - smoothstep(0.12, 0.24, ax));
          q.x *= 1.0 + g * 0.45 * neck;
          q.z *= 1.0 + g * 0.50 * neck;
          // pernas: coxa e panturrilha grossas, pés afastando
          float legMask = (1.0 - smoothstep(0.84, 0.96, p.y)) * smoothstep(0.02, 0.08, ax);
          float legGain = g * legMask * (0.80 * gaussY(p.y, 0.60, 0.26) + 0.50 * gaussY(p.y, 0.30, 0.20));
          float cx = sign(p.x) * 0.136;
          float legX = cx + (p.x - cx) * (1.0 + legGain);
          q.x = sign(p.x) * max(abs(q.x), abs(legX));
          q.z *= 1.0 + legGain * 0.85;
          q.x += sign(p.x) * g * 0.09 * legMask * (1.0 - smoothstep(0.45, 0.85, p.y));
          // braços (bind horizontal em y~1,48): braço e antebraço grossos,
          // mão quase sem crescer (bracinho de bola)
          float armMask = smoothstep(0.26, 0.38, ax) * (1.0 - smoothstep(0.92, 1.08, ax))
            * gaussY(p.y, 1.48, 0.20);
          float upper = 1.0 - smoothstep(0.55, 0.72, ax);
          float armGain = g * armMask * (1.10 * upper + 0.60 * (1.0 - upper));
          q.x += sign(p.x) * g * 0.13 * armMask; // braços afastam da barriga
          q.y = 1.48 + (q.y - 1.48) * (1.0 + armGain);
          q.z = 0.05 + (q.z - 0.05) * (1.0 + armGain);
          // cabeça/máscara: bochechas grandes e papada
          float head = smoothstep(1.50, 1.60, p.y);
          q.x *= 1.0 + g * head * (0.16 + 0.30 * gaussY(p.y, 1.62, 0.09));
          q.z = 0.06 + (q.z - 0.06) * (1.0 + g * head * 0.25);
          q.z += g * 0.04 * gaussY(p.y, 1.55, 0.06) * smoothstep(0.04, 0.12, p.z);
          return q;
        }`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vBindPos = position;
        transformed = engorda(position);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform vec3 corDetalhe;`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        {
          // detalhes roxos do Ortiz: azul dominando e saturado
          vec3 c = diffuseColor.rgb;
          float lum = dot(c, vec3(0.299, 0.587, 0.114));
          float roxo = smoothstep(0.04, 0.16, c.b - c.g) * smoothstep(0.02, 0.14, c.b - c.r * 0.55)
            * smoothstep(0.03, 0.12, c.b - lum);
          diffuseColor.rgb = mix(c, corDetalhe * (0.30 + lum * 1.9), roxo * 0.92);
        }`);
  };
  material.customProgramCacheKey = () => 'ortiz-gordo';
  material.needsUpdate = true;
}
async function carregaMeninoGLB() {
  const gltf = await carregaGLB64('ortiz');
  if (!gltf) {
    console.warn('[menino-lanche] modelo do Ortiz NAO carregou: usando humano de pecinhas');
    progressoCarregamento(0, Object.keys(CLIPES).length); return;
  }
  console.log('[menino-lanche] Ortiz carregado');
  {
    const modelo = normalizaGLB(gltf.scene, 2.05);
    modelo.traverse((o) => { if (o.isMesh) o.frustumCulled = false; });
    modelo.traverse((o) => {
      if (o.isBone) {
        // ossos vêm como "mixamorig:Hips"; sem os dois-pontos para casar
        // com os nomes das trilhas que o GLTFLoader gera
        const nome = o.name.replace(/:/g, '');
        glb.ossos[nome] = o;
        glb.rest[nome] = o.quaternion.clone();
      }
      if (o.isMesh && o.material) {
        injetaEngordar(o.material);
        if (o.material.roughness !== undefined) o.material.roughness = .62;
      }
    });
    glb.pelvisRestPos = glb.ossos.mixamorigHips ? glb.ossos.mixamorigHips.position.clone() : null;
    if (glb.ossos.mixamorigRightHand) {
      lancheMao.position.set(0, .10, .02);
      // sem rotação fixa: orientaLancheMao mantém o item em pé
      glb.ossos.mixamorigRightHand.add(lancheMao);
    }
    glb.root = modelo;
    glb.mixer = new THREE.AnimationMixer(modelo);
    corpoG.add(modelo);
    pecinhas.visible = false;
    glb.carregou = true;
    aplicaPesoVisual(true);
    carregaAnimacoes();
  }
}
// clipes: nome do estado -> arquivo. O Ortiz e os clipes são todos do
// esqueleto Mixamo (mixamorig*), então tocam direto, sem retarget.
// Corrida bêbada/pulo mutante/pulo de escudo vieram com o Ortiz; os
// demais são da biblioteca. Fora do pacote por tamanho: entediado/
// empolgado/vitoria/parado (fallback p/ clipes parecidos) e os antigos
// correndo/andando_feliz/tropecando (esqueleto do menino anterior;
// os usos caem na corrida bêbada via APELIDOS_ANIM).
const CLIPES = {
  corrida_bebada: 'corrida_bebada', pulo_mutante: 'pulo_mutante',
  pulo_escudo: 'pulo_escudo',
  parado_feliz: 'parado_feliz',
  comemorando: 'comemorando', rindo: 'rindo', palmas: 'palmas',
  susto: 'susto', equilibrando: 'equilibrando', bravo: 'bravo',
  danca_galinha: 'danca_galinha', danca_samba: 'danca_samba', danca_gangnam: 'danca_gangnam',
  caindo: 'caindo_no_ar', aterrissando: 'aterrissando', aterrissando_pesado: 'aterrissando_pesado',
  escorregando: 'escorregando', levantando: 'levantando',
};
const APELIDOS_ANIM = {
  correndo: 'corrida_bebada', andando_feliz: 'corrida_bebada',
  tropecando: 'corrida_bebada',
};
const DANCAS = ['danca_galinha', 'danca_samba', 'danca_gangnam'];
// Os clipes já são Mixamo nativos como o Ortiz: as rotações tocam
// direto. Só a trilha de posição do quadril precisa normalizar: os
// clipes da biblioteca vêm em centímetros (quadril em pé ~103) e os do
// Ortiz em metros (~0,67), com deslocamento horizontal gravado (a
// corrida anda 4 m, o pulo de escudo voa 2,2 m para a frente). Quem
// desloca é o piloto/cena; do clipe fica o sobe-e-desce e o balanço,
// reescalados para a altura de quadril do Ortiz (0,776 em bind).
// base: altura do quadril "em pé" no clipe; fatorY amortece o voo
// quando o arco do piloto já levanta o corpo (pulo mutante).
const QUADRIL_CLIPE = {
  corrida_bebada: { base: .67 }, pulo_mutante: { base: .67, fatorY: .35 },
  pulo_escudo: { base: .71, fatorY: .75 },
  equilibrando: { base: 172 }, susto: { base: .51 },
};
function normalizaClipe(clip, nome) {
  const repouso = glb.pelvisRestPos;
  const trilhas = [];
  const mediana = (arr) => { const a = [...arr].sort((x, y) => x - y); return a[Math.floor(a.length / 2)] || 0; };
  for (const trilha of clip.tracks) {
    const corte = trilha.name.lastIndexOf('.');
    const osso = trilha.name.slice(0, corte).replace(/:/g, '');
    const prop = trilha.name.slice(corte + 1);
    if (!glb.ossos[osso]) continue;
    if (prop !== 'position') {
      trilhas.push(new THREE.QuaternionKeyframeTrack(`${osso}.quaternion`, trilha.times, trilha.values));
      continue;
    }
    if (osso !== 'mixamorigHips' || !repouso) continue;
    const cfg = QUADRIL_CLIPE[nome] || { base: 103 };
    const escala = repouso.y / cfg.base;
    const fatorY = cfg.fatorY ?? 1;
    const v = trilha.values;
    const medX = mediana(Array.from({ length: v.length / 3 }, (_, i) => v[i * 3]));
    const medZ = mediana(Array.from({ length: v.length / 3 }, (_, i) => v[i * 3 + 2]));
    const valores = new Float32Array(v.length);
    for (let i = 0; i < v.length; i += 3) {
      valores[i] = repouso.x + clamp((v[i] - medX) * escala, -.3, .3);
      valores[i + 1] = repouso.y + clamp((v[i + 1] - cfg.base) * escala * fatorY, -.58, .42);
      valores[i + 2] = repouso.z + clamp((v[i + 2] - medZ) * escala, -.3, .3);
    }
    trilhas.push(new THREE.VectorKeyframeTrack('mixamorigHips.position', trilha.times, valores));
  }
  return new THREE.AnimationClip(clip.name, clip.duration, trilhas);
}
async function carregaAnimacoes() {
  const entradas = Object.entries(CLIPES);
  await Promise.all(entradas.map(async ([nome, arquivo]) => {
    const g = await carregaGLB64(`anim/${arquivo}`);
    if (!g) return;
    {
      let clip = g.animations && g.animations[0];
      if (!clip || !glb.mixer) return;
      clip = normalizaClipe(clip, nome);
      // mantém a trilha do quadril normalizada: é ela que dá o
      // sobe-e-desce natural (agachada do pouso, balanço da dança)
      if (clip.tracks.some((t) => t.name === 'mixamorigHips.position')) glb.comQuadril.add(nome);
      const acao = glb.mixer.clipAction(clip);
      acao.enabled = true;
      glb.acoes[nome] = acao;
    }
  }));
  if (PARAM.foto === 'pulo') {
    tocaAnim('pulo_mutante', { segundos: 9999, loop: false, fade: 0, inicio: 1.55 });
  } else if (PARAM.foto === 'correndo') {
    tocaAnim('corrida_bebada', { segundos: 9999, fade: 0, inicio: .8 });
  } else if (PARAM.foto) {
    tocaAnim('parado_feliz', { segundos: 9999, fade: 0, inicio: 1.2 });
  }
}
// troca de animação com crossfade; override segura por `segundos`;
// `inicio` (segundos dentro do clipe) pula a parte que não serve —
// ex.: aterrissando começa caindo de 3 m, mas ele já pousou
function tocaAnim(nome, { loop = true, segundos = 0, timeScale = 1, fade = .35, inicio = 0 } = {}) {
  nome = APELIDOS_ANIM[nome] || nome;
  if (nome === 'corrida_bebada') timeScale *= 1.35; // corrida no ritmo novo
  const acao = glb.acoes[nome];
  if (!acao) return false;
  if (segundos > 0) { glb.overrideAte = performance.now() + segundos * 1000; glb.overrideNome = nome; }
  if (glb.atual === nome && acao.isRunning() && !inicio) { acao.timeScale = timeScale; return true; }
  const anterior = glb.atual ? glb.acoes[glb.atual] : null;
  acao.reset();
  if (inicio > 0) acao.time = Math.min(inicio, acao.getClip().duration - .05);
  acao.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
  acao.clampWhenFinished = !loop;
  acao.timeScale = timeScale;
  acao.fadeIn(fade);
  acao.play();
  if (anterior && anterior !== acao) anterior.fadeOut(fade);
  glb.atual = nome;
  return true;
}
const temAnim = (nome) => !!glb.acoes[APELIDOS_ANIM[nome] || nome];
function dancaSorteada(segundos = 3.2) {
  const disponiveis = DANCAS.filter(temAnim);
  if (disponiveis.length) return tocaAnim(sorteia(disponiveis), { segundos, timeScale: 1.15 });
  menino.dancando = Math.max(menino.dancando, segundos);
  return false;
}
// Árvore da biblioteca (só arvore_1 no pacote base64, por tamanho) nas
// ilhas, variando escala/rotação/tom de verde para não parecer cópia;
// escalada para não cobrir o menino nem os hambúrgueres. Sem arquivo:
// pecinhas.
async function carregaArvoreGLB() {
  const g = await carregaGLB64('arvore_1');
  if (!g) return;
  arvoresPecinhas.forEach((arv) => {
    const dentro = cloneSkinned(g.scene); // já vem em pé (altura ~6,9 unid.)
    const embrulho = new THREE.Group(); embrulho.add(dentro);
    const modelo = normalizaGLB(embrulho, rnd(.68, .88));
    const caixaArv = new THREE.Box3().setFromObject(modelo);
    const centroArv = new THREE.Vector3(); caixaArv.getCenter(centroArv);
    modelo.position.x -= centroArv.x; modelo.position.z -= centroArv.z;
    modelo.rotation.y = rnd(0, Math.PI * 2);
    modelo.traverse((o) => {
      if (o.isMesh && o.material && o.material.color) {
        o.material = o.material.clone();
        o.material.color.offsetHSL(rnd(-.03, .03), rnd(-.05, .08), rnd(-.05, .05));
      }
    });
    arv.add(modelo);
    if (arv.userData.pecas) arv.userData.pecas.visible = false;
  });
}
// total do progresso: Ortiz + clipes + árvore (cada carregaGLB64 conta
// a sua fração; se o Ortiz falhar, os clipes são pulados)
progressoCarregamento(1 + Object.keys(CLIPES).length + 1, 0);
carregaMeninoGLB();
carregaArvoreGLB();

// ---------------------------------------------------------------- engordar
function aplicaPesoVisual(forca = false) {
  const kg = menino.kgVisual;
  const f = clamp((kg - PESO_INICIAL) / (PESO_META - PESO_INICIAL), 0, 1);
  // curva agressiva: aos 80 kg (f=0,44) ele já está bem gordinho (g=0,56)
  const g = Math.pow(f, .72);
  glb.uniforms.uGordura.value = g;
  const faseIdx = faseDoPeso(kg);
  if (faseIdx !== menino.faseVisual || forca) {
    menino.faseVisual = faseIdx;
    const cor = PALETA_ROUPA[faseIdx] || PALETA_ROUPA[0];
    glb.uniforms.corDetalhe.value.set(cor.detalhe);
    const p = pecinhas.userData.partes;
    p.peito.material.color.set(cor.detalhe);
    p.barriga.material.color.set(cor.detalhe);
    p.mangaE.material.color.set(cor.detalhe);
    p.mangaD.material.color.set(cor.detalhe);
    p.shorts.material.color.set(cor.detalhe);
  }
  // ossos: só abrir ombros/quadril de leve para acompanhar o volume.
  // Quem engorda de verdade é o shader — escalar osso distorce o esqueleto.
  if (glb.carregou) {
    const escalaOsso = (nome, sx, sy, sz) => {
      const o = glb.ossos[nome];
      if (o) o.scale.set(sx, sy, sz);
    };
    escalaOsso('mixamorigSpine2', 1 + .14 * g, 1, 1 + .08 * g);
    escalaOsso('mixamorigHips', 1 + .12 * g, 1, 1 + .08 * g);
    escalaOsso('mixamorigHead', 1 + .08 * g, 1 + .03 * g, 1 + .05 * g);
  }
  // pecinhas (fallback): barriga e bochechas crescem bem mais que o resto
  const p = pecinhas.userData.partes;
  p.barriga.scale.set(1 + 1.25 * g, .9 + .45 * g, .9 + 1.15 * g);
  p.barriga.position.z = .1 + .16 * g;
  p.peito.scale.set(1 + .6 * g, 1.18, .82 + .55 * g);
  p.shorts.scale.set(1 + .65 * g, 1, 1 + .65 * g);
  p.bochechaE.scale.set(1 + 1.4 * g, .75 * (1 + 1.4 * g), .6 * (1 + 1.4 * g));
  p.bochechaD.scale.copy(p.bochechaE.scale);
}
aplicaPesoVisual(true);

// ---------------------------------------------------------------- papel/áudio
let papelConhecido = false, papelVoz = false, iniciado = false;
const souResponsavel = () => (papelConhecido ? papelVoz : iniciado);
const somPermitido = () => iniciado && (!papelConhecido || papelVoz) && PARAM.volume > 0;

// ---------------------------------------------------------------- sons
let actx = null, ganhoMestre = null, ganhoASMR = null, ganhoFundo = null;
let streamerFalando = false;
function audioCtx() {
  if (!actx) {
    actx = new (window.AudioContext || window.webkitAudioContext)();
    ganhoMestre = actx.createGain();
    ganhoMestre.gain.value = PARAM.volume;
    ganhoMestre.connect(actx.destination);
    // canal próprio do ASMR: dá para abaixar na hora quando o streamer
    // começa a falar, sem mexer nos outros sons do jogo
    ganhoASMR = actx.createGain();
    ganhoASMR.gain.value = streamerFalando ? .42 : 1;
    ganhoASMR.connect(ganhoMestre);
    ganhoFundo = actx.createGain();
    ganhoFundo.gain.value = 0;
    ganhoFundo.connect(ganhoMestre);
    preparaSonsASMR();
    iniciaSomFundo();
  }
  if (actx.state === 'suspended') actx.resume();
  return actx;
}

// Sons ASMR reais mandados pelo Messias. Os MP3 vão como texto base64 em
// public/sons/*.b64 (push só aceita texto), são baixados UMA vez e
// decodificados para AudioBuffer só depois do desbloqueio de áudio
// (clique inicial ou auto=1); cada coleta só cria um BufferSource novo.
const ARQUIVOS_ASMR = {
  hamburguer: 'sons/som-hamburguer.b64?v=1',
  batata: 'sons/som-batata.b64?v=1',
  pulo: 'sons/som-pulo.b64?v=1',
  surpresa: 'sons/som-surpresa.b64?v=1',
  pam: 'sons/som-pam.b64?v=1',
  grande: 'sons/som-grande.b64?v=1',
};
// o som de batata veio bem mais alto que o de hambúrguer; os ganhos
// abaixo igualam os dois num volume ASMR presente, sem estourar
const VOLUME_ASMR = { hamburguer: .78, batata: .48, pulo: .5, surpresa: .62, pam: .42, grande: .55 };
const sonsASMR = {
  buffers: {}, downloads: {}, decodificando: null, carregados: false,
  ativos: 0, totalTocados: 0, ultimo: null, ultimoInicio: 0, alterna: 0,
  totais: {}, ativosPorNome: {}, ultimoInicioPorNome: {}, ultimoRate: 1, ultimoPuloEm: -99,
};
function baixaSomASMR(nome) {
  if (!sonsASMR.downloads[nome]) {
    sonsASMR.downloads[nome] = fetch(ARQUIVOS_ASMR[nome])
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); })
      .then((b64) => {
        const bin = atob(b64.replace(/\s+/g, ''));
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return bytes.buffer;
      })
      .catch((e) => {
        console.warn('[menino-lanche] som ASMR nao baixou:', nome, e && e.message);
        return null;
      });
  }
  return sonsASMR.downloads[nome];
}
Object.keys(ARQUIVOS_ASMR).forEach(baixaSomASMR); // baixa 1x; tocar não baixa de novo
function decodificaAudio(ctx, arrayBuffer) {
  return new Promise((resolve, reject) => {
    let feito = false;
    const ok = (buf) => { if (!feito) { feito = true; resolve(buf); } };
    const erro = (e) => { if (!feito) { feito = true; reject(e); } };
    try {
      const p = ctx.decodeAudioData(arrayBuffer, ok, erro);
      if (p && p.then) p.then(ok, erro);
    } catch (e) { erro(e); }
  });
}
function preparaSonsASMR() {
  if (!actx || sonsASMR.carregados) return Promise.resolve(sonsASMR.carregados);
  if (!sonsASMR.decodificando) {
    const ctx = actx;
    sonsASMR.decodificando = Promise.all(Object.keys(ARQUIVOS_ASMR).map(async (nome) => {
      if (sonsASMR.buffers[nome]) return true;
      const dados = await baixaSomASMR(nome);
      if (!dados) return false;
      try {
        sonsASMR.buffers[nome] = await decodificaAudio(ctx, dados.slice(0));
        return true;
      } catch (e) {
        console.warn('[menino-lanche] som ASMR nao decodificou:', nome, e && e.message);
        return false;
      }
    })).then((resultados) => {
      sonsASMR.carregados = resultados.every(Boolean);
      if (sonsASMR.carregados) console.log('[menino-lanche] sons ASMR carregados');
      return sonsASMR.carregados;
    }).finally(() => { sonsASMR.decodificando = null; });
  }
  return sonsASMR.decodificando;
}
function ajustaVolumeASMR() {
  if (!actx || !ganhoASMR) return;
  const alvo = streamerFalando ? .42 : 1;
  try { ganhoASMR.gain.setTargetAtTime(alvo, actx.currentTime, .08); }
  catch { ganhoASMR.gain.value = alvo; }
  ajustaVolumeFundo();
}
// som de fundo em loop (funny cartoon): bem baixinho, abaixa mais quando
// o streamer fala ou numa cena grande, e volta suave depois
const somFundo = { tocando: false, fonte: null, duckAte: 0, volumeAtual: 0 };
const VOLUME_FUNDO = .15;
function ajustaVolumeFundo() {
  if (!actx || !ganhoFundo) return;
  const duckCena = performance.now() < somFundo.duckAte;
  const alvo = streamerFalando ? VOLUME_FUNDO * .3 : duckCena ? VOLUME_FUNDO * .45 : VOLUME_FUNDO;
  somFundo.volumeAtual = alvo;
  try { ganhoFundo.gain.setTargetAtTime(alvo, actx.currentTime, .35); }
  catch { ganhoFundo.gain.value = alvo; }
}
async function iniciaSomFundo() {
  if (!actx || somFundo.tocando || somFundo.carregando) return;
  somFundo.carregando = true;
  try {
    const r = await fetch('sons/som-fundo.b64?v=1');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const bin = atob((await r.text()).replace(/\s+/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const buffer = await decodificaAudio(actx, bytes.buffer);
    if (somFundo.tocando) return;
    const src = actx.createBufferSource();
    src.buffer = buffer; src.loop = true;
    src.connect(ganhoFundo);
    src.start();
    somFundo.fonte = src; somFundo.tocando = true;
    ajustaVolumeFundo(); // fade-in suave via setTargetAtTime
    console.log('[menino-lanche] som de fundo em loop');
  } catch (e) {
    console.warn('[menino-lanche] som de fundo nao carregou:', e && e.message);
  } finally { somFundo.carregando = false; }
}
// toca o ASMR do lanche: no máximo 2 ao mesmo tempo, intervalo mínimo
// entre inícios e variação leve de pitch/volume/pan para não enjoar.
// Se o buffer ainda estiver decodificando na primeira coleta, toca assim
// que ficar pronto (se ainda fizer sentido, em até 1,5 s).
function somASMR(tipo, { quando = 0, volume = 1, intervaloMin = .3, rate = null, duracaoMax = 0 } = {}) {
  if (!somPermitido()) return false;
  const nome = ARQUIVOS_ASMR[tipo] ? tipo
    : tipo === 'burger' ? 'hamburguer'
    : (sonsASMR.alterna++ % 2 ? 'batata' : 'hamburguer'); // refri/outros alternam
  try {
    const ctx = audioCtx();
    const buffer = sonsASMR.buffers[nome];
    if (!buffer) {
      const pedido = performance.now();
      preparaSonsASMR().then(() => {
        if (performance.now() - pedido < 1500) somASMR(nome, { volume, intervaloMin: 0, rate, duracaoMax });
      });
      return false;
    }
    const agora = ctx.currentTime;
    const inicio = agora + Math.max(0, quando);
    const comendo = nome === 'hamburguer' || nome === 'batata';
    if (comendo && sonsASMR.ativos >= 2) return false;
    if (!comendo && (sonsASMR.ativosPorNome[nome] || 0) >= 1) return false; // pulo/surpresa/pam: 1 de cada vez
    if (quando <= 0 && inicio - (sonsASMR.ultimoInicioPorNome[nome] ?? -99) < intervaloMin) return false;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = rate || rnd(.94, 1.06);
    const g = ctx.createGain();
    g.gain.value = (VOLUME_ASMR[nome] || .6) * volume * rnd(.92, 1.05);
    let saida = g;
    if (ctx.createStereoPanner) {
      const pan = ctx.createStereoPanner();
      pan.pan.value = rnd(-.14, .14);
      g.connect(pan); saida = pan;
    }
    src.connect(g); saida.connect(ganhoASMR);
    sonsASMR.ativos++;
    sonsASMR.ativosPorNome[nome] = (sonsASMR.ativosPorNome[nome] || 0) + 1;
    sonsASMR.totalTocados++;
    sonsASMR.totais[nome] = (sonsASMR.totais[nome] || 0) + 1;
    sonsASMR.ultimo = nome;
    sonsASMR.ultimoRate = src.playbackRate.value;
    sonsASMR.ultimoInicio = Math.max(sonsASMR.ultimoInicio, inicio);
    sonsASMR.ultimoInicioPorNome[nome] = inicio;
    src.onended = () => {
      sonsASMR.ativos = Math.max(0, sonsASMR.ativos - 1);
      sonsASMR.ativosPorNome[nome] = Math.max(0, (sonsASMR.ativosPorNome[nome] || 1) - 1);
    };
    src.start(inicio);
    if (duracaoMax > 0) { try { src.stop(inicio + duracaoMax); } catch { /* já parou */ } }
    return true;
  } catch { return false; }
}
function bip(freq, dur = .15, tipo = 'sine', vol = .12, quando = 0, freqFim = null) {
  if (!somPermitido()) return;
  try {
    const ctx = audioCtx(), t0 = ctx.currentTime + quando;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = tipo; o.frequency.setValueAtTime(freq, t0);
    if (freqFim) o.frequency.exponentialRampToValueAtTime(Math.max(30, freqFim), t0 + dur);
    g.gain.setValueAtTime(vol, t0); g.gain.exponentialRampToValueAtTime(.001, t0 + dur);
    o.connect(g); g.connect(ganhoMestre); o.start(t0); o.stop(t0 + dur + .03);
  } catch { /* sem áudio, sem problema */ }
}
function ruidoSom(dur = .3, vol = .2, freq = 900, quando = 0, tipoFiltro = 'bandpass') {
  if (!somPermitido()) return;
  try {
    const ctx = audioCtx(), t0 = ctx.currentTime + quando;
    const buf = ctx.createBuffer(1, Math.max(1, ctx.sampleRate * dur), ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource(); src.buffer = buf;
    const f = ctx.createBiquadFilter(); f.type = tipoFiltro; f.frequency.value = freq; f.Q.value = .8;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + Math.min(.12, dur * .25));
    g.gain.exponentialRampToValueAtTime(.001, t0 + dur);
    src.connect(f); f.connect(g); g.connect(ganhoMestre); src.start(t0);
  } catch { /* idem */ }
}
const gordura = () => clamp((menino.kgVisual - PESO_INICIAL) / (PESO_META - PESO_INICIAL), 0, 1);
// bounce real do Messias a cada pulo; se vier outro pulo logo em seguida
// (pulo duplo / trampolim), o segundo toque sobe o pitch e encurta.
// Conforme engorda, o bounce fica um pouco mais grave e pesado.
const somPulo = () => {
  const agora = performance.now() / 1000;
  const duplo = agora - sonsASMR.ultimoPuloEm < 1.4;
  sonsASMR.ultimoPuloEm = agora;
  const rate = (duplo ? 1.38 : 1) * (1 - gordura() * .18) * rnd(.97, 1.03);
  if (!somASMR('pulo', { intervaloMin: 0, rate, duracaoMax: duplo ? .55 : .9, volume: duplo ? .9 : 1 })) {
    const base = 520 - gordura() * 300; // reserva sintetizada enquanto decodifica
    bip(base, .34 + gordura() * .16, 'sine', .1, 0, base * 2.1);
  }
};
// abertura de cena de presente caindo do céu: "surpresaaaa" + "pam pam pam"
// ritmado nos impactos, com ducking (canal ASMR) e sem empilhar
const somSurpresaPam = ({ pamEm = 1.1, pamDur = 2.2, volume = 1 } = {}) => {
  somASMR('surpresa', { intervaloMin: 2.5, volume });
  somASMR('pam', { quando: pamEm, intervaloMin: 2.5, volume: volume * .9, duracaoMax: pamDur });
};
// presente MAIOR (combo +20, Rei +40, desconhecido grande): impacto
// dramático na abertura + pam no impacto; sem "surpresa" junto para
// não empilhar três vozes de efeito ao mesmo tempo
const somGrande = ({ pamEm = 1.2, pamDur = 2.2, volume = 1 } = {}) => {
  somFundo.duckAte = performance.now() + 3600;
  ajustaVolumeFundo();
  setTimeout(ajustaVolumeFundo, 3700);
  somASMR('grande', { intervaloMin: 4, volume, duracaoMax: 3.6 });
  somASMR('pam', { quando: pamEm, intervaloMin: 2.5, volume: volume * .85, duracaoMax: pamDur });
};
const somMastigada = (n = 3) => {
  for (let i = 0; i < n; i++) {
    ruidoSom(.13, .2, 520, i * .21, 'lowpass');
    bip(210 - i * 18, .11, 'triangle', .09, i * .21, 120);
  }
};
const somRange = () => { // plataforma rangendo com o peso
  const base = 95 + gordura() * 40;
  bip(base, .5, 'sawtooth', .045, 0, base * 1.7);
  bip(base * 1.32, .42, 'sawtooth', .03, .12, base * .8);
  ruidoSom(.4, .05, 300, 0, 'lowpass');
};
const somPouso = () => { ruidoSom(.28, .16 + gordura() * .14, 260, 0, 'lowpass'); bip(80, .25, 'sine', .12, 0, 45); };
const somQuebra = () => {
  ruidoSom(.7, .3, 700); ruidoSom(.9, .22, 240, .08, 'lowpass');
  bip(160, .8, 'sawtooth', .08, 0, 50);
  [0, .09, .18, .3].forEach((q) => ruidoSom(.16, .18, rnd(500, 1100), q));
};
const somQueda = () => bip(900, .85, 'sine', .09, 0, 180); // assobio caindo
const somBunda = () => { ruidoSom(.5, .32, 200, 0, 'lowpass'); bip(65, .5, 'sine', .2, 0, 38); };
const somFanfarra = () => [523, 659, 784, 1046].forEach((f, i) => { bip(f, .34, 'triangle', .14, i * .15); bip(f * 2, .3, 'sine', .05, i * .15); });
const somFesta = () => {
  const notas = [523, 587, 659, 784, 659, 587, 523, 587, 659, 880, 784, 659, 587, 523];
  notas.forEach((f, i) => {
    bip(f, .24, 'triangle', .1, i * .27);
    if (i % 2 === 0) ruidoSom(.07, .05, 7000, i * .27, 'highpass');
    if (i % 4 === 0) bip(131, .3, 'sine', .13, i * .27);
  });
};
const somTrampolim = () => { bip(300, .5, 'sine', .16, 0, 1250); ruidoSom(.3, .08, 1800, .1); };
const somSalada = () => { bip(700, .6, 'triangle', .08, 0, 1500); bip(1500, .5, 'triangle', .07, .55, 600); };
const somTropeco = () => { ruidoSom(.3, .2, 480); bip(300, .28, 'square', .06, .05, 140); };
const somPlim = () => { bip(1046, .16, 'sine', .12); bip(1568, .26, 'sine', .1, .12); };
const somRisada = () => [0, .15, .3, .45, .6].forEach((q, i) => bip(540 - i * 42, .12, 'triangle', .1, q, 390 - i * 28));
const somChuvaBatata = () => { for (let i = 0; i < 14; i++) ruidoSom(.08, .07, rnd(900, 2200), i * .16); };
const somPassarinho = () => {
  const base = rnd(2400, 3400);
  bip(base, .09, 'sine', .028, 0, base * 1.35);
  bip(base * 1.15, .08, 'sine', .024, .13, base * .9);
  if (Math.random() < .6) bip(base, .1, 'sine', .022, .26, base * 1.4);
};

// ---------------------------------------------------------------- HUD / status
const $ = (id) => document.getElementById(id);
let statusTimer = null;
function mostraStatus(texto, ok = true, segurar = 4200) {
  const el = $('status');
  el.textContent = texto;
  el.classList.toggle('erro', !ok);
  el.classList.add('mostra');
  clearTimeout(statusTimer);
  if (segurar) statusTimer = setTimeout(() => el.classList.remove('mostra'), segurar);
}
{
  // cardápio discreto/transparente: só a imagem real do presente + kg
  // (sem nome do presente nem da cena). Imagens WebP em base64 texto em
  // public/presentes/*.b64 (imagens reais dos presentes do TikTok).
  const IMG_PRESENTE = {
    gigante: 'rosa', chuva: 'finger-heart', trampolim: 'tiny-dino',
    salada: 'slow-motion', combo: 'capivara', rei: 'chapeu-bigode',
  };
  const card = $('cardapio');
  for (const c of CENAS_ORD) {
    const lin = document.createElement('div');
    lin.className = 'lin';
    const ic = document.createElement('span'); ic.className = 'ic'; ic.textContent = c.icone || '🍔';
    const b = document.createElement('b');
    b.textContent = `${c.kg > 0 ? '+' : ''}${c.kg} kg`;
    if (c.kg < 0) b.className = 'neg';
    lin.append(ic, b); card.appendChild(lin);
    const arquivo = IMG_PRESENTE[c.chave];
    if (arquivo) {
      fetch(`presentes/${arquivo}.b64?v=1`)
        .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); })
        .then((b64) => {
          const img = document.createElement('img');
          img.alt = '';
          img.src = `data:image/webp;base64,${b64.replace(/\s+/g, '')}`;
          ic.replaceChildren(img);
        })
        .catch((e) => console.warn('[menino-lanche] imagem do presente nao carregou:', arquivo, e && e.message));
    }
  }
}
let pesoAtual = null;
function atualizaBalanca(peso) {
  if (!peso) return;
  pesoAtual = peso;
  const kg = Math.round(peso.kg);
  const falta = Math.max(0, Math.round(peso.falta != null ? peso.falta : PESO_META - peso.kg));
  const faseNome = peso.faseNome || FASES_PESO[faseDoPeso(peso.kg)].nome;
  $('peso-falta').textContent = falta > 0
    ? `🍔 ${kg} kg · ${faseNome}`
    : `ELE VIROU O GORDÃO! 🎉`;
  $('peso-kg').textContent = falta > 0
    ? `Falta ${falta} kg pro Gordão`
    : `${kg} kg de pura felicidade!`;
  $('peso-barra').style.width = clamp((peso.kg - PESO_INICIAL) / (PESO_META - PESO_INICIAL) * 100, 0, 100) + '%';
}
function confeteDOM(qtd = 90) {
  const caixaEl = $('coracoes');
  for (let i = 0; i < qtd; i++) {
    const d = document.createElement('div');
    d.className = 'confete';
    d.style.left = Math.random() * 100 + '%';
    const tam = rnd(7, 15);
    d.style.width = tam + 'px'; d.style.height = tam * rnd(.5, 1) + 'px';
    d.style.background = sorteia(['#ff3b5c', '#ffc02e', '#37c3ff', '#7be04a', '#b46bff', '#ff8fab']);
    d.style.animationDuration = rnd(2.2, 4.2) + 's';
    d.style.animationDelay = rnd(0, .5) + 's';
    caixaEl.appendChild(d);
    setTimeout(() => d.remove(), 5200);
  }
}
let ultimoSocial = 0;
function coracoes(tipo, qtd = 1) {
  const agora = performance.now();
  if (agora - ultimoSocial < 350) return;
  ultimoSocial = agora;
  const caixaEl = $('coracoes');
  const simbolo = tipo === 'follow' ? '💛' : tipo === 'share' ? '💙' : '❤️';
  const n = clamp(4 + Math.min(qtd || 1, 20), 5, 16);
  for (let i = 0; i < n; i++) {
    const s = document.createElement('span');
    s.className = 'coracao';
    s.textContent = Math.random() < .18 ? '💖' : simbolo;
    s.style.left = rnd(55, 92) + '%';
    s.style.fontSize = rnd(20, 42) + 'px';
    s.style.setProperty('--dx', rnd(-70, 70) + 'px');
    s.style.animationDuration = rnd(2.6, 4.4) + 's';
    s.style.animationDelay = rnd(0, .7) + 's';
    caixaEl.appendChild(s);
    setTimeout(() => s.remove(), 5600);
  }
}
function preencheFoto(el, foto, nome) {
  el.textContent = '';
  el.style.background = sorteia(['#e86a92', '#2bb3c0', '#f28c3c', '#7b4fa6', '#4e9b3a', '#2f6fd6']);
  if (foto) {
    const img = document.createElement('img');
    img.alt = ''; img.referrerPolicy = 'no-referrer';
    img.onerror = () => { img.remove(); el.textContent = (nome || '?')[0].toUpperCase(); };
    img.src = foto;
    el.appendChild(img);
  } else el.textContent = (nome || '?')[0].toUpperCase();
}
function preenchePresente(el, presenteImg, icone) {
  el.textContent = '';
  if (presenteImg) {
    const img = document.createElement('img');
    img.alt = ''; img.referrerPolicy = 'no-referrer';
    img.onerror = () => { img.remove(); el.textContent = icone || '🍔'; };
    img.src = presenteImg;
    el.appendChild(img);
  } else el.textContent = icone || '';
}

// ---------------------------------------------------------------- fila de falas
const filaFalas = [];
let falandoAgora = false;
const audioEl = new Audio();
audioEl.preload = 'auto';
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
function estimaDuracao(texto) {
  // voz acelerada: estima mais curto pra não segurar a próxima fala
  return clamp(1.2 + (texto || '').length / 17, 1.6, 8);
}
function vozTTS() {
  if (!window.speechSynthesis) return null;
  const vozes = speechSynthesis.getVoices().filter((v) => v.lang && v.lang.toLowerCase().startsWith('pt'));
  if (!vozes.length) return null;
  const masculina = /daniel|ricardo|antonio|antônio|felipe|male|homem/i;
  return vozes.find((v) => masculina.test(v.name)) || vozes[vozes.length - 1];
}
if (window.speechSynthesis) speechSynthesis.getVoices();
function tocaTTS(texto, intensidade, timeoutMs) {
  return new Promise((resolve) => {
    if (!window.speechSynthesis) { setTimeout(resolve, timeoutMs); return; }
    const u = new SpeechSynthesisUtterance(String(texto).replace(/k{3,}/gi, 'ha ha ha').replace(/[*_#]/g, ''));
    u.lang = 'pt-BR';
    // voz de reserva acompanha a intensidade: cena grande = mais
    // rápida, aguda e alta; cena pequena = tranquila
    const vi = { 1: { pitch: 1.0, rate: 1.22, vol: .95 }, 2: { pitch: 1.1, rate: 1.32, vol: 1 }, 3: { pitch: 1.24, rate: 1.45, vol: 1 } }[intensidade] || { pitch: 1.0, rate: 1.22, vol: .95 };
    u.volume = Math.min(1, PARAM.volume * vi.vol + .08);
    u.pitch = vi.pitch; u.rate = vi.rate;
    const v = vozTTS(); if (v) u.voice = v;
    let feito = false;
    const fim = () => { if (!feito) { feito = true; resolve(); } };
    u.onend = fim; u.onerror = fim;
    setTimeout(fim, timeoutMs);
    try { speechSynthesis.speak(u); } catch { fim(); }
  });
}
function tocaAudioServidor(url, timeoutMs, intensidade = 1) {
  return new Promise((resolve) => {
    let feito = false;
    const fim = (ok) => { if (!feito) { feito = true; cleanup(); resolve(ok); } };
    const cleanup = () => {
      audioEl.onended = null; audioEl.onerror = null;
      clearTimeout(timer);
    };
    const timer = setTimeout(() => { try { audioEl.pause(); } catch { /* ok */ } fim('timeout'); }, timeoutMs);
    audioEl.onended = () => fim('ok');
    audioEl.onerror = () => fim('erro');
    audioEl.volume = Math.min(1, PARAM.volume * ({ 1: .92, 2: 1.05, 3: 1.18 }[intensidade] || 1));
    audioEl.src = url;
    audioEl.play().catch(() => fim('erro'));
  });
}
async function processaFalas() {
  if (falandoAgora) return;
  falandoAgora = true;
  while (filaFalas.length) {
    const f = filaFalas.shift();
    try { await tocaFala(f); } catch { /* uma fala ruim não trava a fila */ }
    if (f.id != null && souResponsavel() && sock) sock.emit('tocou', { id: f.id });
  }
  falandoAgora = false;
}
async function tocaFala(f) {
  // o Ortiz não fala: qualquer fala que não seja do streamer é ignorada
  if (f.quem !== 'streamer') return;
  const texto = String(f.texto || '');
  const intensidade = [1, 2, 3].includes(f.intensidade) ? f.intensidade : 1;
  const durEst = estimaDuracao(texto) / ({ 1: 1.1, 2: 1.2, 3: 1.32 }[intensidade] || 1.1);
  streamerFalando = true;
  ajustaVolumeASMR(); // ASMR abaixa para não cobrir a voz dele
  // streamer real: responde ao chat só por voz — nenhum texto na tela,
  // nem o comentário da pessoa nem o que ele diz. Só o microfone acende.
  $('facecam').classList.add('falando');
  $('facecam').classList.toggle('rindo', !!f.rindo);
  if (f.rindo) { // ri de olhos fechados por um instante
    const fc = $('facecam');
    fc.classList.add('olhos-fechados');
    setTimeout(() => fc.classList.remove('olhos-fechados'), 550);
    somRisada();
    // o Ortiz ri junto da zoeira do streamer (sem falar nada)
    if (!cenaRodando) tocaAnim('rindo', { segundos: 2.6, timeScale: 1.4 });
  }
  const inicio = performance.now();
  let tocouDeVerdade = false;
  if (somPermitido()) {
    const resultado = f.audio ? await tocaAudioServidor(f.audio, (durEst + 6) * 1000, intensidade) : 'erro';
    if (resultado === 'ok') tocouDeVerdade = true;
    else if (resultado === 'erro') { await tocaTTS(texto, intensidade, (durEst * 1.7 + 2.5) * 1000); tocouDeVerdade = true; }
  }
  const decorrido = (performance.now() - inicio) / 1000;
  // acelerado: se a voz tocou, a próxima fala entra quase na hora (sem a
  // pausa artificial antiga); só espera a estimativa se não saiu som
  await espera(tocouDeVerdade ? 60 : Math.max(300, (durEst - decorrido) * 1000));
  $('facecam').classList.remove('falando', 'rindo');
  streamerFalando = false;
  ajustaVolumeASMR();
  await espera(40);
}

// ---------------------------------------------------------------- piloto (pula sozinho)
let cenaRodando = null;
let festaRodando = null;
let festaPendente = false;
let pesoAposFesta = null;
function proximaPlataforma(plat) {
  const ordenadas = platPorX();
  const i = ordenadas.indexOf(plat);
  return ordenadas[Math.min(ordenadas.length - 1, i + 1)];
}
function plataformaAdiante(plat, n) {
  const ordenadas = platPorX();
  const i = ordenadas.indexOf(plat);
  return ordenadas[clamp(i + n, 0, ordenadas.length - 1)];
}
function pouso(plat, forca = 1) {
  plat.afundaVel -= (1.6 + gordura() * 3.2) * forca;
  explosaoParticulas(new THREE.Vector3(menino.pos.x, menino.pos.y + .12, menino.pos.z),
    { n: 16 + Math.floor(gordura() * 22), cor: 0xf3e2c7, tam: .16, vel: 1.5 + gordura(), vida: .8, espalhaY: .45 });
  somPouso();
  if (gordura() > .32) somRange();
  menino.agacha = .32;
  const pesado = menino.faseVisual >= 3;
  // o pulo mutante já termina pousando e levantando; pesado ganha o
  // reforço da aterrissagem pesada por cima do fim do clipe
  if (pesado) {
    tocaAnim('aterrissando_pesado', { segundos: .7, timeScale: 1.7, loop: false, fade: .12 });
  } else if (!temAnim('pulo_mutante')) {
    tocaAnim('aterrissando', { segundos: .65, timeScale: 1.8, loop: false, fade: .12, inicio: .42 });
  }
  if (gordura() > .62 && Math.random() < .45) {
    setTimeout(() => tocaAnim('equilibrando', { segundos: 1.1, timeScale: 1.45 }), 420);
  }
}
function comeComidaPlat(plat) {
  const tipoComida = plat.comida;
  const comida = plat.comidas[tipoComida];
  const kg = plat.comidaKg;
  if (comida) comida.visible = false;
  plat.comida = null;
  comeItem(tipoComida, 1);
  menino.felizAte = performance.now() + 3500;
  // ASMR da coleta: hambúrguer/batata têm som próprio; refri alterna
  somASMR(tipoComida);
  somMastigada(2);
  explosaoParticulas(new THREE.Vector3(menino.pos.x + .3, menino.pos.y + 1.55, menino.pos.z + .3),
    { n: 20, cor: 0xffd66b, tam: .11, vel: 1.3, vida: .8 });
  textoFlutuante(`+${kg.toFixed(2).replace('.', ',')} kg`,
    new THREE.Vector3(menino.pos.x + .4, menino.pos.y + 2.5, menino.pos.z));
  if (souResponsavel() && sock) sock.emit('comeu', { kg });
}
function iniciaPulo(alvo) {
  menino.de.copy(menino.pos);
  menino.para.set(alvo.g.position.x - .25, alvo.baseY, alvo.g.position.z + .1);
  menino.platAlvo = alvo;
  const dist = menino.de.distanceTo(menino.para);
  // duração casada com o clipe do pulo mutante (agacha, voa, pousa):
  // ele demora mais e voa mais baixo conforme engorda
  // ~1,6x mais rápido que antes (magrinho ~1,1 s, gordão ~1,45 s);
  // o timeScale do clipe é derivado daqui, então o pulo mutante
  // acelera junto, inteiro, sem corte nem câmera lenta
  menino.durPulo = (.95 + dist * .045) * (1 + gordura() * .28);
  menino.alturaPulo = 1.08 - gordura() * .24;
  menino.estado = 'pulando';
  menino.tEstado = 0;
  menino.agacha = .22;
  somPulo();
  const acaoPulo = glb.acoes.pulo_mutante;
  const tsPulo = acaoPulo ? acaoPulo.getClip().duration / menino.durPulo : 1;
  if (!tocaAnim('pulo_mutante', { segundos: menino.durPulo, timeScale: tsPulo, loop: false, fade: .18 })) {
    tocaAnim('parado_feliz', { segundos: menino.durPulo, timeScale: 1.1, fade: .15 });
  }
}
function atualizaPiloto(dt) {
  if (PARAM.foto) return; // print de validação: pose congelada
  if (cenaRodando || festaRodando) return;
  menino.tEstado += dt;
  if (menino.estado === 'parado') {
    // entediado se ficar muito tempo sem cena (sem pedir nada, só boceja)
    if (performance.now() - menino.ultimaCena > 90000 && performance.now() > menino.entediadoAte) {
      menino.entediadoAte = performance.now() + 45000;
      if (tocaAnim('parado_feliz', { segundos: 3.6, timeScale: .8 })) menino.espera += 3.2; // bocejo (sem clipe entediado no pacote)
    }
    if (menino.tEstado >= menino.espera) iniciaPulo(proximaPlataforma(menino.platAtual));
  } else if (menino.estado === 'pulando') {
    const k = clamp(menino.tEstado / menino.durPulo, 0, 1);
    menino.pos.lerpVectors(menino.de, menino.para, k);
    menino.pos.y = lerp(menino.de.y, menino.para.y, k) + Math.sin(k * Math.PI) * menino.alturaPulo;
    if (k >= 1) {
      menino.pos.copy(menino.para);
      menino.platAtual = menino.platAlvo;
      pouso(menino.platAtual);
      if (menino.platAtual.comida) {
        menino.estado = 'comendo'; menino.tEstado = 0; menino.espera = .62;
        comeComidaPlat(menino.platAtual);
      } else {
        menino.estado = 'parado'; menino.tEstado = 0;
        menino.espera = rnd(.28, .62) * (1 + gordura() * .22);
      }
    }
  } else if (menino.estado === 'comendo') {
    if (menino.tEstado >= menino.espera) {
      menino.estado = 'parado'; menino.tEstado = 0;
      menino.espera = rnd(.18, .42);
      if (menino.faseVisual >= 2) tocaAnim('andando_feliz', { segundos: .8, timeScale: 1.45 });
    }
  }
}

// ---------------------------------------------------------------- cenas dos presentes
const cenaProps = new THREE.Group();
scene.add(cenaProps);
const filaCenas = [];
function limpaProps() {
  while (cenaProps.children.length) cenaProps.remove(cenaProps.children[0]);
}
function enfileiraCena(c) {
  if (c.peso && !festaPendente && !festaRodando) {
    atualizaBalanca(c.peso);
    menino.kgServidor = c.peso.kg;
  }
  filaCenas.push(c);
  processaCenas();
}
function umaVez(c, chave, cond, fn) {
  if (cond && !c.feito.has(chave)) { c.feito.add(chave); fn(); }
}
function mostraChipCena(c) {
  const el = $('balao-cena');
  const arroba = (c.arroba || c.nome || '').replace(/^@/, '');
  if (!arroba && !c.foto) { el.classList.remove('mostra'); return; }
  el.textContent = '';
  const foto = document.createElement('span'); foto.className = 'foto';
  preencheFoto(foto, c.foto, arroba || c.nome);
  const nome = document.createElement('span'); nome.className = 'contorno';
  nome.textContent = '@' + (arroba || c.nome);
  const pres = document.createElement('span'); pres.className = 'presente';
  preenchePresente(pres, c.presenteImg, (CENAS[c.cena] || {}).icone || '🍔');
  el.append(foto, nome, pres);
  if (c.qtd > 1) {
    const q = document.createElement('span'); q.className = 'qtd contorno'; q.textContent = `x${c.qtd}`; el.appendChild(q);
  }
  if (c.kg) {
    const p = document.createElement('span');
    p.className = 'kg contorno' + (c.kg < 0 ? ' neg' : '');
    p.textContent = `${c.kg > 0 ? '+' : ''}${c.kg} kg`;
    el.appendChild(p);
  }
  el.classList.add('mostra');
}
function textoKgCena(c) {
  const kg = c.dados.kg || 0;
  if (!kg) return;
  textoFlutuante(`${kg > 0 ? '+' : ''}${kg} kg`,
    new THREE.Vector3(menino.pos.x + .4, menino.pos.y + 2.7, menino.pos.z),
    kg < 0 ? '#dc2626' : '#16a34a');
}
function particulasBoca(n = 22, cor = 0xffd66b) {
  explosaoParticulas(new THREE.Vector3(menino.pos.x + .35, menino.pos.y + 1.6, menino.pos.z + .35),
    { n, cor, tam: .12, vel: 1.5, vida: .9 });
}
// pula em arco até um ponto (dentro das cenas)
function arcoCena(c, de, para, t0, dur, altura) {
  const k = clamp((c.t - t0) / dur, 0, 1);
  if (k <= 0) return 0;
  menino.pos.lerpVectors(de, para, k);
  menino.pos.y = lerp(de.y, para.y, k) + Math.sin(k * Math.PI) * altura;
  return k;
}
const CENAS_IMPL = {
  gigante: {
    inicio(c) {
      c.burger = hamburguer(2.7);
      c.alvoX = menino.platAtual.g.position.x + 1.55;
      c.baseY = menino.platAtual.baseY;
      c.burger.position.set(c.alvoX, c.baseY + 7.5, menino.platAtual.g.position.z + .2);
      cenaProps.add(c.burger);
      c.de = menino.pos.clone();
      c.para = new THREE.Vector3(c.alvoX - 1.05, c.baseY, menino.platAtual.g.position.z + .15);
      tocaAnim('comemorando', { segundos: 1.4, timeScale: 1.6 });
      somSurpresaPam({ pamEm: 1.05, pamDur: 1.6 });
    },
    update(c) {
      const k = clamp(c.t / 1.15, 0, 1);
      c.burger.position.y = c.baseY + (1 - k * k) * 7.5 + Math.abs(Math.sin(k * Math.PI * 2)) * (1 - k) * .5;
      c.burger.rotation.y += .03;
      umaVez(c, 'caiu', c.t > 1.15, () => {
        somPouso(); somRange();
        explosaoParticulas(c.burger.position.clone().setY(c.baseY + .2),
          { n: 30, cor: 0xf3e2c7, tam: .17, vel: 2, vida: .9, espalhaY: .5 });
        somPulo();
        tocaAnim('correndo', { segundos: .9, timeScale: 1.25 });
      });
      arcoCena(c, c.de, c.para, 1.2, .85, 1.2);
      umaVez(c, 'come1', c.t > 2.1, () => { comeItem('burger', 2.6); somASMR('hamburguer'); somMastigada(3); particulasBoca(28); });
      umaVez(c, 'come2', c.t > 3.4, () => { somASMR('hamburguer'); somMastigada(3); particulasBoca(28); });
      if (c.t > 2.1 && c.t < 4.7) {
        const s = 2.7 * (1 - (c.t - 2.1) / 2.6 * .96);
        c.burger.scale.setScalar(Math.max(.08, s));
        c.burger.position.x = c.alvoX - (c.t - 2.1) * .18;
      }
      umaVez(c, 'fim', c.t > 4.7, () => {
        c.burger.visible = false; textoKgCena(c); somPlim();
        tocaAnim('palmas', { segundos: 1.2, timeScale: 1.1 });
        menino.felizAte = performance.now() + 4000;
      });
    },
  },
  chuva: {
    inicio(c) {
      somChuvaBatata();
      somSurpresaPam({ pamEm: .9, pamDur: 3.4 });
      c.batatas = [];
      for (let i = 0; i < 20; i++) {
        const b = batataFrita(rnd(.8, 1.15));
        b.position.set(menino.pos.x + rnd(-2.4, 2.4), menino.pos.y + rnd(3, 8), menino.pos.z + rnd(-.8, .8));
        b.userData.vel = rnd(2.2, 3.6);
        cenaProps.add(b); c.batatas.push(b);
      }
      c.centroX = menino.pos.x;
      c.baseY = menino.platAtual.baseY;
      tocaAnim('correndo', { segundos: 5.6, timeScale: 1.35 });
    },
    update(c, dt) {
      menino.pos.x = c.centroX + Math.sin(c.t * 2.1) * 1.25;
      menino.pos.y = c.baseY + Math.abs(Math.sin(c.t * 6.5)) * .16;
      menino.dirY = .55 + Math.cos(c.t * 2.1) * .5;
      for (const b of c.batatas) {
        b.position.y -= b.userData.vel * dt;
        b.rotation.y += dt * 3; b.rotation.z += dt * 1.4;
        if (b.position.y < c.baseY + .25) {
          if (Math.abs(b.position.x - menino.pos.x) < .8) {
            particulasBoca(10, 0xffd66b);
            somASMR('batata', { intervaloMin: .65 });
            if (Math.random() < .35) somMastigada(1);
          }
          b.position.set(c.centroX + rnd(-2.4, 2.4), c.baseY + rnd(4.5, 7.5), menino.pos.z + rnd(-.8, .8));
        }
      }
      // toques ASMR ritmados acompanhando a comilança na chuva
      umaVez(c, 'asmr1', c.t > .45, () => { comeItem('batata', .8); somASMR('batata'); });
      umaVez(c, 'asmr2', c.t > 1.75, () => somASMR('batata'));
      umaVez(c, 'chuva2', c.t > 2.6, () => somChuvaBatata());
      umaVez(c, 'asmr3', c.t > 3.05, () => { comeItem('batata', .8); somASMR('batata'); });
      umaVez(c, 'asmr4', c.t > 4.35, () => somASMR('batata'));
      umaVez(c, 'fim', c.t > 5.6, () => {
        textoKgCena(c); somPlim(); comeItem('batata', 1.2); somASMR('batata'); somMastigada(2);
        menino.felizAte = performance.now() + 4000;
        menino.pos.x = c.centroX; menino.pos.y = c.baseY; menino.dirY = .55;
      });
    },
  },
  trampolim: {
    inicio(c) {
      c.tramp = trampolim();
      c.tramp.position.set(menino.platAtual.g.position.x + 1.35, menino.platAtual.baseY, menino.platAtual.g.position.z + .1);
      cenaProps.add(c.tramp);
      c.de = menino.pos.clone();
      c.noTramp = new THREE.Vector3(c.tramp.position.x, menino.platAtual.baseY + .45, c.tramp.position.z);
      c.platDestino = plataformaAdiante(menino.platAtual, 3);
      c.para = new THREE.Vector3(c.platDestino.g.position.x - .25, c.platDestino.baseY, c.platDestino.g.position.z + .1);
      c.lanchesAr = [];
      for (let i = 0; i < 5; i++) {
        const b = hamburguer(1.05);
        const k = .18 + i * .16;
        b.position.lerpVectors(c.noTramp, c.para, k);
        b.position.y = lerp(c.noTramp.y, c.para.y, k) + Math.sin(k * Math.PI) * 4.6 + .4;
        cenaProps.add(b); c.lanchesAr.push(b);
      }
      somPulo();
      tocaAnim('correndo', { segundos: 1, timeScale: 1.3 });
    },
    update(c) {
      arcoCena(c, c.de, c.noTramp, 0, .85, 1.1);
      umaVez(c, 'pisa', c.t > .85, () => {
        c.tramp.userData.lona.scale.y = .3;
        somRange();
        tocaAnim('equilibrando', { segundos: .7, timeScale: 1.4 });
      });
      umaVez(c, 'voa', c.t > 1.35, () => {
        c.tramp.userData.lona.scale.y = 1.6;
        somTrampolim(); somPulo();
        tocaAnim('caindo', { segundos: 2.6, timeScale: 1.5 });
        if (!temAnim('caindo')) tocaAnim('correndo', { segundos: 2.6, timeScale: 1.1 });
      });
      if (c.t > 1.35) {
        const k = arcoCena(c, c.noTramp, c.para, 1.35, 2.7, 4.6);
        menino.dirY = .55 + Math.sin(k * Math.PI) * .4;
        c.lanchesAr.forEach((b, i) => {
          b.rotation.y += .05;
          b.position.y += Math.sin(c.t * 4 + i) * .003;
          if (b.visible && menino.pos.distanceTo(b.position) < 1.15) {
            b.visible = false;
            particulasBoca(16); comeItem('burger', .55); somASMR('hamburguer', { intervaloMin: .45 }); somMastigada(1); somPlim();
          }
        });
      }
      umaVez(c, 'pousa', c.t > 4.05, () => {
        menino.platAtual = c.platDestino;
        menino.pos.copy(c.para); menino.dirY = .55;
        pouso(c.platDestino, 1.5);
        textoKgCena(c);
        tocaAnim('comemorando', { segundos: 1.8, timeScale: 1.2 });
        menino.felizAte = performance.now() + 4000;
      });
    },
  },
  salada: {
    inicio(c) {
      somSalada();
      c.salada = saladaGigante(1.25);
      c.baseY = menino.platAtual.baseY;
      c.salada.position.set(menino.pos.x - 4.6, c.baseY + .4, menino.pos.z);
      cenaProps.add(c.salada);
      c.de = menino.pos.clone();
      c.platDestino = proximaPlataforma(menino.platAtual);
      c.para = new THREE.Vector3(c.platDestino.g.position.x - .3, c.platDestino.baseY, c.platDestino.g.position.z + .1);
      tocaAnim('susto', { segundos: 1.2, timeScale: 1.6 });
    },
    update(c) {
      // salada persegue quicando
      const alvoSalada = c.t < 3.6 ? menino.pos.x - 1.35 : menino.pos.x - 5.5;
      c.salada.position.x = lerp(c.salada.position.x, alvoSalada, .045);
      c.salada.position.y = c.baseY + Math.abs(Math.sin(c.t * 5.2)) * .55;
      c.salada.rotation.z = Math.sin(c.t * 5.2) * .14;
      if (c.t > .7 && c.t < 2.5) {
        const k = clamp((c.t - .7) / 1.8, 0, 1);
        menino.pos.lerpVectors(c.de, c.para, k);
        menino.pos.y = lerp(c.de.y, c.para.y, k) + Math.abs(Math.sin(c.t * 7)) * .22;
        umaVez(c, 'corre', c.t > .75, () => tocaAnim('correndo', { segundos: 1.8, timeScale: 1.5 }));
      }
      umaVez(c, 'tropeca', c.t > 2.5, () => {
        somTropeco();
        if (!tocaAnim('tropecando', { segundos: 1.15, timeScale: 1.05, loop: false })) {
          tocaAnim('escorregando', { segundos: 1.15, timeScale: 1.4, loop: false });
        }
      });
      umaVez(c, 'escorrega', c.t > 3.6, () => {
        somTropeco(); somPouso();
        explosaoParticulas(menino.pos.clone().setY(menino.pos.y + .15),
          { n: 24, cor: 0xf3e2c7, tam: .16, vel: 1.8, vida: .9, espalhaY: .4 });
        tocaAnim('escorregando', { segundos: 1.3, timeScale: 1.5, loop: false });
        textoKgCena(c);
      });
      umaVez(c, 'bravo', c.t > 4.9, () => {
        menino.platAtual = c.platDestino;
        menino.pos.copy(c.para);
        tocaAnim('bravo', { segundos: 1.5, timeScale: 1.8 });
        setTimeout(() => tocaAnim('rindo', { segundos: 2.2, timeScale: 1.5 }), 1600);
      });
    },
  },
  combo: {
    inicio(c) {
      c.mesa = mesaCombo();
      c.baseY = menino.platAtual.baseY;
      c.mesa.position.set(menino.platAtual.g.position.x + 1.75, c.baseY, menino.platAtual.g.position.z);
      cenaProps.add(c.mesa);
      c.de = menino.pos.clone();
      c.para = new THREE.Vector3(c.mesa.position.x - 1.45, c.baseY, menino.platAtual.g.position.z + .1);
      tocaAnim('comemorando', { segundos: 1.5, timeScale: 1.7 });
      somPlim();
      somGrande({ pamEm: 1.45, pamDur: 2.4 });
    },
    update(c) {
      arcoCena(c, c.de, c.para, .5, .9, 1.15);
      umaVez(c, 'chega', c.t > 1.4, () => { comeItem('burger', 4.2); somASMR('hamburguer'); somMastigada(3); });
      c.mesa.userData.itens.forEach((item, i) => {
        const t0 = 1.5 + i * .85;
        if (c.t > t0 && item.visible) {
          comeItem(['burger', 'batata', 'refri'][i % 3], .9);
          const s = Math.max(.05, 1.05 * (1 - (c.t - t0) / .8));
          item.scale.setScalar(s);
          if (c.t > t0 + .8) {
            item.visible = false;
            particulasBoca(18); somASMR(i % 2 ? 'batata' : 'hamburguer', { intervaloMin: .5 }); somMastigada(2);
          }
        }
      });
      umaVez(c, 'palmas', c.t > 5.9, () => {
        textoKgCena(c); somFanfarra(); confeteDOM(50);
        tocaAnim('palmas', { segundos: 1.3, timeScale: 1.1 });
        menino.felizAte = performance.now() + 5000;
      });
      umaVez(c, 'danca', c.t > 7.1, () => dancaSorteada(1.6));
    },
  },
  rei: {
    inicio(c) {
      c.rei = hamburguer(3.6);
      // coroa de pecinhas no topo
      const coroa = new THREE.Group();
      const aroC = cil(.34, .38, .22, 0xffd66b, 0, 0, 0, 14); coroa.add(aroC);
      for (let i = 0; i < 6; i++) {
        const a = i / 6 * Math.PI * 2;
        const ponta = new THREE.Mesh(new THREE.ConeGeometry(.09, .3, 6), M(0xffc02e));
        ponta.position.set(Math.cos(a) * .33, .24, Math.sin(a) * .33);
        ponta.castShadow = true; coroa.add(ponta);
        coroa.add(bola(.05, 0xe23b2e, Math.cos(a) * .37, .02, Math.sin(a) * .37));
      }
      coroa.position.y = .72; coroa.rotation.z = .16;
      c.rei.add(coroa);
      c.alvoX = menino.platAtual.g.position.x + 1.95;
      c.baseY = menino.platAtual.baseY;
      c.rei.position.set(c.alvoX, c.baseY + 8.5, menino.platAtual.g.position.z + .1);
      cenaProps.add(c.rei);
      c.de = menino.pos.clone();
      c.para = new THREE.Vector3(c.alvoX - 1.5, c.baseY, menino.platAtual.g.position.z + .1);
      tocaAnim('comemorando', { segundos: 1.6, timeScale: 1.5 });
      somFanfarra();
      somGrande({ pamEm: 1.25, pamDur: 2.4, volume: 1.1 });
    },
    update(c) {
      const k = clamp(c.t / 1.3, 0, 1);
      if (c.t < 2.6) {
        c.rei.position.y = c.baseY + (1 - k * k) * 8.5 + Math.abs(Math.sin(k * Math.PI * 2)) * (1 - k) * .6;
        c.rei.rotation.y = Math.sin(c.t * 1.4) * .25;
      }
      umaVez(c, 'caiu', c.t > 1.3, () => {
        somPouso(); somRange(); somQuebra();
        explosaoParticulas(c.rei.position.clone().setY(c.baseY + .2),
          { n: 42, cor: 0xf3e2c7, tam: .19, vel: 2.6, vida: 1, espalhaY: .5 });
        confeteDOM(60);
        somPulo();
        tocaAnim('correndo', { segundos: .9, timeScale: 1.3 });
      });
      arcoCena(c, c.de, c.para, 1.4, .9, 1.25);
      umaVez(c, 'abraco', c.t > 2.35, () => {
        menino.abracando = 1.1;
        tocaAnim('palmas', { segundos: 1.1, timeScale: 1.1 });
        explosaoParticulas(new THREE.Vector3(menino.pos.x + .8, menino.pos.y + 1.8, menino.pos.z + .3),
          { n: 24, cor: 0xff8fab, tam: .14, vel: 1.4, vida: 1 });
      });
      umaVez(c, 'come1', c.t > 3.5, () => { comeItem('burger', 3.4); somASMR('hamburguer', { volume: 1.08 }); somMastigada(3); particulasBoca(34); });
      umaVez(c, 'come2', c.t > 5.2, () => { somASMR('hamburguer', { volume: 1.08 }); somMastigada(3); particulasBoca(34); });
      umaVez(c, 'come3', c.t > 6.15, () => somASMR('hamburguer', { volume: .95 }));
      if (c.t > 3.5 && c.t < 6.9) {
        const s = 3.6 * (1 - (c.t - 3.5) / 3.4 * .97);
        c.rei.scale.setScalar(Math.max(.08, s));
        c.rei.position.x = c.alvoX - (c.t - 3.5) * .22;
      }
      umaVez(c, 'fim', c.t > 6.9, () => {
        c.rei.visible = false; textoKgCena(c); somFanfarra(); confeteDOM(80);
        menino.felizAte = performance.now() + 6000;
      });
      umaVez(c, 'danca', c.t > 7.3, () => dancaSorteada(2));
    },
  },
  lanche: {
    inicio(c) {
      c.lanche = hamburguer(1.7);
      c.alvoX = menino.platAtual.g.position.x + 1.3;
      c.baseY = menino.platAtual.baseY;
      c.lanche.position.set(c.alvoX, c.baseY + 6, menino.platAtual.g.position.z + .2);
      cenaProps.add(c.lanche);
      c.de = menino.pos.clone();
      c.para = new THREE.Vector3(c.alvoX - .85, c.baseY, menino.platAtual.g.position.z + .15);
      somPlim();
      if ((c.dados.kg || 0) >= 15) somGrande({ pamEm: .95, pamDur: 1.8 });
      else somSurpresaPam({ pamEm: .95, pamDur: 1.4, volume: .85 });
    },
    update(c) {
      const k = clamp(c.t / 1, 0, 1);
      c.lanche.position.y = c.baseY + (1 - k * k) * 6;
      c.lanche.rotation.y += .04;
      umaVez(c, 'caiu', c.t > 1, () => { somPouso(); somPulo(); tocaAnim('correndo', { segundos: .8, timeScale: 1.25 }); });
      arcoCena(c, c.de, c.para, 1.05, .8, 1.1);
      umaVez(c, 'come', c.t > 1.9, () => { comeItem('burger', 1.8); somASMR('hamburguer'); somMastigada(3); particulasBoca(24); });
      umaVez(c, 'come2', c.t > 2.85, () => somASMR('hamburguer', { volume: .9 }));
      if (c.t > 1.9 && c.t < 3.7) {
        c.lanche.scale.setScalar(Math.max(.07, 1.7 * (1 - (c.t - 1.9) / 1.8 * .96)));
      }
      umaVez(c, 'fim', c.t > 3.7, () => {
        c.lanche.visible = false; textoKgCena(c); somPlim();
        menino.felizAte = performance.now() + 3500;
      });
    },
  },
};
function processaCenas() {
  if (cenaRodando || festaRodando || !filaCenas.length) return;
  const dados = filaCenas.shift();
  const impl = CENAS_IMPL[dados.cena] || { inicio() {}, update() {} };
  cenaRodando = { dados, chave: dados.cena, impl, t: 0, dur: DUR_CENA[dados.cena] || 6, feito: new Set() };
  menino.ultimaCena = performance.now();
  document.body.classList.add('cena-ativa');
  mostraChipCena(dados);
  try { impl.inicio(cenaRodando); } catch (e) { console.warn('cena', dados.cena, e); }
}
function encerraCena() {
  const c = cenaRodando;
  if (!c) return;
  cenaRodando = null;
  limpaProps();
  document.body.classList.remove('cena-ativa');
  $('balao-cena').classList.remove('mostra');
  // volta ao piloto na plataforma mais perto (à frente se ficou entre duas)
  const ordenadas = platPorX();
  menino.platAtual = ordenadas.find((p) => p.g.position.x >= menino.pos.x - 1.2) || ordenadas[ordenadas.length - 1];
  menino.estado = 'parado'; menino.tEstado = 0; menino.espera = .45;
  menino.dirY = .55; menino.comendo = 0; menino.abracando = 0;
  if (c.dados.id != null && souResponsavel() && sock) sock.emit('cenaFim', { id: c.dados.id });
  if (festaPendente && !filaCenas.length) setTimeout(iniciaFesta, 320);
  else setTimeout(processaCenas, 320);
}

// ---------------------------------------------------------------- festa da meta (130 kg)
function iniciaFesta() {
  if (festaRodando || cenaRodando) return;
  festaPendente = false;
  festaRodando = { t: 0, feito: new Set(), plat: menino.platAtual, baseY: menino.platAtual.baseY };
  document.body.classList.add('cena-ativa');
  somFanfarra(); somFesta(); confeteDOM(160);
  // pulo de escudo abre a festa; se faltar, comemora direto
  if (!tocaAnim('pulo_escudo', { segundos: .95, timeScale: 1.05, loop: false, fade: .15 })) {
    if (!tocaAnim('comemorando', { segundos: 3.1, timeScale: 1.1 })) dancaSorteada(3.1);
  }
  mostraStatus('ELE VIROU O GORDÃO! 🎉', true, 6000);
}
function atualizaFesta(dt) {
  const f = festaRodando;
  if (!f) return;
  f.t += dt;
  const uma = (chave, cond, fn) => umaVez(f, chave, cond, fn);
  uma('comemora', f.t > .95, () => {
    if (!tocaAnim('comemorando', { segundos: 2.2, timeScale: 1.1 })) dancaSorteada(2.2);
  });
  uma('danca', f.t > 1.9, () => { dancaSorteada(1.8); confeteDOM(90); somFesta(); });
  uma('range', f.t > 3.1, () => {
    somRange();
    tocaAnim('equilibrando', { segundos: 1, timeScale: 1.3 });
    f.plat.afundaVel -= 3.5;
  });
  uma('susto', f.t > 3.9, () => {
    somQuebra();
    tocaAnim('susto', { segundos: .9, timeScale: 1.7 });
    explosaoParticulas(new THREE.Vector3(f.plat.g.position.x, f.baseY, f.plat.g.position.z),
      { n: 46, cor: 0x8a5a33, tam: .2, vel: 2.8, vida: 1.1, espalhaY: .6 });
  });
  if (f.t > 3.9 && f.t < 6.4) {
    // plataforma quebra e afunda girando
    const k = (f.t - 3.9) / 2.5;
    f.plat.g.position.y = f.baseY - k * k * 4.5;
    f.plat.g.rotation.z = k * .85;
    f.plat.g.rotation.x = k * .4;
  }
  uma('cai', f.t > 4.35, () => {
    somQueda();
    if (!tocaAnim('caindo', { segundos: 1.1, timeScale: 2.2 })) menino.caindo = 1.1;
    f.yQueda = menino.pos.y;
  });
  if (f.t > 4.35 && f.t < 5.45) {
    const k = (f.t - 4.35) / 1.1;
    menino.pos.y = f.yQueda - k * k * 3.4;
    menino.dirY = .55 + Math.sin(k * 9) * .3;
  }
  uma('bunda', f.t > 5.45, () => {
    somBunda(); somRange();
    explosaoParticulas(new THREE.Vector3(menino.pos.x, menino.pos.y + .15, menino.pos.z),
      { n: 60, cor: 0xf3e2c7, tam: .22, vel: 3, vida: 1.2, espalhaY: .5 });
    confeteDOM(70);
    menino.agacha = .5;
    // rodada nova: volta a ficar magrinho
    if (pesoAposFesta) { atualizaBalanca(pesoAposFesta); menino.kgServidor = pesoAposFesta.kg; pesoAposFesta = null; }
    else menino.kgServidor = PESO_INICIAL;
  });
  uma('levanta', f.t > 6.3, () => {
    tocaAnim('levantando', { segundos: 2.2, timeScale: 2 });
    if (!temAnim('levantando')) tocaAnim('parado_feliz', { segundos: 2 });
  });
  if (f.t > 8.6) {
    // plataforma nova (a quebrada recicla) e ele volta pro jogo magrinho
    const ordenadas = platPorX();
    const nova = ordenadas.find((p) => p !== f.plat && p.g.position.x > f.plat.g.position.x) || ordenadas[ordenadas.length - 1];
    menino.platAtual = nova;
    menino.pos.set(nova.g.position.x - .25, nova.baseY, nova.g.position.z + .1);
    menino.dirY = .55;
    menino.estado = 'parado'; menino.tEstado = 0; menino.espera = .55;
    menino.kgVisual = PESO_INICIAL;
    aplicaPesoVisual(true);
    festaRodando = null;
    document.body.classList.remove('cena-ativa');
    setTimeout(processaCenas, 280);
  }
}

// ---------------------------------------------------------------- socket
let sock = null;
function recebePeso(peso, bateu, novaRodada) {
  if (!peso) return;
  if (bateu) {
    atualizaBalanca(peso);
    menino.kgServidor = peso.kg;
    festaPendente = true;
    if (!cenaRodando && !filaCenas.length && !festaRodando) setTimeout(iniciaFesta, 450);
    return;
  }
  if (novaRodada || festaPendente || festaRodando) { pesoAposFesta = peso; return; }
  atualizaBalanca(peso);
  menino.kgServidor = peso.kg;
}
function conecta() {
  if (!window.io) { mostraStatus('Sem servidor: só o cenário (abra pelo servidor do jogo)', false, 9000); return; }
  sock = window.io();
  sock.on('connect', () => {
    sock.emit('iniciar', { usuario: PARAM.usuario, teste: PARAM.teste, voz: PARAM.voz });
    mostraStatus(PARAM.teste ? 'Modo teste conectado 🧪' : 'Conectado ao servidor ✓');
  });
  sock.on('disconnect', () => mostraStatus('Conexão caiu… tentando de novo', false, 0));
  sock.on('connect_error', () => mostraStatus('Não consegui falar com o servidor', false, 8000));
  sock.on('status', (s) => { if (s && s.texto) mostraStatus(s.texto, s.ok !== false); });
  sock.on('papel', (p) => {
    papelConhecido = true;
    papelVoz = !!(p && p.voz);
    if (!papelVoz) {
      try { audioEl.pause(); } catch { /* ok */ }
      if (window.speechSynthesis) speechSynthesis.cancel();
      mostraStatus('Esta tela é só imagem (a voz sai em outra tela)', true, 6000);
    }
  });
  sock.on('estado', (e) => {
    if (!e) return;
    if (e.peso) recebePeso(e.peso, false, false);
    if (e.live) {
      if (e.live.conectado) mostraStatus(`Live conectada: @${(e.live.usuario || PARAM.usuario || '').replace(/^@/, '')} 🔴`);
      else if (!PARAM.teste) mostraStatus('Aguardando a live entrar no ar…', true, 7000);
    }
  });
  sock.on('peso', (m) => { if (m) recebePeso(m.peso, !!m.bateu, !!m.novaRodada); });
  sock.on('cena', (c) => { if (c && c.cena) enfileiraCena(c); });
  sock.on('fala', (f) => { if (f && f.texto) { filaFalas.push(f); processaFalas(); } });
  sock.on('social', (s) => { if (s) coracoes(s.tipo, s.qtd); });
}

// ---------------------------------------------------------------- animação do menino
function animBase() {
  if (!glb.carregou || performance.now() < glb.overrideAte) return;
  if (festaRodando || cenaRodando) return;
  const f = gordura();
  if (menino.estado === 'pulando') {
    if (!temAnim('pulo_mutante')) tocaAnim('parado_feliz', { timeScale: 1.1 });
  } else if (menino.estado === 'comendo' || performance.now() < menino.felizAte) {
    tocaAnim('parado_feliz', { timeScale: 1.35 });
  } else if (menino.faseVisual >= 2) {
    if (!tocaAnim('parado_feliz', { timeScale: 1.2 })) tocaAnim('andando_feliz', { timeScale: 1.2 });
  } else {
    tocaAnim('parado_feliz', { timeScale: 1.15 });
  }
}
// Overlay procedural sobre o GLB, aplicado após o mixer (ossos Mixamo).
// Só respiração, comer, abraço e queda de reserva: pulo, corrida
// e cenas vêm dos clipes de verdade.
const _euler = new THREE.Euler();
const _quat = new THREE.Quaternion();
function giraOsso(nome, x, y, z) {
  const o = glb.ossos[nome];
  if (!o) return;
  _quat.setFromEuler(_euler.set(x, y, z));
  o.quaternion.multiply(_quat);
}
function overlayProcedural(t) {
  if (!glb.carregou) return;
  const respira = Math.sin(t * 1.9);
  giraOsso('mixamorigSpine2', respira * .022, 0, 0);
  giraOsso('mixamorigLeftShoulder', respira * .02, 0, 0);
  giraOsso('mixamorigRightShoulder', respira * .02, 0, 0);
  if (menino.comendo > 0) {
    // mão direita levando o hambúrguer à boca, mastigando de boca cheia
    const mastiga = Math.sin(t * 15);
    giraOsso('mixamorigHead', .18 + mastiga * .11, Math.sin(t * 7.5) * .05, Math.sin(t * 7.5) * .05);
    // eixos calibrados em print: rotação positiva no antebraço dobrava
    // o cotovelo para trás do tronco e os braços SUMIAM ao comer; o
    // giro em Y do braço traz a mão para a frente, junto ao rosto
    giraOsso('mixamorigRightArm', -.30 - mastiga * .06, -1.35, -.10);
    giraOsso('mixamorigRightForeArm', -2.35 - mastiga * .18, 0, 0);
    giraOsso('mixamorigLeftArm', -.15, .35, .10);
    giraOsso('mixamorigLeftForeArm', -.70 - mastiga * .08, 0, 0);
    giraOsso('mixamorigSpine2', .12, 0, 0);
  } else if (menino.abracando > 0) {
    giraOsso('mixamorigLeftArm', -.35, 1.10, .15);
    giraOsso('mixamorigRightArm', -.35, -1.10, -.15);
    giraOsso('mixamorigLeftForeArm', -1.45, 0, 0);
    giraOsso('mixamorigRightForeArm', -1.45, 0, 0);
    giraOsso('mixamorigHead', .12, Math.sin(t * 3) * .12, Math.sin(t * 3) * .08);
  }
  if (menino.caindo > 0) {
    giraOsso('mixamorigLeftArm', Math.sin(t * 16) * .5, 0, 2.3 + Math.sin(t * 13) * .45);
    giraOsso('mixamorigRightArm', Math.cos(t * 15) * .5, 0, -2.3 - Math.cos(t * 12) * .45);
    giraOsso('mixamorigLeftUpLeg', Math.sin(t * 13) * .6, 0, 0);
    giraOsso('mixamorigRightUpLeg', Math.cos(t * 12) * .6, 0, 0);
    giraOsso('mixamorigLeftLeg', .6 + Math.sin(t * 11) * .4, 0, 0);
    giraOsso('mixamorigRightLeg', .6 + Math.cos(t * 10) * .4, 0, 0);
  }
  lancheMao.visible = menino.comendo > 0;
  orientaLancheMao(t);
}
// pecinhas: animação procedural completa (fallback sem GLB)
function animaPecinhas(t, dt) {
  if (!pecinhas.visible) return;
  const p = pecinhas.userData.partes;
  const pulando = menino.estado === 'pulando' || (cenaRodando && Math.abs(Math.sin(cenaRodando.t * 3)) > .92);
  const correndo = cenaRodando && ['chuva', 'salada'].includes(cenaRodando.chave);
  p.bracoE.rotation.set(0, 0, .16); p.bracoD.rotation.set(0, 0, -.16);
  p.pernaE.rotation.x = 0; p.pernaD.rotation.x = 0;
  p.cabecaG.rotation.set(0, Math.sin(t * .8) * .14, 0);
  p.tronco.rotation.set(0, 0, 0);
  let bobY = Math.sin(t * 2.2) * .02;
  if (menino.dancando > 0 || (festaRodando && festaRodando.t < 3.1)) {
    bobY = Math.abs(Math.sin(t * 6.5)) * .16;
    p.bracoE.rotation.z = 2.6 + Math.sin(t * 6.5) * .55;
    p.bracoD.rotation.z = -2.6 - Math.cos(t * 6.5) * .55;
    p.pernaE.rotation.x = Math.sin(t * 6.5) * .55;
    p.pernaD.rotation.x = -Math.sin(t * 6.5) * .55;
    p.tronco.rotation.z = Math.sin(t * 6.5) * .12;
    p.cabecaG.rotation.z = Math.sin(t * 6.5) * .16;
  } else if (menino.caindo > 0) {
    p.bracoE.rotation.z = 2.9 + Math.sin(t * 16) * .5;
    p.bracoD.rotation.z = -2.9 - Math.cos(t * 15) * .5;
    p.pernaE.rotation.x = Math.sin(t * 13) * .7;
    p.pernaD.rotation.x = Math.cos(t * 12) * .7;
  } else if (menino.comendo > 0) {
    p.cabecaG.rotation.x = .3 + Math.sin(t * 11) * .13;
    p.bracoD.rotation.x = -1.9 + Math.sin(t * 11) * .3;
    p.bracoE.rotation.x = -.5;
    p.tronco.rotation.x = .16;
    bobY = Math.abs(Math.sin(t * 5.5)) * .045;
  } else if (menino.abracando > 0) {
    p.bracoE.rotation.x = -1.35; p.bracoD.rotation.x = -1.35;
    p.bracoE.rotation.z = .7; p.bracoD.rotation.z = -.7;
    p.cabecaG.rotation.z = Math.sin(t * 3) * .12;
  } else if (correndo) {
    const passo = t * 11;
    bobY = Math.abs(Math.sin(passo)) * .09;
    p.pernaE.rotation.x = Math.sin(passo) * .85;
    p.pernaD.rotation.x = -Math.sin(passo) * .85;
    p.bracoE.rotation.x = -Math.sin(passo) * .75;
    p.bracoD.rotation.x = Math.sin(passo) * .75;
    p.tronco.rotation.x = .14;
  } else if (pulando) {
    p.bracoE.rotation.z = 2.75 + Math.sin(t * 9) * .3;
    p.bracoD.rotation.z = -2.75 - Math.sin(t * 9) * .3;
    p.pernaE.rotation.x = .45; p.pernaD.rotation.x = -.3;
    p.tronco.rotation.x = .1;
  } else {
    p.bracoE.rotation.x = Math.sin(t * 1.9) * .1;
    p.bracoD.rotation.x = -Math.sin(t * 1.9) * .1;
  }
  pecinhas.position.y = bobY;
  pecinhas.rotation.y = menino.dancando > 0 ? Math.sin(t * 3.2) * .7 : 0;
}

// ---------------------------------------------------------------- facecam viva
// fotos alinhadas do streamer (public/streamer-v3.b64 olhos abertos olhando
// p/ o jogo + streamer-fechado-v3.b64 olhos fechados; JPEG em base64 porque
// o push do GitHub só aceita texto); se falhar, fundo simples sem quebrar
(async () => {
  const fc = $('facecam'), img = $('st-foto'), imgFechado = $('st-foto-fechado');
  const carrega = async (arquivo, el) => {
    const r = await fetch(arquivo);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    el.src = `data:image/jpeg;base64,${(await r.text()).replace(/\s+/g, '')}`;
    await el.decode();
  };
  try {
    await carrega('streamer-v3.b64?v=3', img);
    console.log('[menino-lanche] foto do streamer carregada');
    carrega('streamer-fechado-v3.b64?v=3', imgFechado).catch((e) =>
      console.warn('[menino-lanche] foto de olhos fechados nao carregou:', e && e.message));
  } catch (e) {
    console.warn('[menino-lanche] foto do streamer nao carregou:', e && e.message);
    fc.classList.add('sem-foto');
    if (img) img.remove();
    if (imgFechado) imgFechado.remove();
  }
})();
// piscar natural a cada 2,5-5 s: crossfade rápido p/ a foto de olhos
// fechados (mesmo enquadramento, só os olhos mudam)
(function pisca() {
  setTimeout(() => {
    const fc = $('facecam');
    if (!fc.classList.contains('rindo') && !fc.classList.contains('olhos-fechados')) {
      fc.classList.add('piscando');
      setTimeout(() => fc.classList.remove('piscando'), 150);
      if (Math.random() < .18) { // piscada dupla ocasional
        setTimeout(() => {
          fc.classList.add('piscando');
          setTimeout(() => fc.classList.remove('piscando'), 150);
        }, 290);
      }
    }
    pisca();
  }, 2500 + Math.random() * 2500);
})();
setInterval(() => {
  const fc = $('facecam');
  if (fc.classList.contains('rindo') || fc.classList.contains('falando')) return;
  fc.classList.remove('olha-esq', 'olha-dir', 'acena', 'acenando');
  const r = Math.random();
  if (r < .3) fc.classList.add('olha-esq');
  else if (r < .6) fc.classList.add('olha-dir');
  else if (r < .78) fc.classList.add('acena');
  else if (r < .9) fc.classList.add('acenando');
  setTimeout(() => fc.classList.remove('olha-esq', 'olha-dir', 'acena', 'acenando'), 1600);
}, 4200);

// ---------------------------------------------------------------- modo teste
function emiteTeste(evento, dados) {
  if (sock) sock.emit(evento, dados);
  else mostraStatus('Teste só funciona conectado ao servidor', false, 5000);
}
if (PARAM.teste) {
  document.body.classList.add('modo-teste');
  const painel = document.createElement('div');
  painel.id = 'testes';
  const linhaCenas = document.createElement('div'); linhaCenas.className = 'linha';
  const linhaAcoes = document.createElement('div'); linhaAcoes.className = 'linha';
  CENAS_ORD.forEach((c, i) => {
    const b = document.createElement('button');
    b.textContent = `${i + 1}${c.icone || '🍔'}`;
    b.title = c.rotulo || c.chave;
    b.style.flex = '1 1 0';
    b.onclick = () => emiteTeste('testeCena', { cena: c.chave });
    linhaCenas.appendChild(b);
  });
  const input = document.createElement('input');
  input.placeholder = 'Comentário… (Enter)';
  const btnComentario = document.createElement('button');
  btnComentario.textContent = '💬'; btnComentario.title = 'Enviar comentário';
  const enviaComentario = () => {
    const texto = input.value.trim();
    if (!texto) return;
    input.value = '';
    emiteTeste('testeComentario', { texto });
  };
  btnComentario.onclick = enviaComentario;
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') enviaComentario(); });
  const btnPeso = document.createElement('button');
  btnPeso.textContent = '+10 kg';
  btnPeso.onclick = () => emiteTeste('testePeso', { kg: 10 });
  const btnReset = document.createElement('button');
  btnReset.textContent = '↺'; btnReset.title = 'Reset peso';
  btnReset.onclick = () => emiteTeste('testeResetPeso', {});
  linhaAcoes.append(input, btnComentario, btnPeso, btnReset);
  painel.append(linhaCenas, linhaAcoes);
  $('jogo').appendChild(painel);
  addEventListener('keydown', (e) => {
    if (e.target && e.target.tagName === 'INPUT') return;
    const n = Number(e.key);
    if (n >= 1 && n <= CENAS_ORD.length) emiteTeste('testeCena', { cena: CENAS_ORD[n - 1].chave });
  });
}

// ---------------------------------------------------------------- início
function comecar() {
  if (iniciado) return;
  iniciado = true;
  $('inicio').classList.add('some');
  try { audioCtx(); } catch { /* navegador sem áudio */ }
  if (window.speechSynthesis) speechSynthesis.getVoices();
  if (!PARAM.foto) conecta(); // foto de validação não mexe no servidor
}
$('inicio').addEventListener('click', comecar);
addEventListener('pointerdown', () => { if (iniciado) { try { audioCtx(); } catch { /* ok */ } } });
if (PARAM.auto) comecar();
atualizaBalanca({ kg: PESO_INICIAL, falta: PESO_META - PESO_INICIAL, faseNome: FASES_PESO[0].nome, rodada: 1 });
if (PARAM.kg !== null) { // peso fixo para print de validação (?kg=80&foto=1)
  menino.kgServidor = PARAM.kg;
  menino.kgVisual = PARAM.kg;
  aplicaPesoVisual(true);
  atualizaBalanca({ kg: PARAM.kg, falta: PESO_META - PARAM.kg, rodada: 1 });
}
if (PARAM.foto === 'pulo') {
  menino.estado = 'pulando'; menino.durPulo = 1; menino.tEstado = .5;
  menino.pos.set(.9, 1.15, 0);
} else if (PARAM.foto === 'comendo') {
  menino.estado = 'comendo'; menino.comendo = 9999; mostraLancheMao(PARAM.item || 'burger');
}
redimensiona();
camera.userData.dist = camera.userData.distAlvo;

// ---------------------------------------------------------------- laço principal
const relogio = new THREE.Clock();
let tGlobal = 0, proxPassarinho = 6;
const camAlvo = new THREE.Vector3(1.08, .98, 0); // já enquadrado no menino
function anima() {
  requestAnimationFrame(anima);
  const dt = Math.min(relogio.getDelta(), .05);
  tGlobal += dt;
  const t = tGlobal;

  atualizaPiloto(dt);
  if (cenaRodando) {
    cenaRodando.t += dt * RITMO_CENA;
    try { cenaRodando.impl.update(cenaRodando, dt * RITMO_CENA); } catch (e) { console.warn('cena update', e); }
    if (cenaRodando.t >= cenaRodando.dur) encerraCena();
  }
  atualizaFesta(dt * RITMO_FESTA);

  // peso visual persegue o do servidor (engorda durante a cena)
  const difKg = menino.kgServidor - menino.kgVisual;
  if (Math.abs(difKg) > .01) {
    const passo = clamp(difKg * dt * 1.15, -dt * 14, dt * 14);
    menino.kgVisual += Math.abs(passo) < Math.abs(difKg) ? passo : difKg;
    aplicaPesoVisual();
  }
  if (menino.comendo > 0) menino.comendo -= dt * 1.45;
  if (menino.dancando > 0) menino.dancando -= dt;
  if (menino.caindo > 0) menino.caindo -= dt;
  if (menino.abracando > 0) menino.abracando -= dt;

  // posição/agachada do menino
  meninoG.position.copy(menino.pos);
  meninoG.rotation.y = lerp(meninoG.rotation.y, menino.dirY, 1 - Math.exp(-dt * 10));
  let squash = 1;
  if (menino.agacha > 0) {
    menino.agacha -= dt;
    squash = 1 - Math.sin(clamp(menino.agacha / .32, 0, 1) * Math.PI) * (.1 + gordura() * .09);
  }
  const f = gordura();
  // escala geral discreta: o volume vem do shader, não de esticar o corpo
  corpoG.scale.set((1 + .16 * f) / Math.sqrt(squash), (1 - .03 * f) * squash, (1 + .10 * f) / Math.sqrt(squash));
  // inclinação para a frente durante o arco do pulo
  const inclinaAlvo = menino.estado === 'pulando' && !cenaRodando
    ? -.11 * Math.sin(clamp(menino.tEstado / menino.durPulo, 0, 1) * Math.PI) : 0;
  corpoG.rotation.z = lerp(corpoG.rotation.z, inclinaAlvo, 1 - Math.exp(-dt * 12));

  animBase();
  if (glb.mixer) glb.mixer.update(dt);
  // clipe sem trilha de quadril: balanço procedural para não deslizar
  // rígido (os do pacote já trazem o sobe-e-desce normalizado)
  if (glb.carregou && glb.pelvisRestPos && glb.ossos.mixamorigHips && !glb.comQuadril.has(glb.atual)) {
    const bob = glb.atual === 'corrida_bebada' ? Math.abs(Math.sin(t * 10.5)) * .05
      : Math.sin(t * 1.9) * .012;
    glb.ossos.mixamorigHips.position.set(
      glb.pelvisRestPos.x, glb.pelvisRestPos.y + bob, glb.pelvisRestPos.z);
  }
  if (glb.carregou) aplicaPesoVisual(); // escala dos ossos por cima do mixer
  overlayProcedural(t);
  animaPecinhas(t, dt);

  // plataformas: recicla atrás, balança/afunda, comida girando
  for (const plat of plataformas) {
    if (plat.g.position.x < menino.pos.x - 10 && (!festaRodando || festaRodando.plat !== plat)) {
      posicionaPlataforma(plat, proxX);
      proxX += ESPACO + rnd(-.3, .5);
    }
    // mola do afundamento
    const rigidez = 42, amort = 7;
    plat.afundaVel += (-plat.afunda * rigidez - plat.afundaVel * amort) * dt;
    plat.afunda += plat.afundaVel * dt;
    if (!festaRodando || festaRodando.plat !== plat || festaRodando.t < 3.9) {
      plat.g.position.y = plat.baseY + plat.afunda + Math.sin(t * .9 + plat.g.position.x * .7) * .045;
    }
    if (plat.comida) {
      const c = plat.comidas[plat.comida];
      c.rotation.y += dt * 1.6;
      c.position.y = .52 + Math.sin(t * 2.6 + plat.g.position.x) * .09;
    }
  }

  // céu/nuvens/passarinhos/pólen acompanham
  ceu.position.x = menino.pos.x;
  solMesh.position.x = menino.pos.x - 16;
  solLuz.position.set(menino.pos.x - 9, 15, 11);
  solLuz.target.position.set(menino.pos.x, 0, 0);
  for (const n of nuvens) {
    n.position.x += n.userData.vel * dt;
    if (n.position.x < menino.pos.x - 34) n.position.x = menino.pos.x + rnd(28, 36);
    if (n.position.x > menino.pos.x + 38) n.position.x = menino.pos.x - 32;
  }
  for (const p of passarinhos) {
    p.position.x += p.userData.vel * dt;
    p.position.y += Math.sin(t * 2 + p.userData.fase) * dt * .35;
    const batida = Math.sin(t * 11 + p.userData.fase) * .75;
    p.userData.pe.rotation.z = batida;
    p.userData.pd.rotation.z = -batida;
    if (p.position.x > menino.pos.x + 26) {
      p.position.x = menino.pos.x - rnd(20, 26);
      p.position.y = rnd(4.5, 8);
    }
  }
  polen.position.x = menino.pos.x + Math.sin(t * .22) * 1.2;
  polen.position.y = Math.sin(t * .35) * .3;
  if (iniciado && t > proxPassarinho) {
    proxPassarinho = t + rnd(5, 11);
    somPassarinho();
  }

  // partículas e textos flutuantes
  for (let i = particulasAtivas.length - 1; i >= 0; i--) {
    const pa = particulasAtivas[i];
    pa.t += dt;
    const pos = pa.pts.geometry.attributes.position;
    for (let j = 0; j < pa.v.length; j++) {
      pa.v[j][1] += pa.grav * dt;
      pos.array[j * 3] += pa.v[j][0] * dt;
      pos.array[j * 3 + 1] += pa.v[j][1] * dt;
      pos.array[j * 3 + 2] += pa.v[j][2] * dt;
    }
    pos.needsUpdate = true;
    pa.pts.material.opacity = .95 * (1 - pa.t / pa.vida);
    if (pa.t >= pa.vida) { scene.remove(pa.pts); particulasAtivas.splice(i, 1); }
  }
  for (let i = textosFlutuantes.length - 1; i >= 0; i--) {
    const tf = textosFlutuantes[i];
    tf.t += dt;
    tf.sp.position.y += dt * 1.05;
    tf.sp.material.opacity = 1 - clamp((tf.t - .9) / .7, 0, 1);
    if (tf.t > 1.6) { scene.remove(tf.sp); textosFlutuantes.splice(i, 1); }
  }

  // câmera perto, de lado/frente, acompanhando o menino (herói do
  // quadro); nas cenas/festa recua um pouco para caber o prop gigante
  const alvoX = menino.pos.x + 1.08;
  const alvoY = clamp(menino.pos.y, -2.6, 3.2) + .98;
  // suavização exponencial (independe do fps): acompanha o ritmo
  // novo sem tranco nem atraso
  camAlvo.x = lerp(camAlvo.x, alvoX, 1 - Math.exp(-dt * 5.4));
  camAlvo.y = lerp(camAlvo.y, alvoY, 1 - Math.exp(-dt * 4.4));
  const distAlvo = camera.userData.distAlvo * ((cenaRodando || festaRodando) ? 1.28 : 1);
  camera.userData.dist = lerp(camera.userData.dist, distAlvo, 1 - Math.exp(-dt * 3.4));
  camera.position.set(camAlvo.x - .55, camAlvo.y + 1.35, camera.userData.dist);
  camera.lookAt(camAlvo.x, camAlvo.y, 0);

  renderer.render(scene, camera);
}
window.__meninoDebug = { glb, menino, corpoG, pecinhas, camera, lancheMao, lanchesMao, sonsASMR, somASMR, somPulo, somSurpresaPam, somGrande, somFundo };
anima();
