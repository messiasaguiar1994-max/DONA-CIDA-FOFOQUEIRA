// ============================================================================
// DONA CIDA FOFOQUEIRA — cliente completo (Three.js + Socket.IO)
//
// Parâmetros da URL:
//   ?user=@arroba   live do TikTok que o servidor deve ouvir
//   ?auto=1         começa sem clique (para o TikTok LIVE Studio)
//   ?teste=1        mostra o painel de teste (sem isso ele NUNCA aparece)
//   ?voz=<id>       id de voz Fish repassado ao servidor no 'iniciar'
//   ?volume=0..1    volume geral (áudio do servidor, TTS e sons sintetizados)
//
// Modelos 3D opcionais (GLTF): se existirem em public/models/, substituem as
// pecinhas automaticamente; se der 404, segue com as pecinhas sem erro.
//   public/models/cida.glb     -> Dona Cida   (altura normalizada ~2.2)
//   public/models/vizinho.glb  -> vizinhos    (clonado p/ cada vizinho, ~1.75)
//   public/models/cachorro.glb -> cachorrinho (~0.75 de altura)
//   public/models/arvore.glb   -> árvores     (clonado, ~4.2 de altura)
// Clipes de animação reconhecidos pelo nome: andando/walk/run/correr e
// parado/idle/stand. Sem clipes, usa balanço procedural. O entregador e os
// demais props continuam de pecinhas.
//
// Protocolo Socket.IO: ver eventos 'iniciar'/'tocou'/'cenaFim'/'teste*' que
// o cliente emite e 'status'/'papel'/'estado'/'cena'/'fala'/'meta'/'social'
// que ele recebe. Só a tela com papel.voz toca áudio e emite tocou/cenaFim
// (se o servidor não mandar 'papel', a tela que iniciou assume esse papel).
// ============================================================================
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { CENAS, FASES_REFORMA } from '../presentes-mapa.js';

// ---------------------------------------------------------------- parâmetros
const qs = new URLSearchParams(location.search);
const PARAM = {
  usuario: (qs.get('user') || '').replace(/^@/, '').trim(),
  auto: qs.get('auto') === '1',
  teste: qs.get('teste') === '1',
  voz: qs.get('voz') || '',
  volume: (() => { const v = parseFloat(qs.get('volume') ?? '0.9'); return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : .9; })(),
};
// ordem do cardápio/teclas 1-7: da cena mais barata para a mais cara
const CENAS_ORD = Object.entries(CENAS)
  .map(([chave, c]) => ({ chave, ...c }))
  .sort((a, b) => (a.pontos || 0) - (b.pontos || 0));
const DUR_CENA = { interfone: 8, encomenda: 7.5, elevador: 9, cachorro: 9, vazamento: 8, churrasco: 9, festa: 10 };

// ---------------------------------------------------------------- utilidades
const rnd = (a, b) => a + Math.random() * (b - a);
const sorteia = (arr) => arr[Math.floor(Math.random() * arr.length)];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, k) => a + (b - a) * k;
const fmt = (n) => Math.round(n || 0).toLocaleString('pt-BR');
const M = (c, extra = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: .85, flatShading: true, ...extra });
function caixa(w, h, d, cor, x = 0, y = 0, z = 0, mat = null) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat || M(cor));
  m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; return m;
}
function bola(r, cor, x = 0, y = 0, z = 0, extra) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 12), M(cor, extra));
  m.position.set(x, y, z); m.castShadow = true; return m;
}
function cil(r1, r2, h, cor, x = 0, y = 0, z = 0, seg = 14, mat = null) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r1, r2, h, seg), mat || M(cor));
  m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; return m;
}
function plano(w, h, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  m.position.set(x, y, z); m.receiveShadow = true; return m;
}
// textura procedural em canvas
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
function placaTex(texto, fundo, corTexto, w = 512, h = 128) {
  return texCanvas(w, h, (g) => {
    g.fillStyle = fundo; g.fillRect(0, 0, w, h);
    g.strokeStyle = corTexto; g.lineWidth = 8; g.strokeRect(10, 10, w - 20, h - 20);
    g.fillStyle = corTexto; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `900 ${Math.floor(h * .44)}px Arial`;
    g.fillText(texto, w / 2, h / 2 + 2);
  });
}

// ---------------------------------------------------------------- renderer
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
document.getElementById('cena').appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xa8d4f0, 42, 110);
const camera = new THREE.PerspectiveCamera(52, 1, .1, 300);
function redimensiona() {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', redimensiona); redimensiona();
scene.add(new THREE.HemisphereLight(0xdff0ff, 0x8a7a5a, 1.0));
const solLuz = new THREE.DirectionalLight(0xfff2d8, 2.4);
solLuz.position.set(-14, 22, 14); solLuz.castShadow = true;
solLuz.shadow.mapSize.set(2048, 2048);
solLuz.shadow.camera.left = -20; solLuz.shadow.camera.right = 20;
solLuz.shadow.camera.top = 20; solLuz.shadow.camera.bottom = -20;
solLuz.shadow.camera.far = 70; solLuz.shadow.bias = -0.0006;
scene.add(solLuz);

// céu em gradiente (shader) + sol + nuvens fofas
{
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
  const solDisco = new THREE.Mesh(new THREE.CircleGeometry(5, 32),
    new THREE.MeshBasicMaterial({ color: '#fff3b0', fog: false, transparent: true, opacity: .95 }));
  solDisco.position.set(-38, 42, -95); solDisco.lookAt(0, 4, 20); scene.add(solDisco);
  const halo = new THREE.Mesh(new THREE.CircleGeometry(9.5, 32),
    new THREE.MeshBasicMaterial({ color: '#ffe98a', fog: false, transparent: true, opacity: .35 }));
  halo.position.copy(solDisco.position).z -= .5; halo.lookAt(0, 4, 20); scene.add(halo);
}
const nuvens = [];
for (let i = 0; i < 9; i++) {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1, flatShading: true, transparent: true, opacity: .92 });
  const n = 4 + Math.floor(Math.random() * 3);
  for (let j = 0; j < n; j++) {
    const b = new THREE.Mesh(new THREE.SphereGeometry(rnd(1.1, 2.3), 12, 9), mat);
    b.position.set(j * rnd(1.2, 1.9) - n * .8, rnd(-.3, .5), rnd(-.6, .6));
    b.scale.y = .55; g.add(b);
  }
  g.position.set(rnd(-55, 55), rnd(17, 27), rnd(-70, -34));
  g.userData.vel = rnd(.14, .4);
  scene.add(g); nuvens.push(g);
}
// passarinhos distantes (dois arcos que batem as asas)
const passaros = [];
for (let i = 0; i < 5; i++) {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({ color: '#33506b', side: THREE.DoubleSide });
  for (const sx of [-1, 1]) {
    const asa = new THREE.Mesh(new THREE.PlaneGeometry(.85, .22), mat);
    asa.position.x = sx * .42; asa.userData.sx = sx; g.add(asa);
  }
  g.position.set(rnd(-40, 40), rnd(13, 19), rnd(-45, -25));
  g.userData = { vel: rnd(1.2, 2.2), fase: rnd(0, 9) };
  scene.add(g); passaros.push(g);
}

const mundo = new THREE.Group(); scene.add(mundo);

// ---------------------------------------------------------------- chão
{
  const texGrama = texCanvas(256, 256, (g, w, h) => {
    ruidoTex('#5da844', ['#4e9b3a', '#6db84f', '#7bc950', '#3f7d2e'], 1400)(g, w, h);
    g.strokeStyle = '#3f7d2e'; g.globalAlpha = .5;
    for (let i = 0; i < 500; i++) { const x = rnd(0, w), y = rnd(0, h); g.beginPath(); g.moveTo(x, y); g.lineTo(x + rnd(-2, 2), y - rnd(3, 7)); g.stroke(); }
    g.globalAlpha = 1;
  }, 16, 16);
  const grama = plano(130, 95, new THREE.MeshStandardMaterial({ map: texGrama, roughness: 1 }), 0, -.02, 2);
  grama.rotation.x = -Math.PI / 2; mundo.add(grama);

  const texCalcada = texCanvas(256, 256, (g, w, h) => {
    ruidoTex('#c9c2b4', ['#b8b0a0', '#d8d2c4', '#a89f8e'], 700)(g, w, h);
    g.strokeStyle = 'rgba(90,80,65,.55)'; g.lineWidth = 4;
    for (let i = 0; i <= 2; i++) {
      g.beginPath(); g.moveTo(i * w / 2, 0); g.lineTo(i * w / 2, h); g.stroke();
      g.beginPath(); g.moveTo(0, i * h / 2); g.lineTo(w, i * h / 2); g.stroke();
    }
  }, 9, 6);
  const patio = plano(27, 19, new THREE.MeshStandardMaterial({ map: texCalcada, roughness: .95 }), 0, 0, 1.2);
  patio.rotation.x = -Math.PI / 2; mundo.add(patio);

  // gramado interno com canteiros nas laterais do pátio
  const texGrama2 = texGrama.clone(); texGrama2.repeat.set(6, 3); texGrama2.needsUpdate = true;
  for (const sx of [-1, 1]) {
    const faixa = plano(6.4, 15, new THREE.MeshStandardMaterial({ map: texGrama2, roughness: 1 }), sx * 10.2, .012, 2.6);
    faixa.rotation.x = -Math.PI / 2; mundo.add(faixa);
  }
  // caminho de pedras da portaria até a entrada do prédio
  for (let i = 0; i < 15; i++) {
    const pedra = cil(rnd(.62, .85), rnd(.7, .95), .09, sorteia(['#d8c9a3', '#cbb98f', '#e3d5b3']),
      Math.sin(i * 1.1) * .35 + (i % 2 ? .45 : -.45), .045, 9.6 - i * 1.12, 9);
    pedra.scale.z = .78; mundo.add(pedra);
  }
  // rua na frente + meio-fio + faixa de pedestre
  const texAsfalto = texCanvas(256, 256, ruidoTex('#4a4d52', ['#3c3f44', '#5a5e64', '#2f3237'], 1600), 14, 3);
  const rua = plano(130, 9, new THREE.MeshStandardMaterial({ map: texAsfalto, roughness: 1 }), 0, -.01, 15.6);
  rua.rotation.x = -Math.PI / 2; mundo.add(rua);
  mundo.add(caixa(60, .22, .4, '#e8e4da', 0, .11, 11.15)); // meio-fio
  for (let i = 0; i < 7; i++) {
    const faixa = plano(.85, 3.4, M('#f2f2f2', { roughness: .9 }), -3.6 + i * 1.2, .005, 13.4);
    faixa.rotation.x = -Math.PI / 2; mundo.add(faixa);
  }
  for (let i = 0; i < 12; i++) mundo.add(caixa(1.6, .02, .18, '#ffd66b', -26 + i * 4.6, .005, 17.6)); // linha da rua
}

// canteiros com flores
function canteiro(x, z, w = 3.4, d = 1.1, rotY = 0) {
  const g = new THREE.Group(); g.position.set(x, 0, z); g.rotation.y = rotY; mundo.add(g);
  g.add(caixa(w, .34, d, '#b3543f', 0, .17, 0));
  g.add(caixa(w - .25, .12, d - .25, '#4a3220', 0, .36, 0));
  const cores = ['#ff5c8a', '#ffd166', '#ff8fab', '#c084fc', '#ffffff', '#ff7a2e'];
  for (let i = 0; i < w * 5; i++) {
    const fx = rnd(-w / 2 + .25, w / 2 - .25), fz = rnd(-d / 2 + .2, d / 2 - .2);
    g.add(cil(.02, .02, .34, '#3f7d2e', fx, .55, fz, 5));
    g.add(bola(rnd(.09, .15), sorteia(cores), fx, .76, fz));
    if (Math.random() < .6) g.add(bola(rnd(.14, .22), '#4e9b3a', fx + rnd(-.2, .2), .5, fz + rnd(-.15, .15)));
  }
  return g;
}
canteiro(-4.6, -5.6, 5.2); canteiro(4.4, -5.6, 4.4);
canteiro(-10.4, 6.8, 4.6, 1.1, .5); canteiro(10.6, -1.5, 4.2, 1.1, -.4);
canteiro(-3.4, 9.9, 4.8); canteiro(4.2, 9.9, 4.2);

// árvores de pecinhas (copas em camadas) — substituíveis por arvore.glb
const arvores = [];
function arvore(x, z, s = 1) {
  const g = new THREE.Group(); g.position.set(x, 0, z); g.scale.setScalar(s); mundo.add(g);
  const pecas = new THREE.Group(); g.add(pecas);
  pecas.add(cil(.16, .3, 2.4, '#7a4a26', 0, 1.2, 0));
  for (const [rx, rz, ry] of [[.5, 0, .7], [-.5, .2, -.8], [.1, -.5, .4]]) {
    const galho = cil(.05, .09, 1.3, '#7a4a26', rx * .6, 2.6, rz * .6);
    galho.rotation.z = ry; galho.rotation.x = rz; pecas.add(galho);
  }
  const verdes = ['#3f7d2e', '#4e9b3a', '#5da844', '#6db84f'];
  [[0, 3.7, 0, 1.5], [.95, 3.1, .3, 1.05], [-.95, 3.2, -.2, 1.1], [.3, 4.5, -.4, 1.0], [-.4, 4.4, .5, .9], [0, 3.0, .85, .95]]
    .forEach(([cx, cy, cz, r], i) => pecas.add(bola(r, verdes[i % verdes.length], cx, cy, cz)));
  for (let i = 0; i < 9; i++) { // frutinhas/flores na copa
    const a = rnd(0, 6.28), r = rnd(.9, 1.5);
    pecas.add(bola(.09, sorteia(['#ff8fab', '#ffd166', '#ff5c5c']), Math.cos(a) * r, rnd(2.9, 4.6), Math.sin(a) * r));
  }
  g.userData = { pecas, escala: s };
  arvores.push(g);
  return g;
}
arvore(-12.9, -5.6, 1.15); arvore(11.8, 4.4, 1.1); arvore(-10.6, 9.2, 1.0);
arvore(11.2, 9.6, 1.2); arvore(-12.6, 3.2, .9); arvore(12.8, -4.6, 1.05);
// arbustos e moitinhas
for (let i = 0; i < 34; i++) {
  const x = rnd(-12.5, 12.5), z = rnd(-5.5, 10.4);
  if (Math.abs(x) < 2.6 && z > -5) continue;
  if (Math.hypot(x + 7.6, z - 2.6) < 2.6 || Math.hypot(x - 7.4, z + 3.4) < 2.4) continue;
  const b = bola(rnd(.3, .62), sorteia(['#4e9b3a', '#5da844', '#3f7d2e']), x, rnd(.22, .4), z);
  b.scale.y = .78; mundo.add(b);
  if (Math.random() < .45) mundo.add(bola(.11, sorteia(['#ff8fab', '#ffd166', '#ffffff']), x + rnd(-.35, .35), rnd(.45, .7), z + rnd(-.3, .3)));
}
// postes com luz acesa (brilho falso, sem custo de luz dinâmica)
const postesBrilho = [];
for (const [x, z] of [[-6.2, -3.6], [5.8, .2], [-9.8, 10.2], [9.8, 10.2]]) {
  const p = new THREE.Group(); p.position.set(x, 0, z); mundo.add(p);
  p.add(cil(.07, .1, 3.9, '#37415c', 0, 1.95, 0));
  p.add(bola(.22, '#fff3a0', 0, 4.0, 0, { emissive: '#ffdf6b', emissiveIntensity: 1.1 }));
  const brilho = new THREE.Mesh(new THREE.CircleGeometry(.75, 20),
    new THREE.MeshBasicMaterial({ color: '#ffe98a', transparent: true, opacity: .22, depthWrite: false }));
  brilho.position.set(0, 4.0, .12); p.add(brilho); p.userData.brilho = brilho;
  postesBrilho.push(brilho);
}

