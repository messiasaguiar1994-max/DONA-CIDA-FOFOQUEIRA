// Protótipo "Dona Cida, a síndica do prédio" + streamer de máscara na facecam.
// Cenário e personagens de pecinhas (Three.js), cenas de teste, meta coletiva,
// chat simulado e reações do streamer. Sem conexão com TikTok ainda.
import * as THREE from 'three';

const rnd = (a, b) => a + Math.random() * (b - a);
const sorteia = (arr) => arr[Math.floor(Math.random() * arr.length)];
const M = (c, extra = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: .85, flatShading: true, ...extra });
const caixa = (w, h, d, cor, x = 0, y = 0, z = 0) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), M(cor));
  m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; return m;
};
const bola = (r, cor, x = 0, y = 0, z = 0, extra) => {
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 11), M(cor, extra));
  m.position.set(x, y, z); m.castShadow = true; return m;
};
const cil = (r1, r2, h, cor, x = 0, y = 0, z = 0, seg = 12) => {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r1, r2, h, seg), M(cor));
  m.position.set(x, y, z); m.castShadow = true; return m;
};

// ---------------------------------------------------------------- cena base
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.shadowMap.enabled = true;
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
document.getElementById('cena').appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color('#87c5e8');
scene.fog = new THREE.Fog(0x87c5e8, 34, 80);
const camera = new THREE.PerspectiveCamera(52, 1, .1, 200);
function redimensiona() {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', redimensiona); redimensiona();
scene.add(new THREE.HemisphereLight(0xdff0ff, 0x8a7a5a, 1.05));
const sol = new THREE.DirectionalLight(0xfff2d8, 2.1);
sol.position.set(-8, 16, 10); sol.castShadow = true;
sol.shadow.mapSize.set(2048, 2048);
sol.shadow.camera.left = -16; sol.shadow.camera.right = 16;
sol.shadow.camera.top = 16; sol.shadow.camera.bottom = -16;
scene.add(sol);

// ---------------------------------------------------------------- cenário
const mundo = new THREE.Group(); scene.add(mundo);
{ // chão do pátio: calçada + gramado
  const patio = new THREE.Mesh(new THREE.PlaneGeometry(90, 70), M('#9aa3a8'));
  patio.rotation.x = -Math.PI / 2; patio.receiveShadow = true; mundo.add(patio);
  const grama = new THREE.Mesh(new THREE.PlaneGeometry(30, 13), M('#6db84f'));
  grama.rotation.x = -Math.PI / 2; grama.position.set(0, .015, 5.5); grama.receiveShadow = true; mundo.add(grama);
  const caminho = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 17), M('#d8c9a3'));
  caminho.rotation.x = -Math.PI / 2; caminho.position.set(0, .03, 1.5); caminho.receiveShadow = true; mundo.add(caminho);
}
// prédio ao fundo, com janelas (algumas acesas) e varandinhas
const janelasAcesas = [];
{
  const predio = new THREE.Group(); predio.position.set(-1.5, 0, -10); mundo.add(predio);
  predio.add(caixa(19, 13, 3, '#e8dcc4', 0, 6.5, 0));
  predio.add(caixa(19.8, .7, 3.8, '#b3543f', 0, 13.3, 0)); // telhado
  predio.add(caixa(19.2, 1.1, 3.2, '#c9b48c', 0, .55, 0)); // base
  for (let andar = 0; andar < 4; andar++) for (let col = 0; col < 6; col++) {
    const x = -7.6 + col * 3.05, y = 2.6 + andar * 2.9;
    const acesa = Math.random() < .38;
    const jan = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.7),
      new THREE.MeshStandardMaterial({ color: acesa ? '#ffd98a' : '#5a7d99', emissive: acesa ? '#ffb84d' : '#000000', emissiveIntensity: acesa ? .85 : 0, roughness: .4 }));
    jan.position.set(x, y, 1.53); predio.add(jan);
    if (acesa) janelasAcesas.push(jan);
    predio.add(caixa(1.9, .16, .55, '#c9b48c', x, y - 1.02, 1.75)); // peitoril/varandinha
    if (Math.random() < .5) predio.add(bola(.24, sorteia(['#4e9b3a', '#e86a92', '#7bc950']), x + rnd(-.5, .5), y - .72, 1.8)); // plantinha
  }
  // porta de entrada do prédio
  predio.add(caixa(2.2, 3, .18, '#5a3a22', 0, 1.5, 1.55));
  predio.add(caixa(3.2, .35, 1.2, '#b3543f', 0, 3.25, 1.9));
}
// portaria (muda visualmente quando a meta é batida)
const portaria = { grupo: new THREE.Group() };
{
  const g = portaria.grupo; g.position.set(-7.6, 0, 2.6); g.rotation.y = .35; mundo.add(g);
  portaria.paredes = caixa(2.6, 2.5, 2.2, '#d9d2c2', 0, 1.25, 0); g.add(portaria.paredes);
  portaria.telhado = caixa(3.2, .35, 2.8, '#8a8f94', 0, 2.68, 0); g.add(portaria.telhado);
  const vidro = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 1.1),
    new THREE.MeshStandardMaterial({ color: '#bfe3f5', roughness: .15, metalness: .2 }));
  vidro.position.set(0, 1.55, 1.12); g.add(vidro);
  g.add(caixa(.8, 1.9, .12, '#5a3a22', .85, .95, 1.12));
  // interfone na parede
  portaria.interfone = caixa(.34, .55, .14, '#37415c', -1.45, 1.35, .7); g.add(portaria.interfone);
  portaria.luzInterfone = bola(.07, '#ff3b3b', -1.45, 1.68, .78, { emissive: '#ff2222', emissiveIntensity: 0 });
  g.add(portaria.luzInterfone);
  portaria.toldo = caixa(3, .14, 1.1, '#8a8f94', 0, 2.25, 1.55); portaria.toldo.rotation.x = .28; portaria.toldo.visible = false; g.add(portaria.toldo);
  portaria.plantas = new THREE.Group(); portaria.plantas.visible = false; g.add(portaria.plantas);
  for (const sx of [-1.5, 1.5]) {
    portaria.plantas.add(cil(.3, .24, .5, '#b3543f', sx, .25, 1.35));
    portaria.plantas.add(bola(.42, '#4e9b3a', sx, .78, 1.35));
    portaria.plantas.add(bola(.13, '#ff8fab', sx + .25, 1.05, 1.5));
  }
  // cancela da garagem
  const cancela = new THREE.Group(); cancela.position.set(-4.6, 0, 4.6); mundo.add(cancela);
  cancela.add(caixa(.4, 1, .4, '#e8e8e8', 0, .5, 0));
  portaria.bracoCancela = caixa(3.6, .16, .16, '#e62117', 1.8, 1.02, 0);
  const pivot = new THREE.Group(); pivot.position.set(0, 1.02, 0);
  portaria.bracoCancela.position.set(1.8, 0, 0); pivot.add(portaria.bracoCancela); cancela.add(pivot);
  portaria.pivotCancela = pivot;
}
// torre do elevador (portas que abrem/fecham/travam)
const elevador = { grupo: new THREE.Group() };
{
  const g = elevador.grupo; g.position.set(7.4, 0, -3.4); g.rotation.y = -.3; mundo.add(g);
  g.add(caixa(2.7, 7.5, 2.4, '#cfc4ae', 0, 3.75, 0));
  g.add(caixa(3.1, .5, 2.8, '#b3543f', 0, 7.7, 0));
  g.add(caixa(1.9, 2.7, .16, '#2b2118', 0, 1.35, 1.22)); // vão escuro
  elevador.portaE = caixa(.92, 2.65, .12, '#9fb4c4', -.46, 1.33, 1.3);
  elevador.portaD = caixa(.92, 2.65, .12, '#9fb4c4', .46, 1.33, 1.3);
  g.add(elevador.portaE, elevador.portaD);
  elevador.luz = bola(.11, '#ffd166', 0, 3.05, 1.3, { emissive: '#ffb84d', emissiveIntensity: .4 }); g.add(elevador.luz);
  elevador.vizinho = vizinhoPreso(); elevador.vizinho.position.set(0, 0, .55); elevador.vizinho.visible = false; g.add(elevador.vizinho);
}
function vizinhoPreso() {
  const g = new THREE.Group();
  g.add(caixa(.62, .85, .4, '#2bb3c0', 0, 1.05, 0));
  g.add(bola(.3, '#c68863', 0, 1.78, 0));
  const cabelo = bola(.31, '#241a12', 0, 1.9, -.04); cabelo.scale.set(1, .72, 1); g.add(cabelo);
  for (const sx of [-1, 1]) {
    const braco = cil(.09, .08, .7, '#c68863', sx * .45, 1.55, .1);
    braco.rotation.z = sx * -2.5; g.add(braco); // braços para cima pedindo socorro
  }
  return g;
}
// jardim, banco, lixeira, varal, árvores, postes
{
  for (let i = 0; i < 26; i++) {
    const x = rnd(-11, 11), z = rnd(-1, 10);
    if (Math.abs(x) < 2.4) continue;
    mundo.add(bola(rnd(.22, .45), sorteia(['#4e9b3a', '#5da844', '#e86a92', '#ffd166']), x, .28, z));
  }
  for (const [x, z, s] of [[-10.5, -2, 1.2], [10.8, 3, 1.05], [-9.5, 8.5, .95], [9.8, 9, 1.15]]) {
    mundo.add(cil(.17, .24, 2.2 * s, '#7a4a26', x, 1.1 * s, z));
    mundo.add(bola(1.25 * s, '#4e9b3a', x, 2.9 * s, z));
    mundo.add(bola(.9 * s, '#5da844', x + .7 * s, 2.4 * s, z + .3));
  }
  const banco = new THREE.Group(); banco.position.set(4.6, 0, 6.4); banco.rotation.y = -.5; mundo.add(banco);
  banco.add(caixa(2, .14, .55, '#a0703d', 0, .55, 0));
  banco.add(caixa(2, .55, .12, '#a0703d', 0, .95, -.28));
  for (const sx of [-.85, .85]) banco.add(caixa(.14, .55, .5, '#37415c', sx, .27, 0));
  const lixeira = cil(.42, .36, .95, '#3f7d4e', -4.4, .48, 6.8); mundo.add(lixeira);
  mundo.add(cil(.46, .46, .12, '#2e5c3a', -4.4, 1.0, 6.8));
  // varal com roupas balançando
  const varal = new THREE.Group(); varal.position.set(8.6, 0, 7.6); varal.rotation.y = .7; mundo.add(varal);
  for (const sx of [-1.9, 1.9]) varal.add(cil(.05, .05, 2.5, '#8a8f94', sx, 1.25, 0));
  const fio = cil(.015, .015, 3.8, '#555555', 0, 2.42, 0); fio.rotation.z = Math.PI / 2; varal.add(fio);
  window.__roupas = [];
  ['#ff8fab', '#8ecae6', '#ffffff', '#ffd166'].forEach((cor, i) => {
    const r = new THREE.Mesh(new THREE.PlaneGeometry(.78, .95), M(cor, { side: THREE.DoubleSide }));
    r.position.set(-1.35 + i * .9, 1.92, 0); r.castShadow = true; varal.add(r); window.__roupas.push(r);
  });
  for (const [x, z] of [[-6, -3], [5.6, .5]]) {
    mundo.add(cil(.07, .09, 3.6, '#37415c', x, 1.8, z));
    mundo.add(bola(.2, '#fff3a0', x, 3.7, z, { emissive: '#ffdf6b', emissiveIntensity: .8 }));
  }
  // cano do vazamento, perto da portaria
  mundo.add(cil(.13, .13, 1.5, '#7d8a94', -5.9, .75, .4));
  mundo.add(caixa(.5, .34, .5, '#5a6a74', -5.9, .17, .4));
}