// ---------------------------------------------------------------- prédio
const predioRefs = {};
{
  const predio = new THREE.Group(); predio.position.set(-1.2, 0, -10.4); mundo.add(predio);
  const texParede = texCanvas(256, 256, (g, w, h) => {
    ruidoTex('#e8dcc4', ['#dccfb2', '#f2e8d2', '#cfc0a0'], 800)(g, w, h);
    g.strokeStyle = 'rgba(150,130,95,.35)'; g.lineWidth = 2;
    for (let y = 0; y <= h; y += 64) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
  }, 5, 3.4);
  predioRefs.paredeMat = new THREE.MeshStandardMaterial({ map: texParede, roughness: .92 });
  predio.add(caixa(20, 13.4, 3.4, null, 0, 6.7, 0, predioRefs.paredeMat));
  predio.add(caixa(20.7, .55, 4.1, '#b3543f', 0, 13.65, 0)); // cornija
  const texTelha = texCanvas(256, 128, (g, w, h) => {
    g.fillStyle = '#a34a38'; g.fillRect(0, 0, w, h);
    for (let x = 0; x < w; x += 32) { g.fillStyle = x % 64 ? '#b3543f' : '#93402f'; g.fillRect(x, 0, 30, h); }
    g.fillStyle = 'rgba(0,0,0,.25)';
    for (let y = 0; y < h; y += 32) g.fillRect(0, y, w, 4);
  }, 8, 2);
  const telhado = caixa(19.4, .5, 3.6, null, 0, 14.15, -.2, new THREE.MeshStandardMaterial({ map: texTelha, roughness: .95 }));
  telhado.rotation.x = .1; predio.add(telhado);
  // base de tijolinho
  const texTijolo = texCanvas(256, 128, (g, w, h) => {
    g.fillStyle = '#c9b48c'; g.fillRect(0, 0, w, h);
    for (let y = 0, linha = 0; y < h; y += 21, linha++)
      for (let x = (linha % 2) * -32; x < w; x += 64) {
        g.fillStyle = sorteia(['#b3543f', '#a34a38', '#bf6350']); g.fillRect(x + 2, y + 2, 60, 17);
      }
  }, 7, 1);
  predio.add(caixa(20.3, 1.5, 3.7, null, 0, .75, 0, new THREE.MeshStandardMaterial({ map: texTijolo, roughness: .95 })));
  // caixa d'água, antenas e parabólica no telhado
  const cxAgua = cil(1.15, 1.15, 1.5, '#5a7d99', -6.4, 15.1, -.4, 18); predio.add(cxAgua);
  predio.add(cil(1.25, 1.25, .18, '#47657d', -6.4, 15.95, -.4, 18));
  for (const ax of [2.5, 5.8, 8.6]) {
    predio.add(cil(.03, .03, 2.6, '#8a8f94', ax, 15.5, -.6, 6));
    for (let i = 0; i < 3; i++) {
      const haste = cil(.018, .018, 1.1 - i * .22, '#8a8f94', ax, 16.1 + i * .45, -.6, 5);
      haste.rotation.z = Math.PI / 2; predio.add(haste);
    }
  }
  const parabolica = new THREE.Mesh(new THREE.SphereGeometry(1.05, 18, 10, 0, Math.PI * 2, 0, 1.05),
    M('#e8e8e8', { side: THREE.DoubleSide, roughness: .5 }));
  parabolica.position.set(-2.8, 15.0, .4); parabolica.rotation.x = 2.25; parabolica.castShadow = true; predio.add(parabolica);
  predio.add(cil(.05, .07, 1.1, '#8a8f94', -2.8, 14.5, .1));

  // janelas: moldura, vidro/cortina variada, algumas acesas, ar-condicionado, varanda
  predioRefs.janelasAcesas = [];
  predioRefs.roupasJanela = [];
  const cortinas = ['#f6e7d8', '#f9c5d5', '#bfe3f5', '#d8f3dc', '#fff3b0', '#e7c6ff'];
  for (let andar = 0; andar < 4; andar++) for (let col = 0; col < 6; col++) {
    const x = -8 + col * 3.2, y = 3.1 + andar * 2.95;
    if (andar === 0 && col === 3) continue; // entrada
    predio.add(caixa(1.78, 2.0, .14, '#f4efe2', x, y, 1.72));
    const acesa = Math.random() < .4;
    const vidro = plano(1.5, 1.72, new THREE.MeshStandardMaterial({
      color: acesa ? '#ffd98a' : '#5a7d99', roughness: .25, metalness: .15,
      emissive: acesa ? '#ffb84d' : '#000000', emissiveIntensity: acesa ? .8 : 0,
    }), x, y, 1.8);
    predio.add(vidro);
    if (acesa) predioRefs.janelasAcesas.push(vidro);
    // cortinas (duas faixas) em parte das janelas
    if (Math.random() < .75) {
      const cor = sorteia(cortinas);
      for (const sx of [-1, 1]) {
        const c = plano(.42, 1.66, M(cor, { side: THREE.DoubleSide }), x + sx * .54, y, 1.83);
        predio.add(c);
      }
      predio.add(caixa(1.6, .12, .08, cor, x, y + .88, 1.84));
    }
    predio.add(caixa(.07, 1.72, .06, '#f4efe2', x, y, 1.85)); // divisória central
    predio.add(caixa(1.95, .15, .5, '#c9b48c', x, y - 1.06, 1.85)); // peitoril
    if (Math.random() < .42) { // ar-condicionado
      const ac = caixa(.85, .62, .42, '#dfe6ea', x + .45, y - 1.45, 1.9); predio.add(ac);
      const grade = cil(.24, .24, .05, '#8a97a3', x + .45, y - 1.45, 2.12, 16);
      grade.rotation.x = Math.PI / 2; predio.add(grade);
    }
    if (Math.random() < .5) predio.add(bola(.26, sorteia(['#4e9b3a', '#e86a92', '#7bc950']), x + rnd(-.55, .55), y - .82, 1.95));
    // varandinha com grade em alguns apartamentos
    if ((andar + col) % 3 === 0) {
      predio.add(caixa(2.3, .14, .95, '#d8cdb2', x, y - 1.18, 2.15));
      for (let i = 0; i < 7; i++) predio.add(cil(.025, .025, .72, '#5a6a74', x - 1.05 + i * .35, y - .78, 2.58, 5));
      const corrimao = cil(.035, .035, 2.3, '#5a6a74', x, y - .42, 2.58, 6);
      corrimao.rotation.z = Math.PI / 2; predio.add(corrimao);
      if (Math.random() < .7) { // roupa pendurada na varanda
        const r = plano(.62, .8, M(sorteia(cortinas), { side: THREE.DoubleSide }), x + rnd(-.6, .6), y - .82, 2.6);
        predio.add(r); predioRefs.roupasJanela.push(r);
      }
    }
  }
  // entrada principal: porta dupla, marquise, degraus, luminárias, placa
  const entradaX = -8 + 3 * 3.2;
  predio.add(caixa(2.5, 3.3, .2, '#4a3220', entradaX, 1.65, 1.74));
  for (const sx of [-1, 1]) {
    predio.add(caixa(1.08, 3.0, .12, '#6b4a2f', entradaX + sx * .57, 1.5, 1.86));
    predio.add(plano(.7, 1.5, new THREE.MeshStandardMaterial({ color: '#ffd98a', emissive: '#ffb84d', emissiveIntensity: .55, roughness: .3 }), entradaX + sx * .57, 2.1, 1.93));
    predio.add(bola(.07, '#ffd66b', entradaX + sx * .16, 1.45, 1.96, { emissive: '#ffbf3f', emissiveIntensity: .4 }));
    predio.add(bola(.16, '#fff3a0', entradaX + sx * 1.75, 3.1, 1.9, { emissive: '#ffdf6b', emissiveIntensity: 1 }));
  }
  const marquise = caixa(3.6, .22, 1.5, '#b3543f', entradaX, 3.55, 2.3); marquise.rotation.x = .12; predio.add(marquise);
  for (let i = 0; i < 3; i++) predio.add(caixa(3.2 - i * .3, .16, .8, '#c9c2b4', entradaX, .08 + i * .16, 2.5 - i * .28));
  const placa = plano(3.4, .85, new THREE.MeshStandardMaterial({ map: placaTex('CONDOMÍNIO', '#37415c', '#ffd66b'), roughness: .6 }), entradaX, 4.35, 1.78);
  predio.add(placa);
  predioRefs.entradaMundo = new THREE.Vector3(-1.2 + entradaX, 0, -6.4);
}

// ---------------------------------------------------------------- portaria
const portaria = { grupo: new THREE.Group() };
{
  const g = portaria.grupo; g.position.set(-7.6, 0, 2.6); g.rotation.y = .32; mundo.add(g);
  portaria.paredeMat = M('#d9d2c2');
  portaria.paredes = caixa(2.9, 2.7, 2.4, null, 0, 1.35, 0, portaria.paredeMat); g.add(portaria.paredes);
  portaria.telhadoMat = M('#8a8f94');
  portaria.telhado = caixa(3.6, .38, 3.1, null, 0, 2.9, 0, portaria.telhadoMat); g.add(portaria.telhado);
  g.add(caixa(3.0, .5, 2.5, '#b3543f', 0, .25, 0));
  // vidraça da guarita com molduras
  const vidroMat = new THREE.MeshStandardMaterial({ color: '#bfe3f5', roughness: .12, metalness: .25, transparent: true, opacity: .82 });
  g.add(plano(1.95, 1.25, vidroMat, -.32, 1.75, 1.22));
  g.add(caixa(2.1, .1, .08, '#37415c', -.32, 2.42, 1.24));
  g.add(caixa(2.1, .1, .08, '#37415c', -.32, 1.08, 1.24));
  g.add(caixa(.08, 1.35, .08, '#37415c', -.32, 1.75, 1.24));
  g.add(caixa(.85, 2.05, .12, '#5a3a22', 1.0, 1.03, 1.22));
  g.add(bola(.06, '#ffd66b', .72, 1.05, 1.3));
  // mesinha + monitorzinho dentro da guarita (visto pelo vidro)
  g.add(caixa(1.5, .09, .6, '#8a6a45', -.32, 1.0, .85));
  const monitor = caixa(.62, .45, .06, '#14161f', -.55, 1.32, .9); monitor.rotation.x = -.12; g.add(monitor);
  g.add(plano(.54, .37, new THREE.MeshStandardMaterial({ color: '#7fd4ff', emissive: '#37c3ff', emissiveIntensity: .7 }), -.55, 1.32, .94));
  // placa da portaria
  const placaP = plano(2.5, .62, new THREE.MeshStandardMaterial({ map: placaTex('PORTARIA', '#b3242a', '#ffffff'), roughness: .6 }), 0, 2.62, 1.24);
  g.add(placaP); portaria.placaMat = placaP.material;
  // toldo + plantas da reforma (escondidos até a fase)
  portaria.toldoMat = M('#e86a92');
  portaria.toldo = caixa(3.3, .13, 1.25, null, 0, 2.32, 1.75, portaria.toldoMat);
  portaria.toldo.rotation.x = .3; portaria.toldo.visible = false; g.add(portaria.toldo);
  portaria.plantas = new THREE.Group(); portaria.plantas.visible = false; g.add(portaria.plantas);
  for (const sx of [-1.75, 1.75]) {
    portaria.plantas.add(cil(.34, .27, .55, '#b3543f', sx, .28, 1.5));
    portaria.plantas.add(bola(.48, '#4e9b3a', sx, .88, 1.5));
    portaria.plantas.add(bola(.15, '#ff8fab', sx + .28, 1.18, 1.66));
    portaria.plantas.add(bola(.12, '#ffd166', sx - .3, 1.1, 1.7));
  }
  // poste do interfone, do lado de fora
  const poste = new THREE.Group(); poste.position.set(-9.7, 0, 4.6); poste.rotation.y = .5; mundo.add(poste);
  poste.add(cil(.06, .08, 1.5, '#37415c', 0, .75, 0));
  poste.add(caixa(.46, .72, .2, '#37415c', 0, 1.62, 0));
  poste.add(plano(.34, .3, M('#14161f'), 0, 1.78, .11));
  for (let i = 0; i < 3; i++) poste.add(caixa(.3, .035, .02, '#8a97a3', 0, 1.86 - i * .09, .12));
  portaria.luzInterfone = bola(.085, '#ff3b3b', .14, 1.42, .12, { emissive: '#ff2222', emissiveIntensity: .15 });
  poste.add(portaria.luzInterfone);
  portaria.botaoInterfone = bola(.06, '#ffd66b', -.13, 1.42, .12, { emissive: '#ffbf3f', emissiveIntensity: .3 });
  poste.add(portaria.botaoInterfone);
  portaria.posteInterfone = poste;
  // grade da frente + portãozinho
  const gradeMat = M('#3d4a56', { roughness: .5, metalness: .4 });
  function grade(x1, x2, z) {
    const g2 = new THREE.Group(); mundo.add(g2);
    const larg = x2 - x1, cx = (x1 + x2) / 2;
    g2.add(caixa(larg, .5, .3, '#d8cdb2', cx, .25, z));
    for (let x = x1 + .25; x < x2; x += .55) g2.add(cil(.03, .03, 1.25, null, x, 1.1, z, 6, gradeMat));
    const trilho = cil(.04, .04, larg, null, cx, 1.75, z, 6, gradeMat); trilho.rotation.z = Math.PI / 2; g2.add(trilho);
    return g2;
  }
  grade(-13.5, -10.9, 10.6); grade(3.4, 13.5, 10.6); // vão de pedestre junto ao interfone
  // cancela da garagem (braço listrado que levanta)
  const cancela = new THREE.Group(); cancela.position.set(-4.9, 0, 9.6); mundo.add(cancela);
  portaria.cancelaBaseMat = M('#e8e8e8');
  cancela.add(caixa(.45, 1.05, .45, null, 0, .53, 0, portaria.cancelaBaseMat));
  cancela.add(bola(.1, '#ff3b3b', 0, 1.18, 0, { emissive: '#ff2222', emissiveIntensity: .5 }));
  const texListra = texCanvas(256, 32, (g2, w, h) => {
    for (let x = 0; x < w; x += 64) { g2.fillStyle = '#e62117'; g2.fillRect(x, 0, 32, h); g2.fillStyle = '#ffffff'; g2.fillRect(x + 32, 0, 32, h); }
  }, 2, 1);
  portaria.bracoMat = new THREE.MeshStandardMaterial({ map: texListra, roughness: .6 });
  const pivot = new THREE.Group(); pivot.position.set(0, 1.02, 0); cancela.add(pivot);
  const braco = caixa(4.4, .17, .17, null, 2.2, 0, 0, portaria.bracoMat); pivot.add(braco);
  portaria.pivotCancela = pivot;
  portaria.cancelaAlvo = 0; // 0 fechada, 1 aberta
}