// ---------------------------------------------------------------- Dona Cida
function donaCida() {
  const g = new THREE.Group();
  const vestido = '#7b4fa6';
  const saia = new THREE.Mesh(new THREE.ConeGeometry(.52, 1.05, 16, 1, true), M(vestido, { side: THREE.DoubleSide }));
  saia.position.y = .62; saia.castShadow = true; g.add(saia);
  const babado = new THREE.Mesh(new THREE.TorusGeometry(.5, .07, 8, 20), M('#ffffff'));
  babado.rotation.x = Math.PI / 2; babado.position.y = .13; g.add(babado);
  const tronco = bola(.34, vestido, 0, 1.28, 0); tronco.scale.set(1, 1.12, .88); g.add(tronco);
  const avental = caixa(.52, .62, .1, '#fff6e8', 0, 1.08, .27); avental.rotation.x = .12; g.add(avental);
  const cabeca = bola(.34, '#f2c094', 0, 1.92, 0); g.add(cabeca);
  const cabelo = bola(.36, '#d9d9d9', 0, 2.02, -.05); cabelo.scale.set(1, .82, 1); g.add(cabelo);
  g.add(bola(.17, '#d9d9d9', 0, 2.36, -.1)); // coque
  g.add(bola(.07, '#e86a92', .14, 2.44, .02)); // presilha
  for (const sx of [-1, 1]) { // óculos
    const aro = new THREE.Mesh(new THREE.TorusGeometry(.115, .022, 8, 18), M('#b3242a'));
    aro.position.set(sx * .14, 1.95, .31); g.add(aro);
    g.add(bola(.032, '#241a12', sx * .14, 1.95, .33));
    const bochecha = bola(.07, '#ff9eb5', sx * .24, 1.8, .26); bochecha.scale.set(1, .7, .4); g.add(bochecha);
  }
  const nariz = bola(.06, '#e8a87c', 0, 1.86, .34); g.add(nariz);
  // braços com pivô no ombro (para varrer, acenar, dançar)
  const bracos = {};
  for (const [nome, sx] of [['esq', -1], ['dir', 1]]) {
    const piv = new THREE.Group(); piv.position.set(sx * .36, 1.48, 0); g.add(piv);
    const braco = cil(.085, .07, .62, '#f2c094', sx * .1, -.28, .05); braco.rotation.z = sx * .3; piv.add(braco);
    const manga = bola(.15, vestido, sx * .04, -.05, 0); piv.add(manga);
    piv.add(bola(.1, '#f2c094', sx * .2, -.58, .1)); // mão
    bracos[nome] = piv;
  }
  // vassoura na mão direita
  const vassoura = new THREE.Group(); vassoura.position.set(.56, .95, .18); vassoura.rotation.z = .5; g.add(vassoura);
  vassoura.add(cil(.035, .035, 1.5, '#a0703d', 0, .35, 0));
  const cerdas = new THREE.Mesh(new THREE.ConeGeometry(.2, .5, 10), M('#e8c27a'));
  cerdas.position.y = -.62; cerdas.rotation.x = Math.PI; cerdas.castShadow = true; vassoura.add(cerdas);
  // perninhas e chinelo
  for (const sx of [-1, 1]) {
    g.add(cil(.09, .075, .42, '#f2c094', sx * .17, .22, 0));
    const chinelo = caixa(.2, .09, .42, '#e86a92', sx * .17, .045, .08); g.add(chinelo);
  }
  g.userData = { bracos, vassoura, cabeca };
  return g;
}
const cida = donaCida(); scene.add(cida);
const cidaSt = { x: 0, z: 4, dir: 0, alvo: null, modo: 'anda', ate: 0, guardaChuva: null, dancando: 0 };

// NPCs das cenas
function entregador() {
  const g = new THREE.Group();
  g.add(caixa(.6, .8, .38, '#2f6fd6', 0, 1.05, 0));
  g.add(bola(.29, '#8d5a3b', 0, 1.74, 0));
  const bone = bola(.3, '#e62117', 0, 1.86, -.02); bone.scale.set(1, .6, 1); g.add(bone);
  g.add(caixa(.42, .08, .3, '#e62117', 0, 1.8, .32));
  g.add(caixa(.72, .55, .55, '#c9a36b', 0, .95, .48)); // caixa da entrega
  for (const sx of [-1, 1]) {
    g.add(cil(.1, .085, .72, '#37415c', sx * .17, .36, 0));
    const braco = cil(.08, .07, .6, '#8d5a3b', sx * .42, 1.1, .3); braco.rotation.x = -1.1; g.add(braco);
  }
  return g;
}
function gato() {
  const g = new THREE.Group();
  const corpo = bola(.3, '#f28c3c', 0, .3, 0); corpo.scale.set(1, .85, 1.35); g.add(corpo);
  g.add(bola(.22, '#f28c3c', 0, .52, .34));
  for (const sx of [-1, 1]) {
    const orelha = new THREE.Mesh(new THREE.ConeGeometry(.09, .2, 6), M('#f28c3c'));
    orelha.position.set(sx * .13, .74, .34); orelha.castShadow = true; g.add(orelha);
    g.add(bola(.035, '#241a12', sx * .09, .55, .54));
    g.add(cil(.06, .05, .3, '#f28c3c', sx * .16, .15, .22));
    g.add(cil(.06, .05, .3, '#f28c3c', sx * .16, .15, -.28));
  }
  const rabo = cil(.045, .03, .62, '#e07a2e', 0, .55, -.5); rabo.rotation.x = -.8; g.add(rabo);
  g.userData.rabo = rabo;
  return g;
}
function vizinhoChurrasco() {
  const g = new THREE.Group();
  g.add(caixa(.68, .85, .42, '#e8e8e8', 0, 1.08, 0));
  g.add(bola(.3, '#f2c094', 0, 1.8, 0));
  const chapeu = cil(.42, .46, .1, '#e8c27a', 0, 2.02, 0); g.add(chapeu);
  for (const sx of [-1, 1]) {
    g.add(cil(.1, .085, .74, '#7a4a26', sx * .18, .37, 0));
    const braco = cil(.085, .07, .62, '#f2c094', sx * .48, 1.35, .1); braco.rotation.z = sx * -2.4; g.add(braco);
  }
  return g;
}
const npcEntregador = entregador(); npcEntregador.visible = false; scene.add(npcEntregador);
const npcGato = gato(); npcGato.visible = false; scene.add(npcGato);
const npcVizinho = vizinhoChurrasco(); npcVizinho.visible = false; scene.add(npcVizinho);
// churrasqueira + fumaça
const churrasqueira = new THREE.Group(); churrasqueira.position.set(5.2, 0, 4.2); churrasqueira.visible = false; scene.add(churrasqueira);
churrasqueira.add(caixa(1.1, .75, .7, '#3a3a3a', 0, .62, 0));
churrasqueira.add(caixa(1.2, .1, .8, '#8a8f94', 0, 1.05, 0));
for (const sx of [-.45, .45]) churrasqueira.add(cil(.04, .04, .5, '#555555', sx, .25, 0));
churrasqueira.add(bola(.3, '#ff7a2e', 0, 1.18, 0, { emissive: '#ff5a00', emissiveIntensity: 1.2 }));
// partículas reutilizáveis (água do vazamento / fumaça)
function particulas(n, cor, tam, opacidade) {
  const pos = new Float32Array(n * 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const pontos = new THREE.Points(geo, new THREE.PointsMaterial({ color: cor, size: tam, transparent: true, opacity: opacidade, depthWrite: false }));
  pontos.visible = false; scene.add(pontos);
  return { pontos, pos, n, sementes: Array.from({ length: n }, () => Math.random()) };
}
const aguaPart = particulas(220, '#7fd4ff', .13, .9);
const fumacaPart = particulas(90, '#e8e8e8', .42, .45);

// ---------------------------------------------------------------- sons
let actx = null;
function audio() {
  if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
  if (actx.state === 'suspended') actx.resume();
  return actx;
}
function bip(freq, dur = .15, tipo = 'sine', vol = .12, quando = 0, freqFim = null) {
  try {
    const ctx = audio(), t0 = ctx.currentTime + quando;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = tipo; o.frequency.setValueAtTime(freq, t0);
    if (freqFim) o.frequency.exponentialRampToValueAtTime(freqFim, t0 + dur);
    g.gain.setValueAtTime(vol, t0); g.gain.exponentialRampToValueAtTime(.001, t0 + dur);
    o.connect(g); g.connect(ctx.destination); o.start(t0); o.stop(t0 + dur + .02);
  } catch { /* sem áudio, sem problema */ }
}
function ruido(dur = .3, vol = .2, freq = 900, quando = 0) {
  try {
    const ctx = audio(), t0 = ctx.currentTime + quando;
    const buf = ctx.createBuffer(1, ctx.sampleRate * dur, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource(); src.buffer = buf;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = .8;
    const g = ctx.createGain(); g.gain.setValueAtTime(vol, t0); g.gain.exponentialRampToValueAtTime(.001, t0 + dur);
    src.connect(f); f.connect(g); g.connect(ctx.destination); src.start(t0);
  } catch { /* idem */ }
}
const somInterfone = () => { bip(880, .18, 'square', .07); bip(660, .22, 'square', .07, .22); bip(880, .18, 'square', .07, .55); bip(660, .3, 'square', .07, .77); };
const somMiado = () => bip(720, .45, 'sawtooth', .05, 0, 1150);
const somSplash = () => { ruido(.7, .28, 700); ruido(.5, .18, 1400, .15); };
const somRisada = () => [0, .16, .32, .48].forEach((q, i) => bip(520 - i * 45, .13, 'triangle', .11, q, 380 - i * 30));
const somPlim = () => { bip(1046, .16, 'sine', .13); bip(1568, .24, 'sine', .11, .12); };
const somElevador = () => { bip(1180, .3, 'sine', .1); ruido(.5, .12, 300, .1); };

// ---------------------------------------------------------------- voz (opcional)
let vozLigada = false;
function falaVoz(texto, quem) {
  if (!vozLigada || !window.speechSynthesis) return;
  const u = new SpeechSynthesisUtterance(texto.replace(/k{3,}/gi, 'ha ha ha'));
  u.lang = 'pt-BR';
  if (quem === 'cida') { u.pitch = 1.45; u.rate = .96; }
  else { u.pitch = .75; u.rate = 1.08; } // streamer: voz mais jovem/grave que a da Cida
  const vozes = speechSynthesis.getVoices().filter(v => v.lang && v.lang.startsWith('pt'));
  if (vozes.length) u.voice = quem === 'cida' ? vozes[0] : (vozes[1] || vozes[0]);
  speechSynthesis.speak(u);
}
document.getElementById('btn-voz').onclick = (e) => {
  vozLigada = !vozLigada;
  e.currentTarget.textContent = vozLigada ? '🔊 Voz' : '🔇 Voz';
  if (!vozLigada && window.speechSynthesis) speechSynthesis.cancel();
  audio();
};

// ---------------------------------------------------------------- balões
const balao = document.getElementById('balao');
const balaoTxt = document.getElementById('balao-txt');
const balaoQuem = document.getElementById('balao-quem');
let balaoAte = 0;
function cidaFala(texto, quem = null, icone = '', dur = 5200) {
  balaoTxt.textContent = texto;
  if (quem) {
    balaoQuem.style.display = 'flex';
    document.getElementById('balao-nome').textContent = '@' + quem;
    document.getElementById('balao-ic').textContent = icone;
    const foto = document.getElementById('balao-foto');
    foto.textContent = quem[0].toUpperCase();
    foto.style.background = sorteia(['#e86a92', '#2bb3c0', '#f28c3c', '#7b4fa6', '#4e9b3a']);
  } else balaoQuem.style.display = 'none';
  balao.classList.add('mostra');
  balaoAte = performance.now() + dur;
  falaVoz(texto, 'cida');
}

// ---------------------------------------------------------------- streamer mascarado
// Ele RECONHECE a cena real: o cliente manda o contexto (cena, quem mandou,
// fala da Cida, meta) para POST /streamer/reage e o servidor gera a fala com
// IA (Gemini/OpenAI) ou frases prontas. Economia: comenta só parte das cenas.
const STREAMER = {
  chanceComentar: .65,     // ~65% das cenas ganham comentário dele
  cooldownMs: 22000,       // no máximo 1 fala a cada 22s
  chanceChat: .3,          // comentários de chat: só de vez em quando
};
const facecam = document.getElementById('facecam');
const streamerFalaEl = document.getElementById('streamer-fala');
let streamerUltimaFala = 0, streamerFalaAte = 0;
function streamerMostra(texto, rindo) {
  streamerFalaEl.textContent = texto;
  streamerFalaEl.classList.add('mostra');
  streamerFalaAte = performance.now() + 4600;
  facecam.classList.toggle('rindo', !!rindo);
  if (rindo) somRisada();
  falaVoz(texto, 'streamer');
  setTimeout(() => facecam.classList.remove('rindo'), 2100);
}
async function streamerReage(contexto, { forcar = false } = {}) {
  const agora = performance.now();
  if (!forcar) {
    if (agora - streamerUltimaFala < STREAMER.cooldownMs) return;
    if (Math.random() > (contexto.tipo === 'chat' ? STREAMER.chanceChat : STREAMER.chanceComentar)) return;
  }
  streamerUltimaFala = agora;
  // ele olha para a cena enquanto "pensa"
  facecam.classList.add(Math.random() < .5 ? 'olha-esq' : 'olha-dir');
  let texto = null, rindo = true;
  try {
    const r = await fetch('/streamer/reage', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(contexto),
    });
    if (r.ok) { const j = await r.json(); texto = j.texto; rindo = j.rindo !== false; }
  } catch { /* servidor fora: fica quieto dessa vez */ }
  setTimeout(() => facecam.classList.remove('olha-esq', 'olha-dir'), 700);
  if (texto) streamerMostra(texto, rindo || /kkk|haha|rsrs/i.test(texto));
}
// movimentos naturais de fundo: olha para os lados, acena, acena a mão
setInterval(() => {
  if (facecam.classList.contains('rindo')) return;
  const r = Math.random();
  facecam.classList.remove('olha-esq', 'olha-dir', 'acena', 'acenando');
  if (r < .3) facecam.classList.add('olha-esq');
  else if (r < .6) facecam.classList.add('olha-dir');
  else if (r < .78) facecam.classList.add('acena');
  else if (r < .88) facecam.classList.add('acenando');
  setTimeout(() => facecam.classList.remove('olha-esq', 'olha-dir', 'acena', 'acenando'), 1600);
}, 4200);

// ---------------------------------------------------------------- meta
const METAS = [
  { alvo: 1000, texto: 'reformar a portaria' },
  { alvo: 2500, texto: 'pintar a fachada do prédio' },
  { alvo: 5000, texto: 'trocar o elevador velho' },
  { alvo: 8000, texto: 'fazer a piscina do condomínio' },
];
let metaIdx = 0, pontos = 0;
function atualizaMeta() {
  const meta = METAS[Math.min(metaIdx, METAS.length - 1)];
  const falta = Math.max(0, meta.alvo - pontos);
  document.getElementById('meta-falta').textContent =
    falta > 0 ? `Falta ${falta.toLocaleString('pt-BR')} para ${meta.texto}` : `Meta batida: ${meta.texto}! 🎉`;
  document.getElementById('meta-barra').style.width = Math.min(100, pontos / meta.alvo * 100) + '%';
}
function confete() {
  for (let i = 0; i < 90; i++) {
    const d = document.createElement('div');
    d.className = 'confete';
    d.style.left = Math.random() * 100 + 'vw';
    d.style.width = d.style.height = rnd(7, 14) + 'px';
    d.style.background = sorteia(['#ff3b5c', '#ffc02e', '#37c3ff', '#7be04a', '#b46bff']);
    d.style.animationDuration = rnd(2.2, 4) + 's';
    document.body.appendChild(d);
    setTimeout(() => d.remove(), 4200);
  }
}
function somaPontos(qtd, quem) {
  pontos += qtd;
  const meta = METAS[Math.min(metaIdx, METAS.length - 1)];
  if (pontos >= meta.alvo && metaIdx < METAS.length) {
    confete(); somPlim();
    if (metaIdx === 0) { // portaria reformada na hora
      portaria.paredes.material = M('#ffe3ec');
      portaria.telhado.material = M('#e86a92');
      portaria.toldo.material = M('#e86a92');
      portaria.toldo.visible = true;
      portaria.plantas.visible = true;
      portaria.pivotCancela.rotation.z = .9;
    }
    cidaFala(sorteia([
      `META BATIDA! ${quem}, você e esse povo são danados! A portaria tá de cara nova!`,
      `Olha só, ${quem}! Juntou tudo! Quem diria que esse condomínio tinha jeito!`,
    ]), quem, '🎉', 6500);
    streamerReage({ tipo: 'meta', quem, cena: 'meta batida', falaCida: 'meta batida, portaria reformada', meta: meta.texto }, { forcar: true });
    metaIdx++; pontos = 0;
  }
  atualizaMeta();
}
atualizaMeta();

// ---------------------------------------------------------------- cenas
const NOMES = ['marcelo_sp', 'julia.costa', 'pedrinho_07', 'ana.beatriz', 'rafa_gamer', 'camila.r', 'joaozinho', 'luna.maria'];
const CENAS = [
  { nome: 'interfone', icone: '🌹', pontos: 5, dur: 7 },
  { nome: 'elevador quebrado', icone: '❤️', pontos: 25, dur: 8 },
  { nome: 'gato no telhado', icone: '🐌', pontos: 50, dur: 8 },
  { nome: 'vazamento', icone: '🦖', pontos: 150, dur: 8 },
  { nome: 'churrasco do vizinho', icone: '🦫', pontos: 495, dur: 9 },
];
let cenaAtual = null; // { idx, t, quem }
function iniciaCena(idx) {
  if (cenaAtual) return;
  const cena = CENAS[idx], quem = sorteia(NOMES);
  cenaAtual = { idx, t: 0, quem };
  audio();
  let fala = '';
  if (idx === 0) {
    somInterfone();
    portaria.luzInterfone.material.emissiveIntensity = 2;
    npcEntregador.visible = true;
    npcEntregador.position.set(-10.5, 0, 5.2); npcEntregador.rotation.y = 1.1;
    cidaSt.alvo = { x: -6.2, z: 3.6 };
    fala = sorteia([
      `${quem}, foi você que chamou esse entregador perdido? Ele tá no prédio errado de novo!`,
      `Interfone tocando essa hora, ${quem}? Se for encomenda do 302, eu não recebo!`,
    ]);
  } else if (idx === 1) {
    somElevador();
    elevador.vizinho.visible = true;
    cidaSt.alvo = { x: 5.6, z: -1.2 };
    fala = sorteia([
      `${quem}, olha o elevador travado de novo! E o vizinho gritando lá dentro, coitado.`,
      `Elevador quebrado, ${quem}! Eu avisei na reunião de condomínio, ninguém ouve a síndica!`,
    ]);
  } else if (idx === 2) {
    somMiado();
    npcGato.visible = true;
    npcGato.position.set(-4.5, 13.65, -9.2); npcGato.rotation.y = .4;
    cidaSt.alvo = { x: -3.4, z: -3.4 };
    fala = sorteia([
      `${quem}, o gato da dona Lourdes subiu no telhado DE NOVO! Desce daí, bichano!`,
      `Olha lá, ${quem}, o gato no telhado! E sobra pra síndica resolver, como sempre!`,
    ]);
  } else if (idx === 3) {
    somSplash();
    aguaPart.pontos.visible = true;
    cidaSt.alvo = { x: -4.9, z: 1.4 };
    if (!cidaSt.guardaChuva) {
      const g = new THREE.Group();
      const copa = new THREE.Mesh(new THREE.ConeGeometry(.85, .4, 14, 1, true), M('#e62117', { side: THREE.DoubleSide }));
      copa.position.y = .55; copa.castShadow = true; g.add(copa);
      g.add(cil(.03, .03, .9, '#37415c', 0, 0, 0));
      g.position.set(.45, 2.35, .1); g.rotation.z = .25;
      cida.add(g); cidaSt.guardaChuva = g;
    }
    cidaSt.guardaChuva.visible = true;
    fala = sorteia([
      `${quem}, estourou o cano! Segura meu guarda-chuva que eu vou fechar esse registro!`,
      `Vazamento, ${quem}! E o encanador só vem segunda! Eu que lute!`,
    ]);
  } else {
    npcVizinho.visible = true;
    npcVizinho.position.set(6.3, 0, 4.2); npcVizinho.rotation.y = -.6;
    churrasqueira.visible = true;
    fumacaPart.pontos.visible = true;
    cidaSt.alvo = { x: 3.9, z: 4.6 };
    cidaSt.dancando = 6;
    fala = sorteia([
      `${quem}, o vizinho do 101 fez churrasco e nem chamou a síndica! Que absurdo... mas que cheirinho bom.`,
      `Barulho de festa, ${quem}! Vou lá reclamar... depois que eu provar um espetinho.`,
    ]);
  }
  cidaFala(fala, quem, cena.icone, 6200);
  somaPontos(cena.pontos, quem);
  streamerReage({
    tipo: 'cena', cena: cena.nome, quem, falaCida: fala,
    meta: `faltam ${Math.max(0, METAS[Math.min(metaIdx, METAS.length - 1)].alvo - pontos)} para ${METAS[Math.min(metaIdx, METAS.length - 1)].texto}`,
  });
}
function encerraCena() {
  const idx = cenaAtual.idx;
  if (idx === 0) { npcEntregador.visible = false; portaria.luzInterfone.material.emissiveIntensity = 0; }
  if (idx === 1) elevador.vizinho.visible = false;
  if (idx === 2) npcGato.visible = false;
  if (idx === 3) { aguaPart.pontos.visible = false; if (cidaSt.guardaChuva) cidaSt.guardaChuva.visible = false; }
  if (idx === 4) { npcVizinho.visible = false; churrasqueira.visible = false; fumacaPart.pontos.visible = false; cidaSt.dancando = 0; }
  cenaAtual = null;
}
document.querySelectorAll('#controles button[data-cena]').forEach(b => {
  b.onclick = () => iniciaCena(Number(b.dataset.cena));
});
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  const n = Number(e.key);
  if (n >= 1 && n <= 5) iniciaCena(n - 1);
});