// ---------------------------------------------------------------- elevador
const elevador = { grupo: new THREE.Group() };
{
  const g = elevador.grupo; g.position.set(7.6, 0, -3.6); g.rotation.y = -.28; mundo.add(g);
  elevador.torreMat = M('#cfc4ae');
  g.add(caixa(2.9, 8.2, 2.6, null, 0, 4.1, 0, elevador.torreMat));
  g.add(caixa(3.3, .55, 3.0, '#b3543f', 0, 8.45, 0));
  // faixas de vidro da torre + luzinhas de andar
  elevador.luzesAndar = [];
  for (let i = 0; i < 4; i++) {
    const y = 3.6 + i * 1.35;
    g.add(plano(2.0, .95, new THREE.MeshStandardMaterial({ color: '#8fc7e8', roughness: .15, metalness: .2, transparent: true, opacity: .75 }), 0, y, 1.32));
    const luz = bola(.09, '#ffd166', 1.22, y, 1.34, { emissive: '#ffb84d', emissiveIntensity: .15 });
    g.add(luz); elevador.luzesAndar.push(luz);
  }
  g.add(caixa(2.0, 2.85, .18, '#241a12', 0, 1.43, 1.28)); // vão escuro
  elevador.portaMat = new THREE.MeshStandardMaterial({ color: '#9fb4c4', roughness: .32, metalness: .65, flatShading: true });
  elevador.portaE = caixa(.96, 2.8, .13, null, -.48, 1.4, 1.38, elevador.portaMat);
  elevador.portaD = caixa(.96, 2.8, .13, null, .48, 1.4, 1.38, elevador.portaMat);
  g.add(elevador.portaE, elevador.portaD);
  for (const sx of [-1, 1]) { // janelinha redonda nas portas
    const j = cil(.21, .21, .05, '#2b3a47', sx * .48, 2.05, 1.46, 18);
    j.rotation.x = Math.PI / 2; g.add(j);
  }
  elevador.luz = bola(.12, '#ffd166', 0, 3.22, 1.38, { emissive: '#ffb84d', emissiveIntensity: .4 }); g.add(elevador.luz);
  // painel de botões ao lado da porta
  g.add(caixa(.42, .95, .14, '#37415c', 1.55, 1.55, 1.3));
  elevador.botoes = [];
  for (let i = 0; i < 4; i++) {
    const b = bola(.07, '#ffd66b', 1.55, 1.85 - i * .22, 1.39, { emissive: '#ffbf3f', emissiveIntensity: .25 });
    g.add(b); elevador.botoes.push(b);
  }
  const placaE = plano(1.9, .5, new THREE.MeshStandardMaterial({ map: placaTex('ELEVADOR', '#37415c', '#ffffff', 512, 128), roughness: .6 }), 0, 3.62, 1.36);
  g.add(placaE);
  elevador.abertura = 0;      // 0 fechado .. 1 aberto
  elevador.aberturaAlvo = 0;
  elevador.tremendo = 0;
}

// ---------------------------------------------------------------- piscina (fase da reforma)
const piscina = new THREE.Group(); piscina.position.set(7.4, 0, 6.9); piscina.rotation.y = -.18;
piscina.visible = false; mundo.add(piscina);
let aguaPiscinaTex = null;
{
  piscina.add(caixa(5.6, .5, 3.9, '#e8e0cc', 0, .25, 0));               // deck
  piscina.add(caixa(4.9, .56, 3.2, '#37b6e8', 0, .3, 0));               // borda azul
  aguaPiscinaTex = texCanvas(256, 256, (g, w, h) => {
    ruidoTex('#2ea8dd', ['#57c8f2', '#1f8fc4', '#8fe0ff'], 500)(g, w, h);
    g.strokeStyle = 'rgba(255,255,255,.5)'; g.lineWidth = 3;
    for (let i = 0; i < 26; i++) { const y = rnd(0, h); g.beginPath(); g.moveTo(rnd(0, w * .6), y); g.quadraticCurveTo(rnd(0, w), y + rnd(-8, 8), rnd(w * .5, w), y); g.stroke(); }
  }, 2, 1.4);
  const agua = plano(4.55, 2.9, new THREE.MeshStandardMaterial({ map: aguaPiscinaTex, roughness: .15, metalness: .1, transparent: true, opacity: .94 }), 0, .6, 0);
  agua.rotation.x = -Math.PI / 2; piscina.add(agua);
  const boia = new THREE.Mesh(new THREE.TorusGeometry(.42, .16, 10, 22), M('#ff5c8a'));
  boia.rotation.x = Math.PI / 2; boia.position.set(-1.2, .66, .4); boia.castShadow = true; piscina.add(boia);
  const boia2 = new THREE.Mesh(new THREE.TorusGeometry(.36, .14, 10, 22), M('#ffd166'));
  boia2.rotation.x = Math.PI / 2; boia2.position.set(1.5, .66, -.6); boia2.castShadow = true; piscina.add(boia2);
  // guarda-sol + cadeirinha
  piscina.add(cil(.045, .045, 2.5, '#8a6a45', 2.9, 1.25, 1.5));
  const copa = new THREE.Mesh(new THREE.ConeGeometry(1.65, .55, 12, 1, true), M('#ff8fab', { side: THREE.DoubleSide }));
  copa.position.set(2.9, 2.6, 1.5); copa.castShadow = true; piscina.add(copa);
  const cadeira = caixa(1.5, .12, .6, '#ffffff', 2.75, .55, .2); cadeira.rotation.z = .1; piscina.add(cadeira);
  const encosto = caixa(.7, .12, .6, '#ffffff', 2.05, .85, .2); encosto.rotation.z = .7; piscina.add(encosto);
  for (const sx of [-.28, .28]) { // escadinha
    piscina.add(cil(.035, .035, .95, '#c8d4dc', -2.15, .75, sx, 8));
  }
}

// ---------------------------------------------------------------- salão / festa
const salao = new THREE.Group(); salao.position.set(-9.6, 0, -4.4); salao.rotation.y = .22; mundo.add(salao);
const salaoLuzes = [];
{
  for (const [px, pz] of [[-2.2, -1.6], [2.2, -1.6], [-2.2, 1.6], [2.2, 1.6]])
    salao.add(cil(.11, .13, 3.1, '#8a6a45', px, 1.55, pz));
  const telhaS = caixa(5.6, .24, 4.4, '#b3543f', 0, 3.35, 0); telhaS.rotation.z = .045; salao.add(telhaS);
  salao.add(caixa(5.0, .18, 3.8, '#d8cdb2', 0, .09, 0));
  const placaS = plano(3.2, .8, new THREE.MeshStandardMaterial({ map: placaTex('SALÃO DE FESTAS', '#7b4fa6', '#ffffff'), roughness: .6 }), 0, 2.85, 1.85);
  salao.add(placaS);
  // mesinhas do salão
  for (const [mx, mz] of [[-1.5, .6], [1.5, .6], [0, -1.0]]) {
    salao.add(cil(.62, .62, .09, '#ffffff', mx, .95, mz, 18));
    salao.add(cil(.06, .08, .95, '#8a97a3', mx, .48, mz));
    salao.add(bola(.17, sorteia(['#ff8fab', '#ffd166', '#7fd4ff']), mx, 1.14, mz));
  }
}
// bandeirinhas + cordão de luzes atravessando o pátio (festa e fase do salão)
const festaDecor = new THREE.Group(); festaDecor.visible = false; mundo.add(festaDecor);
const luzinhasFesta = [];
{
  const postesF = [[-6.5, 7.6], [6.5, 7.6], [-6.5, -1.6], [6.5, -1.6]];
  for (const [px, pz] of postesF) festaDecor.add(cil(.05, .07, 4.4, '#8a6a45', px, 2.2, pz));
  const coresBand = ['#ff3b5c', '#ffc02e', '#37c3ff', '#7be04a', '#b46bff', '#ff8fab'];
  const cordas = [[[-6.5, 7.6], [6.5, 7.6]], [[-6.5, -1.6], [6.5, -1.6]], [[-6.5, 7.6], [6.5, -1.6]], [[6.5, 7.6], [-6.5, -1.6]]];
  for (const [[x1, z1], [x2, z2]] of cordas) {
    const N = 22;
    for (let i = 0; i <= N; i++) {
      const k = i / N, x = lerp(x1, x2, k), z = lerp(z1, z2, k);
      const y = 4.35 - Math.sin(k * Math.PI) * .85;
      if (i % 2 === 0 && i > 0 && i < N) { // bandeirinha triangular
        const forma = new THREE.Shape([new THREE.Vector2(-.21, 0), new THREE.Vector2(.21, 0), new THREE.Vector2(0, -.5)]);
        const b = new THREE.Mesh(new THREE.ShapeGeometry(forma), M(coresBand[i % coresBand.length], { side: THREE.DoubleSide }));
        b.position.set(x, y, z); b.rotation.y = Math.atan2(x2 - x1, z2 - z1) + Math.PI / 2;
        festaDecor.add(b);
      } else { // luzinha
        const cor = coresBand[(i + 2) % coresBand.length];
        const l = bola(.085, cor, x, y - .12, z, { emissive: cor, emissiveIntensity: .9 });
        festaDecor.add(l); luzinhasFesta.push(l);
      }
    }
  }
}

// ---------------------------------------------------------------- props do pátio
// bancos
for (const [x, z, ry] of [[10.9, 8.1, -1.15], [-4.9, -3.9, .35]]) {
  const banco = new THREE.Group(); banco.position.set(x, 0, z); banco.rotation.y = ry; mundo.add(banco);
  for (let i = 0; i < 3; i++) banco.add(caixa(2.1, .09, .17, '#a0703d', 0, .56, -.2 + i * .2));
  for (let i = 0; i < 2; i++) { const e = caixa(2.1, .16, .08, '#a0703d', 0, .92 + i * .26, -.34 - i * .05); e.rotation.x = -.18; banco.add(e); }
  for (const sx of [-.9, .9]) banco.add(caixa(.13, .56, .55, '#37415c', sx, .28, 0));
}
// lixeira que tomba (cena do cachorro) + vaso que tomba
const lixeira = new THREE.Group(); lixeira.position.set(-4.3, 0, 6.6); mundo.add(lixeira);
{
  const corpo = new THREE.Group(); lixeira.add(corpo); lixeira.userData.corpo = corpo;
  corpo.add(cil(.44, .37, 1.0, '#3f7d4e', 0, .5, 0, 16));
  corpo.add(cil(.48, .48, .13, '#2e5c3a', 0, 1.05, 0, 16));
  corpo.add(bola(.13, '#ffffff', .15, 1.14, .1));
  corpo.add(bola(.1, '#ffd166', -.18, 1.12, -.08));
}
const vaso = new THREE.Group(); vaso.position.set(-2.9, 0, 5.2); mundo.add(vaso);
{
  const corpo = new THREE.Group(); vaso.add(corpo); vaso.userData.corpo = corpo;
  corpo.add(cil(.34, .25, .55, '#b3543f', 0, .28, 0, 14));
  corpo.add(bola(.42, '#4e9b3a', 0, .82, 0));
  corpo.add(bola(.13, '#ff5c8a', .26, 1.05, .14));
  corpo.add(bola(.11, '#ffd166', -.28, .98, -.1));
}
// bicicletário com bicicletinha
{
  const g = new THREE.Group(); g.position.set(10.9, 0, .6); g.rotation.y = -1.1; mundo.add(g);
  for (let i = 0; i < 4; i++) {
    const arco = new THREE.Mesh(new THREE.TorusGeometry(.42, .035, 8, 18, Math.PI), M('#8a97a3', { metalness: .5, roughness: .4 }));
    arco.position.set(-1.2 + i * .8, .02, 0); arco.castShadow = true; g.add(arco);
  }
  const bike = new THREE.Group(); bike.position.set(-.4, 0, .15); bike.rotation.y = .08; g.add(bike);
  for (const sx of [-.55, .55]) {
    const roda = new THREE.Mesh(new THREE.TorusGeometry(.34, .035, 8, 22), M('#2b2118'));
    roda.position.set(sx, .34, 0); roda.castShadow = true; bike.add(roda);
  }
  const quadro = cil(.03, .03, 1.05, '#e62117', 0, .62, 0, 6); quadro.rotation.z = Math.PI / 2.25; bike.add(quadro);
  bike.add(cil(.03, .03, .55, '#8a97a3', .55, .78, 0, 6));
  const guidao = cil(.025, .025, .5, '#37415c', .55, 1.06, 0, 6); guidao.rotation.x = Math.PI / 2; bike.add(guidao);
  bike.add(caixa(.34, .08, .24, '#5a3a22', -.42, .92, 0));
  bike.add(caixa(.42, .3, .36, '#c9a36b', .78, .72, 0)); // cestinha
}
// varal coletivo com roupas balançando
const roupasVaral = [];
{
  const varal = new THREE.Group(); varal.position.set(9.4, 0, -6.2); varal.rotation.y = .55; mundo.add(varal);
  for (const sx of [-2.1, 2.1]) {
    varal.add(cil(.05, .06, 2.6, '#8a8f94', sx, 1.3, 0));
    varal.add(caixa(.7, .07, .07, '#8a8f94', sx, 2.55, 0));
  }
  for (const dz of [-.28, .28]) {
    const fio = cil(.014, .014, 4.2, '#555555', 0, 2.52, dz, 5); fio.rotation.z = Math.PI / 2; varal.add(fio);
  }
  const coresRoupa = ['#ff8fab', '#8ecae6', '#ffffff', '#ffd166', '#b8f1cc', '#e7c6ff'];
  coresRoupa.forEach((cor, i) => {
    const r = plano(.78, .95, M(cor, { side: THREE.DoubleSide }), -1.65 + i * .68, 2.02, i % 2 ? .28 : -.28);
    r.castShadow = true; varal.add(r); roupasVaral.push(r);
  });
}
// cano do vazamento + registro + poça
const cano = { grupo: new THREE.Group() };
{
  const g = cano.grupo; g.position.set(-5.7, 0, .2); mundo.add(g);
  g.add(caixa(.85, .5, .85, '#8a97a3', 0, .25, 0));
  g.add(cil(.15, .17, 1.7, '#7d8a94', 0, 1.1, 0, 14));
  const cotovelo = cil(.13, .13, .7, '#7d8a94', .3, 1.92, 0, 12); cotovelo.rotation.z = 1.15; g.add(cotovelo);
  cano.boca = new THREE.Vector3(-5.35, 2.15, .2);
  cano.registro = new THREE.Group(); cano.registro.position.set(0, 1.35, .3); g.add(cano.registro);
  const aro = new THREE.Mesh(new THREE.TorusGeometry(.24, .045, 8, 20), M('#c22e2e'));
  aro.castShadow = true; cano.registro.add(aro);
  for (let i = 0; i < 3; i++) {
    const raio = caixa(.44, .05, .05, '#c22e2e', 0, 0, 0); raio.rotation.z = i * Math.PI / 3; cano.registro.add(raio);
  }
  cano.poca = plano(1, 1, new THREE.MeshStandardMaterial({ color: '#57c8f2', roughness: .1, transparent: true, opacity: .65 }), -4.9, .02, 1.1);
  cano.poca.rotation.x = -Math.PI / 2; cano.poca.scale.setScalar(.01); cano.poca.visible = false; mundo.add(cano.poca);
}
// churrasqueira (cena do churrasco)
const churrasqueira = new THREE.Group(); churrasqueira.position.set(4.9, 0, 3.9); churrasqueira.rotation.y = -.5;
churrasqueira.visible = false; mundo.add(churrasqueira);
let fogoChurrasco = null;
{
  churrasqueira.add(caixa(1.25, .8, .8, '#3a3a3a', 0, .68, 0));
  churrasqueira.add(caixa(1.4, .1, .95, '#8a8f94', 0, 1.13, 0));
  for (let i = 0; i < 5; i++) churrasqueira.add(caixa(1.3, .035, .05, '#5a5a5a', 0, 1.2, -.36 + i * .18));
  for (const sx of [-.5, .5]) churrasqueira.add(cil(.04, .04, .55, '#555555', sx, .28, 0));
  fogoChurrasco = bola(.34, '#ff7a2e', 0, 1.28, 0, { emissive: '#ff5a00', emissiveIntensity: 1.4 });
  fogoChurrasco.scale.set(1.5, .55, .9); churrasqueira.add(fogoChurrasco);
  for (let i = 0; i < 3; i++) { // espetinhos
    const esp = cil(.02, .02, 1.15, '#c8d4dc', -.3 + i * .3, 1.32, 0, 5);
    esp.rotation.x = Math.PI / 2; churrasqueira.add(esp);
    for (let j = 0; j < 3; j++) churrasqueira.add(caixa(.17, .15, .17, sorteia(['#8a4a26', '#a85a2e', '#6b3a1e']), -.3 + i * .3, 1.34, -.28 + j * .26));
  }
  const mesinha = caixa(1.3, .09, .7, '#ffffff', 1.5, .82, .3); churrasqueira.add(mesinha);
  churrasqueira.add(cil(.05, .06, .82, '#8a97a3', 1.5, .41, .3));
  churrasqueira.add(caixa(.5, .34, .42, '#2bb3c0', 1.5, 1.04, .3)); // cooler
}
// caixa da encomenda (prop solto)
const caixaEncomenda = new THREE.Group(); caixaEncomenda.visible = false; mundo.add(caixaEncomenda);
{
  caixaEncomenda.add(caixa(.78, .58, .6, '#c9a36b', 0, .29, 0));
  caixaEncomenda.add(caixa(.8, .1, .16, '#a8824f', 0, .56, 0));
  caixaEncomenda.add(plano(.42, .28, M('#ffffff'), 0, .32, .31));
}
// partículas reutilizáveis: água, fumaça, faíscas, pólen/brilho ambiente
function particulas(n, cor, tam, opacidade) {
  const pos = new Float32Array(n * 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const pontos = new THREE.Points(geo, new THREE.PointsMaterial({
    color: cor, size: tam, transparent: true, opacity: opacidade, depthWrite: false,
  }));
  pontos.visible = false; pontos.frustumCulled = false; scene.add(pontos);
  return { pontos, pos, n, sementes: Array.from({ length: n }, () => Math.random()) };
}
const aguaPart = particulas(320, '#7fd4ff', .13, .9);
const fumacaPart = particulas(110, '#f0f0f0', .46, .42);
const faiscaPart = particulas(70, '#ffd166', .09, .95);
const polenPart = particulas(160, '#fff7c2', .07, .55);
polenPart.pontos.visible = true;

// ---------------------------------------------------------------- fases da reforma (visual)
// Ordem das fases: 0 portaria, 1 fachada, 2 elevador, 3 piscina, 4 salão.
// meta.fase = fase atual; as anteriores já estão reformadas.
let faseVisual = -1;
function aplicaFases(faseAtual, { celebrar = false } = {}) {
  const f = clamp(Math.floor(faseAtual ?? 0), 0, 5);
  if (f === faseVisual && !celebrar) return;
  faseVisual = f;
  // 0 -> portaria reformada
  const portariaPronta = f >= 1;
  portaria.paredeMat.color.set(portariaPronta ? '#ffe3ec' : '#d9d2c2');
  portaria.telhadoMat.color.set(portariaPronta ? '#e86a92' : '#8a8f94');
  portaria.toldo.visible = portariaPronta;
  portaria.plantas.visible = portariaPronta;
  portaria.cancelaBaseMat.color.set(portariaPronta ? '#ffd66b' : '#e8e8e8');
  // 1 -> fachada pintada
  predioRefs.paredeMat.color.set(f >= 2 ? '#ffd9a8' : '#ffffff');
  // 2 -> elevador novo (torre brilhante, portas douradas)
  const elevNovo = f >= 3;
  elevador.torreMat.color.set(elevNovo ? '#bfe3f5' : '#cfc4ae');
  elevador.torreMat.roughness = elevNovo ? .35 : .85;
  elevador.portaMat.color.set(elevNovo ? '#f2c14e' : '#9fb4c4');
  elevador.portaMat.metalness = elevNovo ? .9 : .65;
  // 3 -> piscina no pátio
  piscina.visible = f >= 4;
  // 4 -> salão com luzes/bandeirinhas permanentes
  if (f >= 5) festaDecor.visible = true;
  else if (!cenaRodando || cenaRodando.chave !== 'festa') festaDecor.visible = false;
}

// ---------------------------------------------------------------- personagens
// Pessoa de pecinhas com membros articulados (pivôs no ombro e no quadril).
function pessoa(opt = {}) {
  const {
    pele = '#f2c094', camisa = '#2bb3c0', calca = '#37415c', cabelo = '#241a12',
    estiloCabelo = 'curto', altura = 1, vestido = null, chapeu = null, oculos = false,
  } = opt;
  const g = new THREE.Group();
  const pecas = new THREE.Group(); g.add(pecas);
  const pernas = {}, bracos = {};
  if (vestido) {
    const saia = new THREE.Mesh(new THREE.ConeGeometry(.54, 1.1, 18, 1, true), M(vestido, { side: THREE.DoubleSide }));
    saia.position.y = .64; saia.castShadow = true; pecas.add(saia);
    const babado = new THREE.Mesh(new THREE.TorusGeometry(.52, .07, 8, 22), M('#ffffff'));
    babado.rotation.x = Math.PI / 2; babado.position.y = .13; pecas.add(babado);
    const tronco = bola(.35, vestido, 0, 1.3, 0); tronco.scale.set(1, 1.14, .88); pecas.add(tronco);
  } else {
    const tronco = caixa(.64, .86, .42, camisa, 0, 1.1, 0); pecas.add(tronco);
    pecas.add(caixa(.66, .2, .44, camisa, 0, 1.56, 0)); // ombros
    pecas.add(bola(.13, camisa, 0, 1.28, .22));          // barriguinha/bolso
  }
  for (const [nome, sx] of [['esq', -1], ['dir', 1]]) {
    const pivPerna = new THREE.Group(); pivPerna.position.set(sx * .18, .78, 0); pecas.add(pivPerna);
    pivPerna.add(cil(.105, .085, .72, vestido ? pele : calca, 0, -.36, 0));
    pivPerna.add(caixa(.2, .1, .4, opt.sapato || '#2b2118', 0, -.74, .08));
    pernas[nome] = pivPerna;
    const pivBraco = new THREE.Group(); pivBraco.position.set(sx * .4, 1.5, 0); pecas.add(pivBraco);
    const manga = bola(.16, vestido || camisa, sx * .03, -.06, 0); pivBraco.add(manga);
    pivBraco.add(cil(.09, .075, .6, pele, sx * .06, -.36, 0));
    pivBraco.add(bola(.105, pele, sx * .08, -.7, .02)); // mão
    pivBraco.rotation.z = sx * .14;
    bracos[nome] = pivBraco;
  }
  const cabecaG = new THREE.Group(); cabecaG.position.y = 1.86; pecas.add(cabecaG);
  cabecaG.add(bola(.32, pele, 0, .08, 0));
  cabecaG.add(bola(.06, pele, 0, .02, .32)); // nariz
  for (const sx of [-1, 1]) {
    cabecaG.add(bola(.04, '#241a12', sx * .12, .14, .29));
    const bochecha = bola(.075, '#ff9eb5', sx * .22, -.04, .25); bochecha.scale.set(1, .7, .4); cabecaG.add(bochecha);
    cabecaG.add(bola(.075, pele, sx * .32, .08, 0)); // orelha
  }
  if (oculos) for (const sx of [-1, 1]) {
    const aro = new THREE.Mesh(new THREE.TorusGeometry(.12, .024, 8, 18), M('#b3242a'));
    aro.position.set(sx * .13, .14, .3); cabecaG.add(aro);
  }
  // cabelos
  if (estiloCabelo === 'coque') {
    const cap = bola(.35, cabelo, 0, .2, -.05); cap.scale.set(1, .85, 1); cabecaG.add(cap);
    cabecaG.add(bola(.18, cabelo, 0, .52, -.12));
    cabecaG.add(bola(.075, '#e86a92', .15, .62, -.02)); // presilha
  } else if (estiloCabelo === 'longo') {
    const cap = bola(.35, cabelo, 0, .18, -.06); cap.scale.set(1, .92, 1); cabecaG.add(cap);
    cabecaG.add(caixa(.52, .85, .18, cabelo, 0, -.32, -.26));
  } else if (estiloCabelo === 'cacheado') {
    for (let i = 0; i < 9; i++) {
      const a = i / 9 * Math.PI * 2;
      cabecaG.add(bola(.15, cabelo, Math.cos(a) * .24, .3 + Math.sin(i * 2.4) * .07, Math.sin(a) * .24 - .04));
    }
    cabecaG.add(bola(.2, cabelo, 0, .44, -.05));
  } else if (estiloCabelo === 'careca') {
    const cap = bola(.33, cabelo, 0, .14, -.1); cap.scale.set(1, .7, 1); cabecaG.add(cap);
  } else { // curto
    const cap = bola(.34, cabelo, 0, .2, -.04); cap.scale.set(1, .78, 1); cabecaG.add(cap);
  }
  if (chapeu === 'bone') {
    const copa = bola(.34, opt.corChapeu || '#e62117', 0, .3, -.02); copa.scale.set(1, .62, 1); cabecaG.add(copa);
    cabecaG.add(caixa(.44, .07, .32, opt.corChapeu || '#e62117', 0, .26, .36));
  } else if (chapeu === 'palha') {
    cabecaG.add(cil(.5, .54, .09, '#e8c27a', 0, .36, 0, 18));
    cabecaG.add(cil(.27, .3, .24, '#e8c27a', 0, .48, 0, 16));
  }
  g.scale.setScalar(altura);
  g.userData = {
    pecas, bracos, pernas, cabecaG, altura,
    x: 0, z: 0, dir: 0, alvo: null, vel: 1.6, andando: false, dancando: 0,
    gesticulando: 0, acenando: 0, pulando: 0, sentado: false, fase: rnd(0, 9),
    mixer: null, acaoAndar: null, acaoParado: null, glb: null,
  };
  return g;
}
// Dona Cida: vestido, avental, coque grisalho, óculos vermelhos, chinelo, vassoura
function donaCida() {
  const g = pessoa({
    pele: '#f2c094', vestido: '#7b4fa6', cabelo: '#d9d9d9', estiloCabelo: 'coque',
    oculos: true, sapato: '#e86a92', altura: 1.06,
  });
  const pecas = g.userData.pecas;
  const avental = caixa(.54, .66, .1, '#fff6e8', 0, 1.1, .28); avental.rotation.x = .1; pecas.add(avental);
  pecas.add(caixa(.56, .12, .1, '#ffd66b', 0, 1.42, .3)); // barrinha do avental
  pecas.add(bola(.09, '#ffd66b', 0, 1.52, .3, { emissive: '#ffbf3f', emissiveIntensity: .35 })); // broche
  // caderninho da síndica no bolso do avental
  pecas.add(caixa(.2, .28, .05, '#b3242a', .16, .98, .35));
  // vassoura na mão direita (grupo próprio p/ animar)
  const vassoura = new THREE.Group(); vassoura.position.set(.58, .98, .2); vassoura.rotation.z = .42; pecas.add(vassoura);
  vassoura.add(cil(.035, .035, 1.55, '#a0703d', 0, .34, 0));
  const cerdas = new THREE.Mesh(new THREE.ConeGeometry(.21, .52, 12), M('#e8c27a'));
  cerdas.position.y = -.66; cerdas.rotation.x = Math.PI; cerdas.castShadow = true; vassoura.add(cerdas);
  const amarra = cil(.09, .11, .14, '#b3242a', 0, -.42, 0, 10); vassoura.add(amarra);
  // guarda-chuva (cena do vazamento)
  const guardaChuva = new THREE.Group(); guardaChuva.position.set(.5, 2.2, .12); guardaChuva.rotation.z = .3;
  guardaChuva.visible = false; pecas.add(guardaChuva);
  const copaG = new THREE.Mesh(new THREE.ConeGeometry(.95, .42, 16, 1, true), M('#e62117', { side: THREE.DoubleSide }));
  copaG.position.y = .5; copaG.castShadow = true; guardaChuva.add(copaG);
  guardaChuva.add(cil(.03, .03, 1.0, '#37415c', 0, -.05, 0));
  guardaChuva.add(bola(.07, '#ffd66b', 0, .76, 0));
  // caixa de ferramentas (cena do elevador)
  const ferramentas = new THREE.Group(); ferramentas.position.set(-.62, .62, .15);
  ferramentas.visible = false; pecas.add(ferramentas);
  ferramentas.add(caixa(.62, .34, .34, '#c22e2e', 0, 0, 0));
  ferramentas.add(caixa(.64, .08, .36, '#8f1f1f', 0, .2, 0));
  const alca = new THREE.Mesh(new THREE.TorusGeometry(.17, .03, 8, 16, Math.PI), M('#37415c'));
  alca.position.y = .24; ferramentas.add(alca);
  // regador (piloto automático regando as plantinhas)
  const regador = new THREE.Group(); regador.position.set(.6, .78, .3); regador.visible = false; pecas.add(regador);
  regador.add(cil(.2, .24, .38, '#2bb3c0', 0, 0, 0, 14));
  const bico = cil(.035, .07, .5, '#2bb3c0', .3, .05, 0, 8); bico.rotation.z = 1.1; regador.add(bico);
  g.userData.vassoura = vassoura;
  g.userData.guardaChuva = guardaChuva;
  g.userData.ferramentas = ferramentas;
  g.userData.regador = regador;
  g.userData.modo = 'anda'; g.userData.ate = 0; g.userData.varrendo = false; g.userData.regando = false;
  return g;
}
const cida = donaCida(); cida.position.set(0, 0, 4); scene.add(cida);
cida.userData.x = 0; cida.userData.z = 4;
// entregador de boné com caixa
function entregador() {
  const g = pessoa({ pele: '#8d5a3b', camisa: '#2f6fd6', calca: '#37415c', cabelo: '#14161f', chapeu: 'bone', corChapeu: '#e62117', altura: 1.02 });
  const caixaEnt = new THREE.Group(); caixaEnt.position.set(0, 1.02, .52); g.userData.pecas.add(caixaEnt);
  caixaEnt.add(caixa(.74, .56, .56, '#c9a36b', 0, 0, 0));
  caixaEnt.add(caixa(.76, .1, .15, '#a8824f', 0, .27, 0));
  caixaEnt.add(plano(.4, .26, M('#ffffff'), 0, .02, .29));
  g.userData.caixaEnt = caixaEnt;
  g.userData.bracos.esq.rotation.x = -1.15; g.userData.bracos.dir.rotation.x = -1.15;
  g.visible = false; scene.add(g);
  return g;
}
const npcEntregador = entregador();
// vizinhos variados (pool p/ cenas, festa e passeios)
const VIZINHOS_DEF = [
  { pele: '#c68863', camisa: '#2bb3c0', calca: '#37415c', cabelo: '#241a12', estiloCabelo: 'curto', altura: 1.0 },
  { pele: '#f2c094', vestido: '#ff8fab', cabelo: '#5a3a22', estiloCabelo: 'longo', altura: .96, sapato: '#b3242a' },
  { pele: '#8d5a3b', camisa: '#ffd166', calca: '#7a4a26', cabelo: '#14161f', estiloCabelo: 'cacheado', altura: 1.05 },
  { pele: '#f7cfa5', vestido: '#37b6e8', cabelo: '#d9d9d9', estiloCabelo: 'coque', altura: .93, sapato: '#37415c' },
  { pele: '#a06a42', camisa: '#e8e8e8', calca: '#5a7d4e', cabelo: '#3a2a1a', estiloCabelo: 'careca', altura: 1.08, chapeu: 'palha' },
  { pele: '#e8b08a', camisa: '#7be04a', calca: '#2f6fd6', cabelo: '#b3543f', estiloCabelo: 'curto', altura: .9 },
];
const vizinhos = VIZINHOS_DEF.map((def) => {
  const v = pessoa(def); v.visible = false; scene.add(v); return v;
});
// cachorrinho articulado
function cachorro() {
  const g = new THREE.Group();
  const pecas = new THREE.Group(); g.add(pecas);
  const cor = '#d98a4a', corClara = '#f2c094';
  const corpo = bola(.34, cor, 0, .52, 0); corpo.scale.set(.88, .82, 1.45); pecas.add(corpo);
  pecas.add(bola(.2, corClara, 0, .42, .18)); // peitinho
  const cabecaG = new THREE.Group(); cabecaG.position.set(0, .78, .52); pecas.add(cabecaG);
  cabecaG.add(bola(.27, cor, 0, 0, 0));
  const focinho = bola(.15, corClara, 0, -.07, .24); focinho.scale.set(.9, .75, 1.1); cabecaG.add(focinho);
  cabecaG.add(bola(.06, '#241a12', 0, -.03, .4));
  const lingua = caixa(.11, .03, .2, '#ff8fab', 0, -.17, .3); lingua.rotation.x = .35; cabecaG.add(lingua);
  const orelhas = [];
  for (const sx of [-1, 1]) {
    cabecaG.add(bola(.045, '#241a12', sx * .12, .08, .23));
    const orelha = bola(.13, '#a85a2e', sx * .24, .1, -.02);
    orelha.scale.set(.45, 1.25, .8); orelha.rotation.z = sx * .35; cabecaG.add(orelha); orelhas.push(orelha);
  }
  const coleira = new THREE.Mesh(new THREE.TorusGeometry(.24, .045, 8, 18), M('#c22e2e'));
  coleira.position.set(0, .66, .42); coleira.rotation.x = 1.15; pecas.add(coleira);
  pecas.add(bola(.06, '#ffd66b', 0, .46, .58, { emissive: '#ffbf3f', emissiveIntensity: .4 }));
  const patas = [];
  for (const [px, pz] of [[-.18, .32], [.18, .32], [-.18, -.34], [.18, -.34]]) {
    const piv = new THREE.Group(); piv.position.set(px, .42, pz); pecas.add(piv);
    piv.add(cil(.07, .06, .42, cor, 0, -.2, 0));
    piv.add(bola(.085, corClara, 0, -.42, .04));
    patas.push(piv);
  }
  const raboPiv = new THREE.Group(); raboPiv.position.set(0, .66, -.48); pecas.add(raboPiv);
  const rabo = cil(.04, .025, .52, cor, 0, .22, -.08); rabo.rotation.x = -.5; raboPiv.add(rabo);
  raboPiv.add(bola(.07, corClara, 0, .46, -.2));
  g.userData = {
    pecas, patas, raboPiv, orelhas, cabecaG, x: 0, z: 0, dir: 0, alvo: null, vel: 3.4,
    andando: false, sentado: false, fase: 0, mixer: null, acaoAndar: null, acaoParado: null, glb: null,
  };
  g.visible = false; scene.add(g);
  return g;
}
const cao = cachorro();

// ---------------------------------------------------------------- GLTF opcional
// Tenta carregar os .glb; 404 = fica nas pecinhas (sem erro além do 404 da rede).
const carregadorGLB = new GLTFLoader();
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
function aplicaGLB(alvo, gltf, alturaAlvo) {
  const modelo = normalizaGLB(cloneSkinned(gltf.scene), alturaAlvo);
  alvo.add(modelo);
  alvo.userData.glb = modelo;
  if (alvo.userData.pecas) alvo.userData.pecas.visible = false;
  if (gltf.animations && gltf.animations.length) {
    const mixer = new THREE.AnimationMixer(modelo);
    const acha = (re) => gltf.animations.find((a) => re.test(a.name));
    const clipAndar = acha(/andar|walk|run|correr|trot/i);
    const clipParado = acha(/parado|idle|stand|sentado|sit/i);
    alvo.userData.mixer = mixer;
    if (clipAndar) { alvo.userData.acaoAndar = mixer.clipAction(clipAndar); alvo.userData.acaoAndar.play(); }
    if (clipParado) { alvo.userData.acaoParado = mixer.clipAction(clipParado); alvo.userData.acaoParado.play(); }
  }
}
async function tentaGLB(url, aplicar) {
  try {
    const r = await fetch(url, { method: 'HEAD' });
    if (!r.ok) return; // não existe: pecinhas mesmo
  } catch { return; }
  carregadorGLB.load(url, aplicar, undefined, () => { /* mantém pecinhas */ });
}
tentaGLB('models/cida.glb', (g) => aplicaGLB(cida, g, 2.35));
tentaGLB('models/vizinho.glb', (g) => vizinhos.forEach((v) => aplicaGLB(v, g, 1.95))); // grupo já escala por altura
tentaGLB('models/cachorro.glb', (g) => aplicaGLB(cao, g, .85));
tentaGLB('models/arvore.glb', (g) => arvores.forEach((a) => {
  const modelo = normalizaGLB(cloneSkinned(g.scene), 4.6); // grupo já escala
  a.add(modelo); a.userData.pecas.visible = false;
}));

// ---------------------------------------------------------------- movimento
function mandaPara(obj, x, z, vel = null) {
  obj.userData.alvo = { x, z };
  if (vel) obj.userData.vel = vel;
}
function teletransporta(obj, x, z, dir = 0) {
  const u = obj.userData;
  u.x = x; u.z = z; u.dir = dir; u.alvo = null;
  obj.position.set(x, 0, z); obj.rotation.y = dir;
}
// avança em direção ao alvo; devolve true se está andando
function passoMovimento(obj, dt) {
  const u = obj.userData;
  u.andando = false;
  if (!u.alvo) return false;
  const dx = u.alvo.x - u.x, dz = u.alvo.z - u.z;
  const d = Math.hypot(dx, dz);
  if (d < .22) { u.alvo = null; return false; }
  u.andando = true;
  const vel = u.vel || 1.6;
  u.x += dx / d * vel * dt; u.z += dz / d * vel * dt;
  const dirAlvo = Math.atan2(dx, dz);
  let dd = dirAlvo - u.dir;
  while (dd > Math.PI) dd -= Math.PI * 2;
  while (dd < -Math.PI) dd += Math.PI * 2;
  u.dir += dd * Math.min(1, dt * 8);
  return true;
}
// animação procedural de pessoa (andar, dançar, gesticular, acenar, pular, sentar)
function animaPessoa(obj, t, dt) {
  const u = obj.userData;
  if (u.mixer) {
    u.mixer.update(dt);
    const querAndar = u.andando || u.dancando > 0;
    if (u.acaoAndar && u.acaoParado) {
      u.acaoAndar.weight += ((querAndar ? 1 : 0) - u.acaoAndar.weight) * Math.min(1, dt * 6);
      u.acaoParado.weight = 1 - u.acaoAndar.weight;
    } else if (u.acaoAndar) u.acaoAndar.timeScale = querAndar ? 1 : .25;
    if (u.glb && !u.acaoAndar) u.glb.position.y = u.andando ? Math.abs(Math.sin(t * 7 + u.fase)) * .06 : Math.sin(t * 2 + u.fase) * .015;
    if (u.dancando > 0) u.dancando -= dt;
    obj.position.set(u.x, u.pulando > 0 ? Math.abs(Math.sin(t * 6 + u.fase)) * .22 : 0, u.z);
    obj.rotation.set(0, u.dancando > 0 ? u.dir + Math.sin(t * 3 + u.fase) * .8 : u.dir, 0);
    return;
  }
  const { bracos, pernas, cabecaG } = u;
  const f = u.fase;
  let y = Math.sin(t * 2 + f) * .015, rotY = u.dir, rotZ = 0;
  // zera poses antes de aplicar a atual
  bracos.esq.rotation.set(0, 0, -.14); bracos.dir.rotation.set(0, 0, .14);
  pernas.esq.rotation.x = 0; pernas.dir.rotation.x = 0;
  cabecaG.rotation.set(0, Math.sin(t * .7 + f) * .18, 0);
  if (u.dancando > 0) {
    u.dancando -= dt;
    y = Math.abs(Math.sin(t * 6 + f)) * .14;
    rotY = u.dir + Math.sin(t * 3 + f) * .85;
    rotZ = Math.sin(t * 6 + f) * .1;
    bracos.esq.rotation.z = -2.5 + Math.sin(t * 6 + f) * .55;
    bracos.dir.rotation.z = 2.5 - Math.cos(t * 6 + f) * .55;
    pernas.esq.rotation.x = Math.sin(t * 6 + f) * .5;
    pernas.dir.rotation.x = -Math.sin(t * 6 + f) * .5;
    cabecaG.rotation.z = Math.sin(t * 6 + f) * .16;
  } else if (u.pulando > 0) {
    y = Math.abs(Math.sin(t * 6.5 + f)) * .24;
    bracos.esq.rotation.z = -2.9 + Math.sin(t * 9 + f) * .35;
    bracos.dir.rotation.z = 2.9 - Math.sin(t * 9 + f) * .35;
    pernas.esq.rotation.x = .35; pernas.dir.rotation.x = -.2;
  } else if (u.andando) {
    const passo = t * (u.vel > 2 ? 10.5 : 7.5) + f;
    y = Math.abs(Math.sin(passo)) * .07;
    rotZ = Math.sin(passo) * .04;
    pernas.esq.rotation.x = Math.sin(passo) * .62;
    pernas.dir.rotation.x = -Math.sin(passo) * .62;
    bracos.esq.rotation.x = -Math.sin(passo) * .55;
    bracos.dir.rotation.x = Math.sin(passo) * .55;
    if (u.acenando > 0) { u.acenando -= dt; bracos.dir.rotation.z = 2.75 + Math.sin(t * 10 + f) * .45; }
    cabecaG.rotation.y = 0;
  } else if (u.acenando > 0) {
    u.acenando -= dt;
    bracos.dir.rotation.z = 2.75 + Math.sin(t * 10 + f) * .45;
    bracos.esq.rotation.x = Math.sin(t * 2 + f) * .1;
  } else if (u.gesticulando > 0) {
    u.gesticulando -= dt;
    // falando: gesticula com as mãos, cabeça acompanha
    bracos.esq.rotation.x = -.55 + Math.sin(t * 4.6 + f) * .38;
    bracos.dir.rotation.x = -.55 + Math.cos(t * 4.1 + f) * .38;
    bracos.esq.rotation.z = -.4 + Math.sin(t * 3.2 + f) * .18;
    bracos.dir.rotation.z = .4 - Math.cos(t * 3.6 + f) * .18;
    cabecaG.rotation.z = Math.sin(t * 2.8 + f) * .09;
    cabecaG.rotation.x = Math.sin(t * 4.4 + f) * .06;
  } else {
    bracos.esq.rotation.x = Math.sin(t * 1.8 + f) * .09;
    bracos.dir.rotation.x = -Math.sin(t * 1.8 + f) * .09;
  }
  obj.position.set(u.x, y, u.z);
  obj.rotation.set(0, rotY, rotZ);
}
function animaCao(t, dt) {
  const u = cao.userData;
  if (u.mixer) {
    u.mixer.update(dt);
    if (u.acaoAndar && u.acaoParado) {
      u.acaoAndar.weight += ((u.andando ? 1 : 0) - u.acaoAndar.weight) * Math.min(1, dt * 6);
      u.acaoParado.weight = 1 - u.acaoAndar.weight;
    }
    cao.position.set(u.x, u.andando ? Math.abs(Math.sin(t * 11)) * .05 : 0, u.z);
    cao.rotation.y = u.dir;
    return;
  }
  const { patas, raboPiv, orelhas, cabecaG } = u;
  let y = 0, rotX = 0;
  if (u.sentado) {
    rotX = -.62; y = .12;
    patas[0].rotation.x = .9; patas[1].rotation.x = .9;
    patas[2].rotation.x = -.4; patas[3].rotation.x = -.4;
    cabecaG.rotation.x = .55 + Math.sin(t * 2.2) * .07;
    raboPiv.rotation.y = Math.sin(t * 13) * .65; // abanando feliz
  } else if (u.andando) {
    const passo = t * 13;
    y = Math.abs(Math.sin(passo)) * .09;
    patas[0].rotation.x = Math.sin(passo) * .85;
    patas[3].rotation.x = Math.sin(passo) * .85;
    patas[1].rotation.x = -Math.sin(passo) * .85;
    patas[2].rotation.x = -Math.sin(passo) * .85;
    cabecaG.rotation.x = Math.sin(passo) * .1;
    raboPiv.rotation.y = Math.sin(t * 10) * .5;
    orelhas.forEach((o, i) => { o.rotation.x = Math.sin(passo + i) * .4; });
  } else {
    patas.forEach((p) => { p.rotation.x *= .8; });
    cabecaG.rotation.y = Math.sin(t * 1.4) * .4;
    raboPiv.rotation.y = Math.sin(t * 7) * .55;
    y = Math.sin(t * 2.4) * .012;
  }
  cao.position.set(u.x, y, u.z);
  cao.rotation.y = u.dir;
  cao.rotation.x = rotX;
}

// ---------------------------------------------------------------- papel/áudio
// Só a tela com papel.voz toca som e emite tocou/cenaFim. Se o servidor nunca
// mandar 'papel', esta tela (que iniciou) assume. Sem papel, assume também.
let papelConhecido = false, papelVoz = false, iniciado = false;
const souResponsavel = () => (papelConhecido ? papelVoz : iniciado);
const somPermitido = () => iniciado && (!papelConhecido || papelVoz) && PARAM.volume > 0;

// ---------------------------------------------------------------- sons sintetizados
let actx = null, ganhoMestre = null;
function audioCtx() {
  if (!actx) {
    actx = new (window.AudioContext || window.webkitAudioContext)();
    ganhoMestre = actx.createGain();
    ganhoMestre.gain.value = PARAM.volume;
    ganhoMestre.connect(actx.destination);
  }
  if (actx.state === 'suspended') actx.resume();
  return actx;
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
const somInterfone = () => { bip(880, .18, 'square', .055); bip(660, .24, 'square', .055, .22); bip(880, .18, 'square', .055, .58); bip(660, .32, 'square', .055, .8); };
const somElevadorDing = () => { bip(1318, .5, 'sine', .1); bip(1975, .4, 'sine', .05, .02); };
const somElevadorTranco = () => { ruidoSom(.45, .16, 220, 0, 'lowpass'); bip(90, .4, 'sawtooth', .06, 0, 55); };
const somLatido = (n = 2) => { for (let i = 0; i < n; i++) bip(620, .13, 'square', .09, i * .24, 300); };
const somAgua = () => { ruidoSom(2.6, .2, 1100); ruidoSom(2.2, .12, 2400, .2, 'highpass'); };
const somSplash = () => { ruidoSom(.7, .26, 700); ruidoSom(.5, .16, 1500, .14); };
const somChiado = () => { ruidoSom(3.2, .07, 5200, 0, 'highpass'); ruidoSom(2.6, .05, 3400, .5, 'highpass'); };
const somPlim = () => { bip(1046, .16, 'sine', .12); bip(1568, .26, 'sine', .1, .12); };
const somRisada = () => [0, .15, .3, .45, .6].forEach((q, i) => bip(540 - i * 42, .12, 'triangle', .1, q, 390 - i * 28));
const somFanfarra = () => [523, 659, 784, 1046].forEach((f, i) => { bip(f, .34, 'triangle', .14, i * .15); bip(f * 2, .3, 'sine', .05, i * .15); });
const somFesta = () => {
  const notas = [523, 587, 659, 784, 659, 587, 523, 587, 659, 880, 784, 659, 587, 523];
  notas.forEach((f, i) => {
    bip(f, .24, 'triangle', .1, i * .27);
    if (i % 2 === 0) ruidoSom(.07, .05, 7000, i * .27, 'highpass'); // chocalho
    if (i % 4 === 0) bip(131, .3, 'sine', .13, i * .27);            // surdo
  });
};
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
// cardápio gerado do mapa compartilhado
{
  const card = $('cardapio');
  for (const c of CENAS_ORD) {
    const lin = document.createElement('div');
    lin.className = 'lin contorno';
    const ic = document.createElement('span'); ic.className = 'ic'; ic.textContent = c.icone || '🎁';
    const txt = document.createElement('span');
    const b = document.createElement('b'); b.textContent = `+${fmt(c.pontos)}`;
    const em = document.createElement('em'); em.textContent = ` ${c.rotulo || c.chave}`;
    txt.append(b, em); lin.append(ic, txt); card.appendChild(lin);
  }
}
let metaAtual = null;
function atualizaMetaHUD(meta) {
  if (!meta) return;
  metaAtual = meta;
  const alvo = meta.alvo || 0, pontos = meta.pontos || 0;
  const falta = meta.falta != null ? meta.falta : Math.max(0, alvo - pontos);
  const nomeFase = meta.nome || nomeDaFase(meta.fase);
  if (alvo > 0 && falta > 0) {
    $('meta-falta').textContent = `Falta ${fmt(falta)} para ${nomeFase}`;
    $('meta-pontos').textContent = `${fmt(pontos)} / ${fmt(alvo)} pontos da reforma`;
    $('meta-barra').style.width = clamp(pontos / alvo * 100, 0, 100) + '%';
  } else if (alvo > 0) {
    $('meta-falta').textContent = `Meta batida: ${nomeFase}! 🎉`;
    $('meta-pontos').textContent = `${fmt(pontos)} / ${fmt(alvo)} pontos da reforma`;
    $('meta-barra').style.width = '100%';
  } else {
    $('meta-falta').textContent = 'Todas as reformas prontas! 🎉🏢';
    $('meta-pontos').textContent = meta.total ? `${fmt(meta.total)} pontos no total` : '';
    $('meta-barra').style.width = '100%';
  }
}
function nomeDaFase(fase) {
  const f = Array.isArray(FASES_REFORMA) ? FASES_REFORMA[fase || 0] : null;
  if (f) return f.nome || f.rotulo || f.texto || 'a próxima reforma';
  return ['reformar a portaria', 'pintar a fachada do prédio', 'trocar o elevador velho',
    'fazer a piscina do condomínio', 'reformar o salão de festas'][fase || 0] || 'a próxima reforma';
}
function confeteDOM(qtd = 90) {
  for (let i = 0; i < qtd; i++) {
    const d = document.createElement('div');
    d.className = 'confete';
    d.style.left = Math.random() * 100 + 'vw';
    const tam = rnd(7, 15);
    d.style.width = tam + 'px'; d.style.height = tam * rnd(.5, 1) + 'px';
    d.style.background = sorteia(['#ff3b5c', '#ffc02e', '#37c3ff', '#7be04a', '#b46bff', '#ff8fab']);
    d.style.animationDuration = rnd(2.2, 4.2) + 's';
    d.style.animationDelay = rnd(0, .5) + 's';
    document.body.appendChild(d);
    setTimeout(() => d.remove(), 5200);
  }
}
// coraçõezinhos subindo (like/follow/share)
let ultimoSocial = 0;
function coracoes(tipo, qtd = 1) {
  const agora = performance.now();
  if (agora - ultimoSocial < 350) return; // não inundar a tela
  ultimoSocial = agora;
  const caixaEl = $('coracoes');
  const simbolo = tipo === 'follow' ? '💛' : tipo === 'share' ? '💙' : '❤️';
  const n = clamp(4 + Math.min(qtd || 1, 20), 5, 16);
  for (let i = 0; i < n; i++) {
    const s = document.createElement('span');
    s.className = 'coracao';
    s.textContent = Math.random() < .18 ? '💖' : simbolo;
    s.style.left = rnd(58, 94) + 'vw';
    s.style.fontSize = rnd(20, 42) + 'px';
    s.style.setProperty('--dx', rnd(-70, 70) + 'px');
    s.style.animationDuration = rnd(2.6, 4.4) + 's';
    s.style.animationDelay = rnd(0, .7) + 's';
    caixaEl.appendChild(s);
    setTimeout(() => s.remove(), 5600);
  }
}
// foto redonda (imagem ou inicial colorida)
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
    img.onerror = () => { img.remove(); el.textContent = icone || '🎁'; };
    img.src = presenteImg;
    el.appendChild(img);
  } else el.textContent = icone || '';
}