// ---------------------------------------------------------------- chat simulado
const RESPOSTAS_CIDA = [
  (n) => `${n}, eu ouvi! Mas primeiro deixa eu terminar de varrer esse pátio, que tá uma vergonha.`,
  (n) => `Ô ${n}, você mora aqui ou só veio fofocar? Porque fofoca aqui é comigo mesmo.`,
  (n) => `${n}, anotei seu nome no caderninho da síndica. Brincadeira... ou não.`,
  (n) => `Fala mais alto, ${n}, que o vizinho do 302 tá arrastando móvel de novo!`,
  (n) => `${n}, síndica não tem descanso, mas tem memória boa. Continue falando.`,
];
document.getElementById('chat-txt').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !e.target.value.trim()) return;
  const texto = e.target.value.trim(); e.target.value = '';
  audio();
  const fala = sorteia(RESPOSTAS_CIDA)('espectador');
  cidaFala(fala, 'espectador', '💬', 5200);
  streamerReage({ tipo: 'chat', cena: 'comentário no chat', quem: 'espectador', comentario: texto, falaCida: fala, meta: '' });
});

// falas de fundo da Cida (monólogo de síndica)
const MONOLOGOS = [
  'Quem deixou esse lixo fora da lixeira? Eu descubro, viu?',
  'Reunião de condomínio sábado. Quem faltar, paga multa. Brincadeira... ou não.',
  'O interfone toca e ninguém atende. Depois reclamam da síndica.',
  'Varro esse pátio todo dia e o povo suja em cinco minutos.',
  'A dona Lourdes tá de olho em todo mundo. Eu também.',
];
let proxMonologo = performance.now() + 14000;