// ---------------------------------------------------------------- fila de falas
const filaFalas = [];
let falandoAgora = false;
let cidaFalando = false, streamerFalando = false;
const audioEl = new Audio();
audioEl.preload = 'auto';
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
function estimaDuracao(texto) {
  return clamp(1.6 + (texto || '').length / 13.5, 2.2, 11);
}
function vozTTS(quem) {
  if (!window.speechSynthesis) return null;
  const vozes = speechSynthesis.getVoices().filter((v) => v.lang && v.lang.toLowerCase().startsWith('pt'));
  if (!vozes.length) return null;
  const feminina = /maria|francisca|luciana|camila|vitoria|vitória|fernanda|female|mulher/i;
  const masculina = /daniel|ricardo|antonio|antônio|felipe|male|homem/i;
  if (quem === 'cida') return vozes.find((v) => feminina.test(v.name)) || vozes[0];
  return vozes.find((v) => masculina.test(v.name)) || vozes[vozes.length - 1];
}
if (window.speechSynthesis) speechSynthesis.getVoices(); // aquece a lista de vozes
function tocaTTS(texto, quem, timeoutMs) {
  return new Promise((resolve) => {
    if (!window.speechSynthesis) { setTimeout(resolve, timeoutMs); return; }
    const u = new SpeechSynthesisUtterance(String(texto).replace(/k{3,}/gi, 'ha ha ha').replace(/[*_#]/g, ''));
    u.lang = 'pt-BR';
    u.volume = PARAM.volume;
    if (quem === 'cida') { u.pitch = 1.15; u.rate = 1.0; }
    else { u.pitch = .85; u.rate = 1.05; }
    const v = vozTTS(quem); if (v) u.voice = v;
    let feito = false;
    const fim = () => { if (!feito) { feito = true; resolve(); } };
    u.onend = fim; u.onerror = fim;
    setTimeout(fim, timeoutMs); // segurança: nunca trava a fila
    try { speechSynthesis.speak(u); } catch { fim(); }
  });
}
function tocaAudioServidor(url, timeoutMs) {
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
    audioEl.volume = PARAM.volume;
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
  const quem = f.quem === 'streamer' ? 'streamer' : 'cida';
  const texto = String(f.texto || '');
  const durEst = estimaDuracao(texto);
  if (quem === 'cida') {
    cidaFalando = true;
    const arroba = (f.arroba || f.nome || '').replace(/^@/, '');
    if (arroba || f.foto) {
      $('balao-quem').style.display = 'flex';
      preencheFoto($('balao-foto'), f.foto, arroba || f.nome);
      $('balao-nome').textContent = '@' + (arroba || f.nome);
      preenchePresente($('balao-presente'), f.presenteImg, f.qtd ? '🎁' : '');
      $('balao-qtd').textContent = f.qtd > 1 ? `x${f.qtd}` : '';
    } else $('balao-quem').style.display = 'none';
    const perg = $('balao-pergunta');
    if (f.pergunta) { perg.textContent = `💬 “${f.pergunta}”`; perg.style.display = 'block'; }
    else perg.style.display = 'none';
    $('balao-txt').textContent = texto;
    $('balao').classList.add('mostra');
  } else {
    streamerFalando = true;
    const el = $('streamer-fala');
    el.textContent = texto;
    el.classList.add('mostra');
    $('facecam').classList.add('falando');
    $('facecam').classList.toggle('rindo', !!f.rindo);
    if (f.rindo) somRisada();
  }
  const inicio = performance.now();
  if (somPermitido()) {
    const resultado = f.audio ? await tocaAudioServidor(f.audio, (durEst + 6) * 1000) : 'erro';
    // sem áudio (ou áudio que nem começou): TTS. Timeout = já falou demais, não repete.
    if (resultado === 'erro') await tocaTTS(texto, quem, (durEst * 1.7 + 2.5) * 1000);
  }
  // balão fica pelo menos o tempo de leitura + um tempinho
  const decorrido = (performance.now() - inicio) / 1000;
  await espera(Math.max(650, (durEst + .9 - decorrido) * 1000));
  if (quem === 'cida') { $('balao').classList.remove('mostra'); cidaFalando = false; }
  else {
    $('streamer-fala').classList.remove('mostra');
    $('facecam').classList.remove('falando', 'rindo');
    streamerFalando = false;
  }
  await espera(180); // respiro entre falas
}

// ---------------------------------------------------------------- socket
let sock = null;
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
    if (e.meta) { atualizaMetaHUD(e.meta); aplicaFases(e.meta.fase); }
    if (e.live) {
      if (e.live.conectado) mostraStatus(`Live conectada: @${(e.live.usuario || PARAM.usuario || '').replace(/^@/, '')} 🔴`);
      else if (!PARAM.teste) mostraStatus('Aguardando a live entrar no ar…', true, 7000);
    }
  });
  sock.on('cena', (c) => { if (c && c.cena) enfileiraCena(c); });
  sock.on('fala', (f) => { if (f && f.texto) { filaFalas.push(f); processaFalas(); } });
  sock.on('meta', (m) => {
    if (!m) return;
    if (m.meta) atualizaMetaHUD(m.meta);
    if (m.bateu) {
      confeteDOM(150);
      somFanfarra();
      cida.userData.dancando = Math.max(cida.userData.dancando, 3.2);
      const faseNova = (m.meta && m.meta.fase != null) ? m.meta.fase : faseVisual + 1; // faseNova do servidor é o NOME; o índice vem em meta.fase
      aplicaFases(faseNova, { celebrar: true });
      mostraStatus('META BATIDA! Reforma entregue! 🎉', true, 6000);
    } else if (m.meta) aplicaFases(m.meta.fase);
  });
  sock.on('social', (s) => { if (s) coracoes(s.tipo, s.qtd); });
}

// ---------------------------------------------------------------- cenas
let cenaRodando = null;
const filaCenas = [];
function enfileiraCena(c) {
  if (c.meta) { atualizaMetaHUD(c.meta); aplicaFases(c.meta.fase); }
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
  preenchePresente(pres, c.presenteImg, (CENAS[c.cena] || {}).icone || '🎁');
  el.append(foto, nome, pres);
  if (c.qtd > 1) {
    const q = document.createElement('span'); q.className = 'qtd contorno'; q.textContent = `x${c.qtd}`; el.appendChild(q);
  }
  if (c.pontos) {
    const p = document.createElement('span'); p.className = 'pts contorno'; p.textContent = `+${fmt(c.pontos)}`; el.appendChild(p);
  }
  el.classList.add('mostra');
}
// balãozinho 3D de texto (ex.: "SOCORRO!" no elevador)
function textoSprite(texto, corFundo = '#ffffff', corTexto = '#b3242a') {
  const tex = texCanvas(512, 160, (g, w, h) => {
    g.fillStyle = corFundo;
    g.beginPath(); g.roundRect(8, 8, w - 16, h - 42, 42); g.fill();
    g.beginPath(); g.moveTo(w / 2 - 26, h - 40); g.lineTo(w / 2 + 26, h - 40); g.lineTo(w / 2, h - 4); g.fill();
    g.strokeStyle = corTexto; g.lineWidth = 9;
    g.beginPath(); g.roundRect(12, 12, w - 24, h - 50, 38); g.stroke();
    g.fillStyle = corTexto; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '900 74px Arial'; g.fillText(texto, w / 2, (h - 34) / 2 + 4);
  });
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  sp.scale.set(2.6, .81, 1); sp.visible = false; scene.add(sp);
  return sp;
}
const balaoSocorro = textoSprite('SOCORRO!');
balaoSocorro.position.set(7.6, 4.9, -2.0);
const balaoAu = textoSprite('AU AU!', '#fff7e0', '#a85a2e');
balaoAu.scale.set(1.7, .53, 1);