// ---------------------------------------------------------------- laço
const relogio = new THREE.Clock();
let t = 0;
function anima() {
  requestAnimationFrame(anima);
  const dt = Math.min(relogio.getDelta(), .05);
  t += dt;
  const agora = performance.now();
  if (agora > balaoAte) balao.classList.remove('mostra');
  if (agora > streamerFalaAte) streamerFalaEl.classList.remove('mostra');
  if (!cenaAtual && agora > proxMonologo) {
    proxMonologo = agora + rnd(18000, 30000);
    cidaFala(sorteia(MONOLOGOS), null, '', 4600);
  }
  // roupas do varal e janelas piscando de leve
  (window.__roupas || []).forEach((r, i) => { r.rotation.x = Math.sin(t * 1.6 + i * 1.3) * .22; });
  janelasAcesas.forEach((j, i) => { j.material.emissiveIntensity = .75 + Math.sin(t * 2 + i * 2.1) * .15; });

  // ---- Cida: piloto pelo pátio
  if (!cidaSt.alvo && !cenaAtual) {
    cidaSt.alvo = { x: rnd(-6.5, 6.5), z: rnd(-2.5, 8.5) };
    if (Math.random() < .35) cidaSt.modo = 'varre'; else cidaSt.modo = 'anda';
  }
  let andando = false;
  if (cidaSt.alvo) {
    const dx = cidaSt.alvo.x - cidaSt.x, dz = cidaSt.alvo.z - cidaSt.z;
    const d = Math.hypot(dx, dz);
    if (d < .25) { cidaSt.alvo = null; cidaSt.ate = t + rnd(2.5, 5); }
    else {
      andando = true;
      const vel = 1.55;
      cidaSt.x += dx / d * vel * dt; cidaSt.z += dz / d * vel * dt;
      const dirAlvo = Math.atan2(dx, dz);
      let dd = dirAlvo - cidaSt.dir;
      while (dd > Math.PI) dd -= 6.283; while (dd < -Math.PI) dd += 6.283;
      cidaSt.dir += dd * Math.min(1, dt * 7);
    }
  } else if (t > cidaSt.ate && !cenaAtual) cidaSt.alvo = { x: rnd(-6.5, 6.5), z: rnd(-2.5, 8.5) };
  const dancando = cidaSt.dancando > 0;
  if (dancando) cidaSt.dancando -= dt;
  const varrendo = !andando && cidaSt.modo === 'varre' && !dancando;
  cida.position.set(cidaSt.x, andando ? Math.abs(Math.sin(t * 7)) * .07 : (dancando ? Math.abs(Math.sin(t * 6)) * .12 : Math.sin(t * 2) * .015), cidaSt.z);
  cida.rotation.y = dancando ? Math.sin(t * 3) * .7 : (andando ? cidaSt.dir : cidaSt.dir + Math.sin(t * .7) * .35);
  cida.rotation.z = dancando ? Math.sin(t * 6) * .09 : (andando ? Math.sin(t * 7) * .035 : 0);
  const { bracos, vassoura } = cida.userData;
  if (dancando) {
    bracos.esq.rotation.z = 2.4 + Math.sin(t * 6) * .5;
    bracos.dir.rotation.z = -2.4 - Math.cos(t * 6) * .5;
    vassoura.visible = false;
  } else if (varrendo) {
    bracos.dir.rotation.x = Math.sin(t * 3.4) * .55;
    bracos.esq.rotation.x = Math.sin(t * 3.4 + .6) * .4;
    vassoura.visible = true;
    vassoura.rotation.x = Math.sin(t * 3.4) * .4;
  } else {
    bracos.esq.rotation.z = andando ? Math.sin(t * 7) * .4 : Math.sin(t * 1.8) * .08;
    bracos.dir.rotation.z = andando ? -Math.sin(t * 7) * .4 : -Math.sin(t * 1.8) * .08;
    bracos.esq.rotation.x = bracos.dir.rotation.x = 0;
    vassoura.visible = true;
    vassoura.rotation.x = 0;
  }

  // ---- cenas em andamento
  if (cenaAtual) {
    cenaAtual.t += dt;
    const ct = cenaAtual.t, idx = cenaAtual.idx;
    if (idx === 0) { // entregador confere o endereço, coça a cabeça
      npcEntregador.rotation.y = 1.1 + Math.sin(ct * 1.8) * .35;
      npcEntregador.position.y = Math.abs(Math.sin(ct * 3)) * .04;
      portaria.luzInterfone.material.emissiveIntensity = Math.sin(ct * 9) > 0 ? 2.2 : .2;
    } else if (idx === 1) { // elevador: porta trava no meio, vizinho pula
      const abre = ct < 1.2 ? ct / 1.2 * .34 : (ct > 6 ? Math.max(0, .34 - (ct - 6) * .3) : .34 + Math.sin(ct * 14) * .015);
      elevador.portaE.position.x = -.46 - abre;
      elevador.portaD.position.x = .46 + abre;
      elevador.vizinho.position.y = Math.abs(Math.sin(ct * 5)) * .14;
      elevador.luz.material.emissiveIntensity = Math.sin(ct * 8) > 0 ? 1.8 : .2;
    } else if (idx === 2) { // gato desce do telhado aos pulinhos
      const k = Math.min(1, Math.max(0, (ct - 1.6) / 4.2));
      npcGato.position.set(-4.5 + k * 1.6, 13.65 - k * 13.1 + Math.abs(Math.sin(ct * 6)) * .18 * (k > 0 && k < 1 ? 1 : 0), -9.2 + k * 4.6);
      npcGato.userData.rabo.rotation.z = Math.sin(ct * 7) * .5;
      if (ct > 2 && ct < 2.1) somMiado();
    } else if (idx === 3) { // vazamento: jato de água, Cida escorrega de leve
      const { pos, n, sementes } = aguaPart;
      for (let i = 0; i < n; i++) {
        const s = (sementes[i] + ct * 1.4) % 1;
        pos[i * 3] = -5.9 + Math.sin(sementes[i] * 40) * .5 * s;
        pos[i * 3 + 1] = 1.55 + s * 2.6 - s * s * 4.4;
        pos[i * 3 + 2] = .4 + Math.cos(sementes[i] * 34) * .5 * s + s * .8;
      }
      aguaPart.pontos.geometry.attributes.position.needsUpdate = true;
      if (!andando) cida.rotation.z = Math.sin(ct * 5) * .07;
    } else if (idx === 4) { // churrasco: fumaça subindo, vizinho dançando
      const { pos, n, sementes } = fumacaPart;
      for (let i = 0; i < n; i++) {
        const s = (sementes[i] + ct * .22) % 1;
        pos[i * 3] = 5.2 + Math.sin(sementes[i] * 30 + ct) * .4 * (0.4 + s);
        pos[i * 3 + 1] = 1.5 + s * 4.2;
        pos[i * 3 + 2] = 4.2 + Math.cos(sementes[i] * 26) * .35 * (0.4 + s);
      }
      fumacaPart.pontos.geometry.attributes.position.needsUpdate = true;
      npcVizinho.position.y = Math.abs(Math.sin(ct * 5.2)) * .16;
      npcVizinho.rotation.y = -.6 + Math.sin(ct * 2.6) * .5;
    }
    if (ct >= CENAS[idx].dur) encerraCena();
  } else {
    // elevador em repouso: porta fechada, luz calma
    elevador.portaE.position.x += (-.46 - elevador.portaE.position.x) * Math.min(1, dt * 3);
    elevador.portaD.position.x += (.46 - elevador.portaD.position.x) * Math.min(1, dt * 3);
  }

  // câmera alta de frente, respiração leve, segue a Cida um pouco
  camera.position.set(cidaSt.x * .32, 6.4 + Math.sin(t * .5) * .18, 16.5);
  camera.lookAt(cidaSt.x * .45, 1.7, -1.5);
  renderer.render(scene, camera);
}
anima();
cidaFala('Boa noite, condomínio! Síndica Cida na área. Quem aprontar, eu anoto no caderninho!', null, '', 6000);
setTimeout(() => streamerReage({ tipo: 'abertura', cena: 'começo da live, Cida se apresentando', quem: '', falaCida: 'síndica Cida na área', meta: '' }, { forcar: true }), 2600);