function escondeNPCs() {
  vizinhos.forEach((v) => { v.visible = false; v.userData.alvo = null; v.userData.dancando = 0; v.userData.pulando = 0; });
  npcEntregador.visible = false; npcEntregador.userData.alvo = null;
  cao.visible = false; cao.userData.alvo = null; cao.userData.sentado = false;
  balaoSocorro.visible = false; balaoAu.visible = false;
}
function cidaVai(x, z, vel = 2.3) {
  cida.userData.modo = 'cena';
  cida.userData.varrendo = false; cida.userData.regando = false;
  mandaPara(cida, x, z, vel);
}

const CENAS_IMPL = {
  // 🔔 entregador perdido no interfone; Cida vai implicar na portaria
  interfone: {
    inicio(c) {
      somInterfone();
      teletransporta(npcEntregador, -11.5, 12.8, 2.6);
      npcEntregador.visible = true;
      npcEntregador.userData.caixaEnt.visible = true;
      mandaPara(npcEntregador, -10.1, 5.9, 2.5);
      cidaVai(-7.7, 4.5);
    },
    update(c, dt) {
      portaria.luzInterfone.material.emissiveIntensity = Math.sin(c.t * 10) > 0 ? 2.4 : .15;
      const u = npcEntregador.userData;
      if (!u.alvo && c.t < 5) { // confere o endereço, coça a cabeça, olha pros lados
        u.dir = 2.5 + Math.sin(c.t * 1.9) * .55;
        npcEntregador.rotation.y = u.dir;
        u.cocando = true;
      }
      umaVez(c, 'toca2', c.t > 2.7, () => somInterfone());
      umaVez(c, 'cidaAponta', c.t > 2.2 && !cida.userData.alvo, () => { cida.userData.gesticulando = 2.6; });
      umaVez(c, 'cancela', c.t > 5.0, () => { portaria.cancelaAlvo = 1; somPlim(); });
      umaVez(c, 'entra', c.t > 5.3, () => { npcEntregador.userData.cocando = false; mandaPara(npcEntregador, -8.7, 4.3, 1.9); });
      umaVez(c, 'sai', c.t > 6.6, () => {
        cida.userData.gesticulando = 1.4; // "é o prédio do lado!"
        mandaPara(npcEntregador, -12.2, 13.2, 3.1);
      });
    },
    fim() {
      portaria.luzInterfone.material.emissiveIntensity = .15;
      portaria.cancelaAlvo = 0;
      npcEntregador.visible = false;
    },
  },
  // 📦 entregador deixa a caixa; vizinho busca agradecendo
  encomenda: {
    inicio(c) {
      teletransporta(npcEntregador, -3.5, 12.8, 3.4);
      npcEntregador.visible = true;
      npcEntregador.userData.caixaEnt.visible = true;
      mandaPara(npcEntregador, -7.1, 5.1, 2.7);
      portaria.cancelaAlvo = 1;
      cidaVai(-6.1, 4.3, 2.0);
      const viz = vizinhos[1];
      teletransporta(viz, 0.4, -6.2, 0);
      viz.visible = true;
    },
    update(c) {
      const viz = vizinhos[1];
      umaVez(c, 'deixa', c.t > 2.1, () => {
        npcEntregador.userData.caixaEnt.visible = false;
        caixaEncomenda.position.set(-7.1, 0, 4.35);
        caixaEncomenda.rotation.y = .4;
        caixaEncomenda.visible = true;
        somPlim();
        portaria.luzInterfone.material.emissiveIntensity = 2.2;
        mandaPara(npcEntregador, -2.5, 12.8, 2.9);
        mandaPara(viz, -6.3, 4.5, 2.5);
      });
      umaVez(c, 'pega', c.t > 5.0, () => {
        caixaEncomenda.visible = false;
        viz.userData.acenando = 1.8; // agradecendo
        cida.userData.gesticulando = 1.6;
        somPlim();
      });
      umaVez(c, 'volta', c.t > 5.9, () => mandaPara(viz, 0.4, -6.2, 2.4));
      if (c.t > 3) portaria.luzInterfone.material.emissiveIntensity = Math.sin(c.t * 8) > 0 ? 1.6 : .15;
    },
    fim() {
      portaria.cancelaAlvo = 0;
      caixaEncomenda.visible = false;
      portaria.luzInterfone.material.emissiveIntensity = .15;
      escondeNPCs();
    },
  },
  // 🛗 elevador travado, vizinho pedindo socorro, Cida conserta no painel
  elevador: {
    inicio(c) {
      somElevadorTranco();
      const viz = vizinhos[0];
      teletransporta(viz, 7.32, -2.82, -.28);
      viz.visible = true;
      viz.userData.pulando = 1;
      balaoSocorro.visible = true;
      elevador.tremendo = 1;
      elevador.aberturaAlvo = .36;
      cida.userData.ferramentas.visible = true;
      cida.userData.vassoura.visible = false;
      cidaVai(8.55, -0.85, 2.5);
    },
    update(c, dt) {
      const viz = vizinhos[0];
      balaoSocorro.position.y = 4.9 + Math.sin(c.t * 5) * .09;
      elevador.luz.material.emissiveIntensity = Math.sin(c.t * 9) > 0 ? 2 : .2;
      umaVez(c, 'tranco2', c.t > 2.8, () => somElevadorTranco());
      // Cida mexendo no painel: inclinada, faíscas
      const mexendo = c.t > 2.4 && c.t < 6.0;
      cida.userData.inclinada = mexendo ? .38 : 0;
      if (mexendo && !cida.userData.alvo) {
        cida.userData.dir = -2.75 + Math.sin(c.t * 6) * .06;
        faiscaPart.pontos.visible = true;
        const { pos, n, sementes } = faiscaPart;
        for (let i = 0; i < n; i++) {
          const s = (sementes[i] + c.t * 2.6) % 1;
          pos[i * 3] = 8.72 + Math.sin(sementes[i] * 60) * .3 * s;
          pos[i * 3 + 1] = 1.6 + s * .7 - s * s * 1.1;
          pos[i * 3 + 2] = -1.9 + Math.cos(sementes[i] * 52) * .3 * s + s * .25;
        }
        faiscaPart.pontos.geometry.attributes.position.needsUpdate = true;
        elevador.botoes.forEach((b, i) => { b.material.emissiveIntensity = Math.sin(c.t * 14 + i * 2) > 0 ? 2 : .2; });
      } else faiscaPart.pontos.visible = false;
      umaVez(c, 'abre', c.t > 6.0, () => {
        somElevadorDing();
        elevador.tremendo = 0;
        elevador.aberturaAlvo = 1;
        viz.userData.pulando = 0;
        balaoSocorro.visible = false;
        cida.userData.gesticulando = 1.8;
      });
      umaVez(c, 'sai', c.t > 6.5, () => {
        mandaPara(viz, 6.1, -0.2, 2.2);
        viz.userData.acenando = 2.2;
      });
      umaVez(c, 'fecha', c.t > 8.1, () => { elevador.aberturaAlvo = 0; });
    },
    fim() {
      elevador.tremendo = 0;
      elevador.aberturaAlvo = 0;
      elevador.luz.material.emissiveIntensity = .4;
      elevador.botoes.forEach((b) => { b.material.emissiveIntensity = .25; });
      faiscaPart.pontos.visible = false;
      cida.userData.ferramentas.visible = false;
      cida.userData.vassoura.visible = true;
      cida.userData.inclinada = 0;
      escondeNPCs();
    },
  },
  // 🐶 cachorro entra correndo, derruba lixeira e vaso, Cida persegue de vassoura
  cachorro: {
    inicio(c) {
      somLatido(3);
      teletransporta(cao, -10.9, 12.6, 1.2);
      cao.visible = true;
      cao.userData.sentado = false;
      c.rota = [[-4.15, 6.7], [-2.75, 5.3], [2.6, 7.6], [6.2, 2.2], [1.2, .8], [-2.6, 3.4]];
      mandaPara(cao, c.rota[0][0], c.rota[0][1], 4.1);
      cidaVai(-6, 6, 2.6);
    },
    update(c, dt) {
      const u = cao.userData;
      balaoAu.visible = c.t < 5.5;
      balaoAu.position.set(u.x, 1.75, u.z);
      if (!u.alvo && c.rota.length > 1) {
        c.rota.shift();
        mandaPara(cao, c.rota[0][0], c.rota[0][1], 4.1);
        if (Math.random() < .75) somLatido(2);
      }
      // derruba a lixeira e o vaso ao passar
      umaVez(c, 'lixeira', Math.hypot(u.x + 4.3, u.z - 6.6) < 1.0, () => {
        c.tombandoLixeira = 0.001; ruidoSom(.5, .2, 500); somLatido(2);
      });
      umaVez(c, 'vaso', Math.hypot(u.x + 2.9, u.z - 5.2) < 1.0, () => {
        c.tombandoVaso = 0.001; ruidoSom(.4, .16, 800);
      });
      if (c.tombandoLixeira) {
        c.tombandoLixeira = Math.min(1, c.tombandoLixeira + dt * 2.6);
        lixeira.userData.corpo.rotation.z = -1.38 * (1 - Math.pow(1 - c.tombandoLixeira, 2));
        lixeira.userData.corpo.position.y = Math.sin(c.tombandoLixeira * Math.PI) * .14;
      }
      if (c.tombandoVaso) {
        c.tombandoVaso = Math.min(1, c.tombandoVaso + dt * 2.8);
        vaso.userData.corpo.rotation.x = 1.3 * (1 - Math.pow(1 - c.tombandoVaso, 2));
      }
      // perseguição: Cida atrás dele, vassoura erguida
      if (c.t > .6 && c.t < 6.4) {
        mandaPara(cida, u.x - Math.sin(u.dir) * 1.1, u.z - Math.cos(u.dir) * 1.1, 3.0);
        cida.userData.vassouraErguida = true;
      }
      umaVez(c, 'senta', c.t > 6.4, () => {
        u.alvo = null; u.sentado = true;
        u.dir = Math.atan2(cida.userData.x - u.x, cida.userData.z - u.z);
        cida.userData.vassouraErguida = false;
        mandaPara(cida, u.x + Math.sin(u.dir) * 1.15, u.z + Math.cos(u.dir) * 1.15, 2.0);
        somLatido(1);
      });
      if (c.t > 7.4 && !cida.userData.alvo) { // faz carinho no bonzinho
        cida.userData.inclinada = .3;
        cida.userData.gesticulando = .4;
      }
    },
    fim() {
      lixeira.userData.corpo.rotation.z = 0; lixeira.userData.corpo.position.y = 0;
      vaso.userData.corpo.rotation.x = 0;
      cida.userData.vassouraErguida = false;
      cida.userData.inclinada = 0;
      escondeNPCs();
    },
  },
  // 💦 vazamento: jato de água, Cida de guarda-chuva escorrega e fecha o registro
  vazamento: {
    inicio(c) {
      somAgua(); somSplash();
      aguaPart.pontos.visible = true;
      cano.poca.visible = true;
      cida.userData.guardaChuva.visible = true;
      cida.userData.vassoura.visible = false;
      cidaVai(-4.55, 1.35, 2.4);
    },
    update(c, dt) {
      const jatoAtivo = c.t < 6.3;
      if (jatoAtivo) {
        const { pos, n, sementes } = aguaPart;
        const boca = cano.boca;
        for (let i = 0; i < n; i++) {
          const s = (sementes[i] + c.t * 1.5) % 1;
          pos[i * 3] = boca.x + s * 1.5 + Math.sin(sementes[i] * 44) * .42 * s;
          pos[i * 3 + 1] = boca.y + s * 2.3 - s * s * 4.6;
          pos[i * 3 + 2] = boca.z + s * .9 + Math.cos(sementes[i] * 38) * .42 * s;
        }
        aguaPart.pontos.geometry.attributes.position.needsUpdate = true;
      }
      const pocaEscala = clamp(.4 + c.t * .55, .4, 3.6);
      cano.poca.scale.set(pocaEscala, pocaEscala * .72, 1);
      // escorregão com equilíbrio (braços abertos) por volta dos 3s
      const escorrega = c.t > 2.9 && c.t < 4.1;
      cida.userData.escorregando = escorrega ? Math.sin((c.t - 2.9) / 1.2 * Math.PI) : 0;
      umaVez(c, 'grita', c.t > 2.95, () => bip(980, .3, 'sawtooth', .05, 0, 1400));
      if (c.t > 5.2 && c.t < 6.4) { // girando o registro
        cano.registro.rotation.z -= dt * 7;
        cida.userData.gesticulando = .5;
      }
      umaVez(c, 'fecha', c.t > 6.3, () => {
        aguaPart.pontos.visible = false;
        somSplash();
        cida.userData.gesticulando = 1.6;
      });
      if (c.t > 6.3) cida.userData.guardaChuva.rotation.z = .3 + Math.sin(c.t * 16) * .14 * Math.max(0, 7.4 - c.t); // sacode o guarda-chuva
    },
    fim() {
      aguaPart.pontos.visible = false;
      cano.poca.visible = false;
      cida.userData.guardaChuva.visible = false;
      cida.userData.guardaChuva.rotation.z = .3;
      cida.userData.vassoura.visible = true;
      cida.userData.escorregando = 0;
    },
  },
  // 🍖 churrasco do vizinho: Cida reclama de braços cruzados… e dança escondido
  churrasco: {
    inicio(c) {
      somChiado();
      churrasqueira.visible = true;
      fumacaPart.pontos.visible = true;
      const viz = vizinhos[4];
      teletransporta(viz, 6.15, 4.35, -.7);
      viz.visible = true;
      viz.userData.dancando = 99;
      cidaVai(3.55, 4.75, 2.2);
    },
    update(c, dt) {
      const { pos, n, sementes } = fumacaPart;
      for (let i = 0; i < n; i++) {
        const s = (sementes[i] + c.t * .2) % 1;
        pos[i * 3] = 4.9 + Math.sin(sementes[i] * 30 + c.t * 1.3) * .45 * (.4 + s);
        pos[i * 3 + 1] = 1.6 + s * 4.4;
        pos[i * 3 + 2] = 3.9 + Math.cos(sementes[i] * 26) * .4 * (.4 + s);
      }
      fumacaPart.pontos.geometry.attributes.position.needsUpdate = true;
      if (fogoChurrasco) {
        const f = 1 + Math.sin(c.t * 11) * .16 + Math.sin(c.t * 23) * .08;
        fogoChurrasco.scale.set(1.5 * f, .55 * f, .9);
      }
      const viz = vizinhos[4];
      viz.userData.dancando = Math.max(viz.userData.dancando, 1);
      // primeiro reclama (braços cruzados), depois dança escondido atrás do banco
      cida.userData.bracosCruzados = c.t > 1.8 && c.t < 4.6 && !cida.userData.alvo;
      umaVez(c, 'musica', c.t > 2.2, () => somFesta());
      umaVez(c, 'danca', c.t > 4.6, () => {
        cida.userData.dancando = 4.2;
        cida.userData.dir = .7;
      });
      umaVez(c, 'chiado2', c.t > 5.5, () => somChiado());
    },
    fim() {
      churrasqueira.visible = false;
      fumacaPart.pontos.visible = false;
      cida.userData.bracosCruzados = false;
      cida.userData.dancando = 0;
      escondeNPCs();
    },
  },
  // 🎉 festa no salão/pátio: todo mundo dançando, confete, Cida no meio
  festa: {
    inicio(c) {
      somFesta();
      festaDecor.visible = true;
      confeteDOM(80);
      const cx = 0, cz = 3.1;
      vizinhos.forEach((v, i) => {
        const a = i / vizinhos.length * Math.PI * 2;
        teletransporta(v, cx + Math.cos(a) * 2.9, cz + Math.sin(a) * 2.3, Math.atan2(-Math.cos(a), -Math.sin(a)));
        v.visible = true;
        v.userData.dancando = 99;
      });
      teletransporta(cao, 3.6, 6.4, -2.2);
      cao.visible = true; cao.userData.sentado = true;
      cidaVai(cx, cz, 2.6);
    },
    update(c) {
      vizinhos.forEach((v) => { v.userData.dancando = Math.max(v.userData.dancando, 1); });
      umaVez(c, 'dancaCida', c.t > 1.4, () => { cida.userData.dancando = 8.4; });
      umaVez(c, 'confete2', c.t > 4.2, () => { confeteDOM(90); somFesta(); });
      umaVez(c, 'confete3', c.t > 8.0, () => { confeteDOM(70); somFanfarra(); });
    },
    fim() {
      if (faseVisual < 5) festaDecor.visible = false;
      cida.userData.dancando = 0;
      escondeNPCs();
    },
  },
};

function processaCenas() {
  if (cenaRodando || !filaCenas.length) return;
  const dados = filaCenas.shift();
  const impl = CENAS_IMPL[dados.cena] || { inicio() {}, update() {}, fim() {} };
  cenaRodando = {
    dados, chave: dados.cena, impl, t: 0,
    dur: DUR_CENA[dados.cena] || 7, feito: new Set(), rota: [],
  };
  document.body.classList.add('cena-ativa');
  mostraChipCena(dados);
  try { impl.inicio(cenaRodando); } catch (e) { console.warn('cena', dados.cena, e); }
}
function encerraCena() {
  const c = cenaRodando;
  if (!c) return;
  try { c.impl.fim(c); } catch (e) { console.warn('fim cena', c.chave, e); }
  cenaRodando = null;
  document.body.classList.remove('cena-ativa');
  $('balao-cena').classList.remove('mostra');
  cida.userData.alvo = null;
  cida.userData.modo = 'anda';
  cida.userData.ate = 0;
  if (c.dados.id != null && souResponsavel() && sock) sock.emit('cenaFim', { id: c.dados.id });
  setTimeout(processaCenas, 500);
}

// ---------------------------------------------------------------- piloto da Cida
const LUGARES_CIDA = [
  { x: 0, z: 4.5, modo: 'varre' }, { x: -3.4, z: 7.2, modo: 'varre' }, { x: 3.2, z: 1.2, modo: 'varre' },
  { x: -4.6, z: -4.4, modo: 'regando' }, { x: 4.4, z: -4.4, modo: 'regando' },
  { x: -3.4, z: 8.8, modo: 'regando' }, { x: 4.2, z: 8.8, modo: 'regando' },
  { x: -6.4, z: 3.4, modo: 'anda' }, { x: 5.8, z: -1.4, modo: 'anda' },
  { x: 1.8, z: 6.8, modo: 'anda' }, { x: -1.6, z: -2.2, modo: 'anda' },
];
function pilotoCida(t) {
  const u = cida.userData;
  if (cenaRodando) return;
  if (!u.alvo && t > u.ate) {
    const lugar = sorteia(LUGARES_CIDA);
    u.modo = lugar.modo;
    mandaPara(cida, lugar.x + rnd(-.5, .5), lugar.z + rnd(-.4, .4), 1.55);
  }
  if (!u.alvo && u.ate <= t) u.ate = t + rnd(3, 6.5);
  u.varrendo = !u.alvo && u.modo === 'varre' && u.dancando <= 0;
  u.regando = !u.alvo && u.modo === 'regando' && u.dancando <= 0;
  u.regador.visible = u.modo === 'regando';
  u.vassoura.visible = u.modo !== 'regando';
  if (cidaFalando && !u.andando && u.dancando <= 0) u.gesticulando = Math.max(u.gesticulando, .3);
}
// vizinho passeando de vez em quando (só fora de cena)
let proxPasseio = 9, passeante = null;
function passeioVizinho(t) {
  if (cenaRodando || passeante || t < proxPasseio) return;
  const viz = sorteia(vizinhos);
  if (viz.visible) { proxPasseio = t + 4; return; }
  passeante = viz;
  const saindo = Math.random() < .5;
  if (saindo) { teletransporta(viz, 0.4, -6.2, 0); mandaPara(viz, rnd(.9, 2.6), 12.6, 1.7); }
  else { teletransporta(viz, rnd(.9, 2.6), 12.6, Math.PI); mandaPara(viz, 0.4, -6.2, 1.7); }
  viz.visible = true;
  if (Math.random() < .4) viz.userData.acenando = 0; // acena ao cruzar com a Cida (no laço)
}

// ---------------------------------------------------------------- facecam viva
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
  const painel = document.createElement('div');
  painel.id = 'testes';
  CENAS_ORD.forEach((c, i) => {
    const b = document.createElement('button');
    b.textContent = `${i + 1} ${c.icone || '🎁'} ${c.rotulo || c.chave}`;
    b.onclick = () => emiteTeste('testeCena', { cena: c.chave });
    painel.appendChild(b);
  });
  const input = document.createElement('input');
  input.placeholder = 'Comentário simulado… (Enter)';
  const btnComentario = document.createElement('button');
  btnComentario.textContent = '💬 Enviar';
  const enviaComentario = () => {
    const texto = input.value.trim();
    if (!texto) return;
    input.value = '';
    emiteTeste('testeComentario', { texto });
  };
  btnComentario.onclick = enviaComentario;
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') enviaComentario(); });
  const btnMeta = document.createElement('button');
  btnMeta.textContent = '🎯 +1000 meta';
  btnMeta.onclick = () => emiteTeste('testeMeta', { pontos: 1000 });
  const btnReset = document.createElement('button');
  btnReset.textContent = '↺ Reset meta';
  btnReset.onclick = () => emiteTeste('testeResetMeta', {});
  painel.append(input, btnComentario, btnMeta, btnReset);
  document.body.appendChild(painel);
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
  conecta();
}
$('inicio').addEventListener('click', comecar);
addEventListener('pointerdown', () => { if (iniciado) { try { audioCtx(); } catch { /* ok */ } } });
if (PARAM.auto) comecar();

// estado inicial da meta (antes do servidor responder)
aplicaFases(0);
{
  const f0 = Array.isArray(FASES_REFORMA) ? FASES_REFORMA[0] : null;
  if (f0 && (f0.alvo || f0.meta)) {
    const alvo = f0.alvo || f0.meta;
    atualizaMetaHUD({ fase: 0, nome: nomeDaFase(0), pontos: 0, alvo, falta: alvo });
  }
}

// ---------------------------------------------------------------- laço principal
const relogio = new THREE.Clock();
let tGlobal = 0, proxPassarinho = 6;
function anima() {
  requestAnimationFrame(anima);
  const dt = Math.min(relogio.getDelta(), .05);
  tGlobal += dt;
  const t = tGlobal;

  // cena em andamento
  if (cenaRodando) {
    cenaRodando.t += dt;
    try { cenaRodando.impl.update(cenaRodando, dt); } catch (e) { console.warn('update cena', cenaRodando.chave, e); }
    if (cenaRodando.t >= cenaRodando.dur) encerraCena();
  }
  pilotoCida(t);
  passeioVizinho(t);

  // movimento de todos
  passoMovimento(cida, dt);
  if (npcEntregador.visible) passoMovimento(npcEntregador, dt);
  vizinhos.forEach((v) => { if (v.visible) passoMovimento(v, dt); });
  if (cao.visible) passoMovimento(cao, dt);
  if (passeante && !passeante.userData.alvo) {
    passeante.visible = false; passeante = null; proxPasseio = t + rnd(13, 26);
  } else if (passeante && Math.hypot(passeante.userData.x - cida.userData.x, passeante.userData.z - cida.userData.z) < 2.4
    && passeante.userData.acenando <= 0 && Math.random() < .02) {
    passeante.userData.acenando = 1.6;
  }

  // animação dos personagens
  animaPessoa(cida, t, dt);
  { // ajustes finos da Cida por cima da pose procedural
    const u = cida.userData;
    if (!u.glb) {
      if (u.varrendo && !cidaFalando) {
        u.bracos.dir.rotation.x = Math.sin(t * 3.4) * .55;
        u.bracos.esq.rotation.x = Math.sin(t * 3.4 + .6) * .42;
        u.vassoura.rotation.x = Math.sin(t * 3.4) * .38;
        cida.rotation.y = u.dir + Math.sin(t * 1.7) * .22;
      } else u.vassoura.rotation.x *= .85;
      if (u.regando) {
        u.bracos.dir.rotation.x = -.85 + Math.sin(t * 1.6) * .16;
        u.regador.rotation.z = -.35 + Math.sin(t * 1.6) * .12;
        cida.rotation.x += .14;
      }
      if (u.bracosCruzados) {
        u.bracos.esq.rotation.set(-1.05, 0, -.85);
        u.bracos.dir.rotation.set(-1.15, 0, .85);
        u.cabecaG.rotation.z = Math.sin(t * 2.2) * .07;
      }
      if (u.vassouraErguida) {
        u.bracos.dir.rotation.z = 2.55 + Math.sin(t * 8) * .3;
        u.vassoura.rotation.z = .1;
      } else u.vassoura.rotation.z += (.42 - u.vassoura.rotation.z) * Math.min(1, dt * 6);
      if (u.escorregando > 0) {
        cida.rotation.z += Math.sin(t * 13) * .34 * u.escorregando;
        u.bracos.esq.rotation.z = -2.6;
        u.bracos.dir.rotation.z = 2.6;
      }
      if (u.inclinada) cida.rotation.x += u.inclinada;
    }
  }
  if (npcEntregador.visible) {
    animaPessoa(npcEntregador, t, dt);
    if (!npcEntregador.userData.glb) {
      if (npcEntregador.userData.cocando) {
        npcEntregador.userData.bracos.dir.rotation.x = -2.6 + Math.sin(t * 7) * .18;
        npcEntregador.userData.bracos.esq.rotation.x = -1.15;
      } else if (npcEntregador.userData.caixaEnt.visible) {
        npcEntregador.userData.bracos.esq.rotation.x = -1.15;
        npcEntregador.userData.bracos.dir.rotation.x = -1.15;
      }
    }
  }
  vizinhos.forEach((v) => { if (v.visible) animaPessoa(v, t, dt); });
  if (cao.visible) animaCao(t, dt);

  // cenário vivo
  nuvens.forEach((n) => {
    n.position.x += n.userData.vel * dt;
    if (n.position.x > 70) n.position.x = -70;
  });
  passaros.forEach((p) => {
    p.position.x += p.userData.vel * dt;
    p.position.y += Math.sin(t * 2 + p.userData.fase) * dt * .35;
    if (p.position.x > 55) { p.position.x = -55; p.position.y = rnd(13, 19); }
    p.children.forEach((asa) => { asa.rotation.z = asa.userData.sx * Math.sin(t * 9 + p.userData.fase) * .65; });
  });
  roupasVaral.forEach((r, i) => { r.rotation.x = Math.sin(t * 1.6 + i * 1.3) * .24; });
  predioRefs.roupasJanela.forEach((r, i) => { r.rotation.x = Math.sin(t * 1.9 + i * 2.1) * .2; });
  predioRefs.janelasAcesas.forEach((j, i) => { j.material.emissiveIntensity = .72 + Math.sin(t * 2 + i * 2.1) * .16; });
  postesBrilho.forEach((b, i) => { b.material.opacity = .18 + Math.sin(t * 3 + i * 1.7) * .05; });
  if (t > proxPassarinho) {
    proxPassarinho = t + rnd(7, 18);
    if (somPermitido()) somPassarinho();
  }
  // pólen/brilho flutuando no pátio
  {
    const { pos, n, sementes } = polenPart;
    for (let i = 0; i < n; i++) {
      const s = sementes[i];
      pos[i * 3] = Math.sin(s * 90 + t * .14) * 12;
      pos[i * 3 + 1] = .5 + ((s * 7 + t * .07) % 1) * 4.2;
      pos[i * 3 + 2] = Math.cos(s * 70 + t * .11) * 7 + 2.5;
    }
    polenPart.pontos.geometry.attributes.position.needsUpdate = true;
  }
  // elevador: portas + tremida + luzes de andar
  elevador.abertura += (elevador.aberturaAlvo - elevador.abertura) * Math.min(1, dt * 3.2);
  const tremor = elevador.tremendo ? Math.sin(t * 42) * .018 : 0;
  elevador.portaE.position.x = -.48 - elevador.abertura * .84 + tremor;
  elevador.portaD.position.x = .48 + elevador.abertura * .84 - tremor;
  elevador.luzesAndar.forEach((l, i) => {
    l.material.emissiveIntensity = (Math.floor(t * 1.4) % 4 === i) ? 1.5 : .15;
  });
  // cancela sobe/desce suave
  const cancelaAlvoRot = (portaria.cancelaAlvo || 0) * 1.28;
  portaria.pivotCancela.rotation.z += (cancelaAlvoRot - portaria.pivotCancela.rotation.z) * Math.min(1, dt * 2.6);
  // piscina e luzinhas da festa
  if (piscina.visible && aguaPiscinaTex) {
    aguaPiscinaTex.offset.x = Math.sin(t * .22) * .06;
    aguaPiscinaTex.offset.y = t * .012 % 1;
  }
  if (festaDecor.visible) {
    luzinhasFesta.forEach((l, i) => {
      l.material.emissiveIntensity = .55 + Math.abs(Math.sin(t * 4.5 + i * 1.3)) * 1.3;
    });
  }

  // câmera alta de frente, respiração leve, segue a Cida um pouco
  const cx = cida.userData.x;
  camera.position.set(cx * .3, 6.7 + Math.sin(t * .5) * .18, 17.2);
  camera.lookAt(cx * .42, 1.75, -1.6);
  renderer.render(scene, camera);
}
anima();
