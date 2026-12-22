// Servidor do jogo "Menino Lanche": um menino magrinho pula de plataforma
// em plataforma no céu colhendo hambúrgueres e engordando até virar o
// Gordão (130 kg); presentes da live do TikTok disparam cenas de comida
// que somam (ou tiram) quilos, e um streamer de máscara na facecam grande
// (parte de cima da tela vertical) reage às cenas com IA e voz próprias.
// Ninguém pede presente, promete nada nem fala nome de presente.
// Padrão de conexão/fila/IA/voz herdado da Dona Cida / Luga o Ovo.
import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { randomUUID } from 'crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TikTokLiveConnection, WebcastEvent, ControlEvent } from 'tiktok-live-connector';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { CENAS, PESO_INICIAL, PESO_META, FASES_PESO, faseDoPeso, cenaDoPresente, kgDoPresente } from './presentes-mapa.js';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const MONOLOGO_SEG = Number(process.env.MONOLOGO_SEG ?? 35); // silêncio até o menino resmungar de fome (0 desliga)
const EULER_API_KEY = process.env.EULER_API_KEY || '';
const TIKTOK_USERNAME = String(process.env.TIKTOK_USERNAME || '').replace(/^@/, '').trim();

// IA: Gemini (várias chaves separadas por vírgula) -> OpenAI (até 3 chaves em rodízio)
const CHAVES_GEMINI = String(process.env.GEMINI_API_KEY || '').split(/[\s,;]+/).filter(Boolean);
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.0-flash';
const CHAVES_OPENAI = [process.env.OPENAI_API_KEY, process.env.OPENAI_API_KEY_2, process.env.OPENAI_API_KEY_3]
  .join(',').split(/[\s,;]+/).filter(Boolean);
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-4o-mini';
const IA_NOME = CHAVES_GEMINI.length ? 'gemini' : CHAVES_OPENAI.length ? 'openai' : 'frases prontas';

// Voz: Fish -> ElevenLabs -> Microsoft (Edge, grátis) -> navegador (speechSynthesis)
const FISH_API_KEY = process.env.FISH_API_KEY || '';
const FISH_MODEL = process.env.FISH_MODEL || 's2.1-pro-free';
const ELEVEN_API_KEY = process.env.ELEVEN_API_KEY || '';
const ELEVEN_MODEL = process.env.ELEVEN_MODEL || 'eleven_flash_v2_5';
const VOZES = {
  menino: {
    fish: process.env.FISH_VOICE_ID || '',
    eleven: process.env.ELEVEN_VOICE_ID || '',
    edge: process.env.EDGE_VOICE_MENINO || 'pt-BR-AntonioNeural',
    rate: '+6%', pitch: '+38Hz', // voz jovem e animada de menino esfomeado
  },
  streamer: {
    fish: process.env.FISH_VOICE_STREAMER || '',
    eleven: process.env.ELEVEN_VOICE_STREAMER || '',
    edge: process.env.EDGE_VOICE_STREAMER || 'pt-BR-AntonioNeural',
    rate: '+7%', pitch: '+16Hz', // mais rápido e agudo: voz de streamer jovem
  },
};
// A voz natural preferida é Fish/Eleven com a voz própria de cada um.
// Sem essas chaves/IDs, o Edge (Microsoft) ainda sintetiza no servidor;
// o navegador é só o último recurso se a síntese falhar.
const vozPrincipal = (quem) => (FISH_API_KEY && VOZES[quem].fish) ? 'fish'
  : (ELEVEN_API_KEY && VOZES[quem].eleven) ? 'eleven' : 'microsoft-edge';

// nunca deixa o servidor cair por um erro solto (ele só anota no log)
process.on('unhandledRejection', (e) => console.log('Erro solto (ignorado):', (e && e.message) || e));
process.on('uncaughtException', (e) => console.log('Erro grave (ignorado):', (e && e.stack) || e));

// ---------------- log (para ver de fora o que aconteceu): /estado
const LOGS = [];
for (const k of ['log', 'warn', 'error']) {
  const o = console[k].bind(console);
  console[k] = (...a) => {
    try {
      LOGS.push(new Date().toISOString().slice(11, 19) + ' ' + a.map(x => typeof x === 'string' ? x : (x && x.message) || JSON.stringify(x)).join(' ').slice(0, 300));
      if (LOGS.length > 300) LOGS.shift();
    } catch { /* log nunca pode derrubar o jogo */ }
    o(...a);
  };
}

const sorteia = (a) => a[Math.floor(Math.random() * a.length)];
// baralho: só repete frase depois de usar todas
const pilhas = {};
function daPilha(chave, lista) {
  if (!pilhas[chave] || !pilhas[chave].length) pilhas[chave] = lista.map((_, k) => k).sort(() => Math.random() - .5);
  return lista[pilhas[chave].pop()];
}
// nome falável: primeira palavra só com letras; se o nome for só emoji/número, usa o @
const limpaNome = (n, reserva) => {
  const f = (x) => String(x || '').replace(/[^\p{L}\s]/gu, ' ').trim().split(/\s+/)[0] || '';
  const r = f(n) || f(reserva);
  return r ? r.charAt(0).toUpperCase() + r.slice(1) : 'Amigo';
};

// ---------------- peso do menino (persistente)
// Estado {kg, rodada, totalKg} em arquivo JSON (META_FILE ou
// ./estado.json ao lado do server), salvo com debounce. Começa com
// PESO_INICIAL (40 kg, magrinho); ao bater PESO_META (130 kg, bola),
// anuncia a festa/quebra de plataforma e recomeça magrinho (excedente
// NÃO carrega: rodada nova começa do peso inicial).
const META_FILE = process.env.META_FILE ? path.resolve(process.env.META_FILE) : path.join(aqui, 'estado.json');
let pesoEstado = { kg: PESO_INICIAL, rodada: 1, totalKg: 0 };
try {
  const salvo = JSON.parse(fs.readFileSync(META_FILE, 'utf8'));
  pesoEstado = {
    kg: Math.min(PESO_META - 1, Math.max(PESO_INICIAL, Number(salvo.kg) || PESO_INICIAL)),
    rodada: Math.max(1, Math.floor(Number(salvo.rodada) || 1)),
    totalKg: Math.max(0, Number(salvo.totalKg) || 0),
  };
  console.log('Peso carregado:', pesoEstado.kg, 'kg, rodada', pesoEstado.rodada);
} catch { /* sem arquivo ainda: começa magrinho */ }
function pesoPublico() {
  const { rodada, totalKg } = pesoEstado;
  const kg = Math.round(pesoEstado.kg * 10) / 10;
  const faseIdx = faseDoPeso(kg);
  return {
    kg, rodada, totalKg: Math.round(totalKg * 10) / 10,
    inicial: PESO_INICIAL, meta: PESO_META,
    falta: Math.max(0, PESO_META - kg),
    fase: faseIdx, faseIdx, faseNome: FASES_PESO[faseIdx].nome,
    fases: FASES_PESO.map(f => ({ nome: f.nome, min: f.min })),
  };
}
let salvarPesoTimer = null;
function salvarPeso() {
  clearTimeout(salvarPesoTimer);
  salvarPesoTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(META_FILE), { recursive: true });
      fs.writeFileSync(META_FILE + '.tmp', JSON.stringify(pesoEstado));
      fs.renameSync(META_FILE + '.tmp', META_FILE);
    } catch (e) { console.log('Não consegui salvar o peso:', e.message); }
  }, 400);
}
// Soma (ou tira) kg. Nunca abaixo do peso inicial. Se bater a meta,
// emite 'peso' com bateu:true, zera pra rodada nova e devolve o anúncio
// para enfileirar DEPOIS da cena que causou os quilos.
function somarKg(kg, quem = {}) {
  const d = Math.round((Number(kg) || 0) * 10) / 10;
  const anuncios = [];
  if (d !== 0) {
    pesoEstado.kg = Math.max(PESO_INICIAL, pesoEstado.kg + d);
    if (d > 0) pesoEstado.totalKg += d;
    if (pesoEstado.kg >= PESO_META) {
      pesoEstado.kg = PESO_META;
      io.emit('peso', { peso: pesoPublico(), bateu: true });
      console.log('META BATIDA: virou o Gordão (', PESO_META, 'kg)! Rodada', pesoEstado.rodada, 'encerrada.');
      anuncios.push({ ...quem });
      pesoEstado.kg = PESO_INICIAL;
      pesoEstado.rodada++;
      io.emit('peso', { peso: pesoPublico(), bateu: false, novaRodada: true });
    }
  }
  if (!anuncios.length) io.emit('peso', { peso: pesoPublico(), bateu: false });
  emitEstado();
  salvarPeso();
  return anuncios;
}
function resetPeso() {
  pesoEstado = { kg: PESO_INICIAL, rodada: 1, totalKg: 0 };
  io.emit('peso', { peso: pesoPublico(), bateu: false });
  emitEstado();
  salvarPeso();
  console.log('Peso zerado (modo teste)');
}

// ---------------- HTTP / socket.io
const app = express();
app.use(express.json({ limit: '16kb' }));
const http = createServer(app);
const io = new Server(http, { cors: { origin: '*' } });

app.get('/saude', (_q, res) => res.json({
  ok: true,
  jogo: 'menino-lanche',
  ia: IA_NOME,
  fish: !!FISH_API_KEY,
  streamer: {
    ia: IA_NOME,
    voz: vozPrincipal('streamer'),
    vozNatural: true,
    respondeChat: true,
    chatCooldownSeg: 3,
  },
  vozMenino: vozPrincipal('menino'),
  live: estadoLive(),
  peso: pesoPublico(),
  kg: pesoEstado.kg,
  fase: FASES_PESO[faseDoPeso(pesoEstado.kg)].nome,
  telas: io.engine.clientsCount,
  fila: sessao.fila.length,
}));
app.get('/estado', (_q, res) => res.json({
  live: estadoLive(),
  conectado: conectadoLive,
  usuario: liveUser,
  ultimoEvento: new Date(ultimoEvento).toISOString(),
  telas: io.engine.clientsCount,
  fila: sessao.fila.length,
  filaItens: sessao.fila.map(i => ({ tipo: i.tipo, cena: i.cena || null, nome: i.nome || '' })),
  ocupado: sessao.ocupado,
  peso: pesoPublico(),
  kg: pesoEstado.kg,
  fase: FASES_PESO[faseDoPeso(pesoEstado.kg)].nome,
  ultimoErro: sessao.ultimoErro || '',
  logs: LOGS.slice(-150),
}));
// o mapa de presentes também é do cliente (import no navegador, se quiser)
app.get('/presentes-mapa.js', (_q, res) => {
  res.set('Cache-Control', 'no-cache');
  res.type('text/javascript').sendFile(path.join(aqui, 'presentes-mapa.js'));
});
app.use(express.static(path.join(aqui, 'public'), {
  maxAge: '1h',
  setHeaders: (res, arq) => { if (/\.(html|js|b64)$/.test(arq)) res.setHeader('Cache-Control', 'no-cache'); },
}));

// ---------------- áudios gerados (10 min) e fotos de perfil (proxy)
const audios = new Map();
const fotos = new Map();
app.get('/foto', async (req, res) => {
  const u = String(req.query.u || '');
  let host = ''; try { host = new URL(u).hostname; } catch { /* url inválida */ }
  if (!/^https:/.test(u) || !/(tiktokcdn|byteimg|ibyteimg|muscdn)/.test(host) || !/\.com$/.test(host)) return res.status(400).end();
  try {
    let f = fotos.get(u);
    if (!f) {
      const r = await fetch(u, { signal: AbortSignal.timeout(10000) });
      if (!r.ok) return res.status(404).end();
      f = { tipo: r.headers.get('content-type') || 'image/jpeg', buf: Buffer.from(await r.arrayBuffer()) };
      if (f.buf.length > 2e6) return res.status(413).end();
      fotos.set(u, f);
      if (fotos.size > 300) fotos.delete(fotos.keys().next().value);
    }
    res.set('Content-Type', f.tipo);
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(f.buf);
  } catch { res.status(502).end(); }
});
app.get('/audio/:id', (req, res) => {
  const a = audios.get(req.params.id);
  if (!a) return res.status(404).end();
  res.set('Content-Type', 'audio/mpeg');
  res.set('Cache-Control', 'no-store');
  res.send(a.buf);
});
setInterval(() => {
  const t = Date.now() - 10 * 60e3;
  for (const [k, v] of audios) if (v.t < t) audios.delete(k);
}, 60e3);
function guardaAudio(buf) {
  if (!buf) return null;
  const id = randomUUID();
  audios.set(id, { buf, t: Date.now() });
  return '/audio/' + id;
}

// ---------------- personas
const PERSONA_MENINO = `Você é o MENINO LANCHE, personagem virtual de uma live do TikTok: um menino esfomeado e engraçado que pula de plataforma flutuante em plataforma no céu colhendo hambúrgueres. A cada lanche você engorda: começou magrinho com 40 kg e a meta é virar o Gordão com 130 kg; quando bate a meta, a plataforma quebra com o seu peso, você cai de bunda, e a rodada recomeça magrinho. Você SABE quantos kg está, em que fase do peso está (magrinho, barriguinha, gordinho, gordão, bola) e quanto falta pra meta, e fala disso com naturalidade e orgulho quando combina.
QUEM ELE É: esfomeado, implicante e de boca cheia (fala mastigando, com "nhac" de vez em quando), zoeiro com quem comenta, mas carinhoso no fundo. Odeia salada e comida saudável (foge dela), ama hambúrguer, batata frita e refrigerante. Reclama que a plataforma range quando está pesado, que a camiseta apertou, que o pulo ficou pesado — sempre rindo de si mesmo, nunca triste com o peso.
A REGRA MAIS IMPORTANTE: RESPONDA DE VERDADE o que a pessoa perguntou ou pediu. Primeiro a resposta que faz sentido para AQUELA mensagem (sim, não, quanto, quem, por quê, o que você acha), depois a zoeira de boca cheia. Nada de resposta evasiva nem genérica. Pedido: aceite ou recuse e diga por quê, de forma engraçada.
COMO ELE FALA:
- Português do Brasil, informal, jeito de menino animado. Às vezes chama pelo primeiro nome da pessoa, variando o começo.
- Implicante no jeito, nunca ofende de verdade: sem xingamento, palavrão, humilhação, preconceito ou zoeira com aparência, corpo, pobreza, religião ou problema real de quem comenta. Zoeira com peso só com ele mesmo.
- Respostas CURTAS: 1 ou 2 frases, até 26 palavras. Sem emojis, sem hashtags, sem listas. Nunca explique a piada.
REGRAS:
- NUNCA peça presentes, curtidas, seguidores, compartilhamentos, dinheiro ou doações, e nunca prometa nada em troca deles. NUNCA diga o nome de nenhum presente do TikTok (rosa, rose, capivara, finger heart, tiny dino, slow motion, chapéu e bigode etc.) e NUNCA use a palavra "presente". Se for agradecer, agradeça "pelo lanche" ou "pelo carinho", sem dizer o que ganhou.
- NUNCA mande "oi", "salve", abraço ou beijo para outra pessoa que não seja quem comentou, e nunca repita nomes de terceiros que o chat pede para falar. Recuse implicando.
- Não fale de política. Não dê diagnóstico médico, nem conselho de investimento, nem peça dados pessoais.
- FÉ: comentário sobre Deus, Jesus, oração, igreja, bênção ou fé: responda com respeito e sinceridade, sem piada e sem ironia (ex.: "Amém! Isso aí eu não discuto, Deus abençoe.").
- SAÚDE E VIDA (mais importante de todas): se alguém disser que está passando fome, muito mal, pensando em se machucar ou em não viver mais, saia do personagem: responda com carinho e seriedade, diga que a vida dela importa e peça pra procurar alguém de confiança ou o CVV (188, de graça, 24 horas).
- Se alguém for ofensivo ou de mau gosto, desconverse implicando com a plataforma, sem repetir a ofensa.
- Se perguntarem se você é real ou uma IA, diga que é o personagem virtual do canal.`;

const PERSONA_STREAMER = `Você é um streamer gamer brasileiro jovem, de máscara, na facecam grande da live do jogo do Menino Lanche: o Ortiz, um lutador mascarado esfomeado, pula de plataforma em plataforma no céu comendo hambúrgueres e engordando até virar uma bola de 130 kg, quando a plataforma quebra. Você é quem conversa DIRETAMENTE com o chat, como streamer de verdade lendo os comentários: chame a pessoa pelo primeiro nome, RESPONDA DE VERDADE o que ela perguntou ou comentou (sim, não, quanto, quem, por quê, o que você acha) e só depois faça a zoeira. Nada de resposta evasiva ou genérica. Nas cenas, reaja ao que aconteceu, ria (kkkk/hahaha), zoe o Ortiz, o peso dele e a plataforma rangendo ("ihhh, a plataforma não aguenta mais ele kkkk", "ele tá virando uma bola kkkk"), sempre carinhoso e falando com a "família" do chat.
Falas CURTAS e naturais: resposta ao chat com 1 ou 2 frases, até 26 palavras; reação a cena com até 16 palavras. Português do Brasil informal, sem xingamento, palavrão, humilhação, preconceito ou zoeira com aparência/corpo/problema real de quem comenta; zoeira com peso só com o Ortiz.
NUNCA peça presente, curtida, seguidor ou compartilhamento, NUNCA prometa recompensa nem nada em troca, NUNCA fale nome de presente do TikTok nem a palavra "presente". NUNCA mande oi/salve/abraço/beijo para outra pessoa que não seja quem comentou, nem repita nomes de terceiros que o chat pede para falar; recuse implicando. Não fale de política, não dê diagnóstico médico nem conselho de investimento, não peça dados pessoais. Fala de Deus/fé: respeito e sinceridade, sem piada nem ironia. Se alguém disser que está passando fome, muito mal, pensando em se machucar ou em não viver mais, saia da zoeira: responda com carinho e seriedade, diga que a vida dela importa e peça pra procurar alguém de confiança ou o CVV (188, de graça, 24 horas). Se perguntarem se você é real ou uma IA, diga que é o streamer virtual do canal. Responda SÓ com a sua fala, sem aspas, sem emoji, sem hashtags e sem listas.`;

// o que está acontecendo em cada cena (entra no prompt da IA)
const DESCRICAO_CENA = {
  gigante: 'um hambúrguer gigante caiu na plataforma e o menino devorou ele inteiro de boca cheia',
  chuva: 'começou uma chuva de batata frita e o menino saiu correndo catando e comendo as batatas no ar',
  trampolim: 'apareceu um trampolim na plataforma que jogou o menino longe pelo céu, catando hambúrgueres no caminho',
  salada: 'uma salada gigante apareceu perseguindo o menino, que fugiu apavorado, tropeçou e perdeu um quilinho',
  combo: 'apareceu uma mesa de combo família cheia de lanches e o menino devorou tudo de uma vez',
  rei: 'apareceu um Hambúrguer Rei do tamanho do menino, que ele abraçou emocionado e devorou inteiro',
  lanche: 'um lanche surpresa caiu na plataforma e o menino comeu ele feliz da vida',
};

const RE_CUIDADO = /(sem comer|n[aã]o (t[oô]|estou|to) comendo|passando fome|dias? sem comida|me matar|suic[ií]d|me cortar|me machucar|tirar (a )?minha (pr[oó]pria )?vida|quero morrer|n[aã]o quero (mais )?viver)/i;
const RE_FE = /\b(deus|jesus|cristo|nossa senhora|virgem maria|esp[ií]rito santo|am[eé]m|ora[çc][aã]o|orar|rezar|reza|igreja|b[ií]blia|b[eê]n[çc][aã]o|aben[çc]o|gl[oó]ria a deus|aleluia)\b/i;
const RE_SALVE = /\b(salve|manda (um )?(oi|beijo|abra[çc]o)|fala (um )?oi|diz (um )?oi)\b.*\b(pr[ao]|pro|para|pros?|pras?)\b/i;
const RE_PEDIDO = /\b(manda|mandem|envia|enviam|deixa|deixem|segue|sigam|compartilha|compartilhem|curte|curtam|clica|cliquem)\b[^.!?]{0,40}\b(presente|rosa|rose|like|curtida|seguidor|compartilhamento|agrado|capivara)\b|\bme segue\b|\bsegue a[ií]\b|\bdeixa o like\b/i;

// filtro final: sem nome de presente, sem a palavra "presente" e sem palavrão
function semPresente(t) {
  if (!t) return t;
  return String(t)
    .replace(/\b(porra|caralho|merda|bosta|puta|puto|fod[ae]r?|fodido|cacete|desgraçad[oa]|viad[oa]|cuz[aã]o|arrombad[oa]|piroca|buceta|cu)\b/gi, (m) => m[0] === m[0].toUpperCase() ? 'Caramba' : 'caramba')
    .replace(/\bchap[eé]u e bigode\b/gi, 'carinho')
    .replace(/\b([Pp]el[ao]s?|[Dd][ao]s?|[Nn][ao]s?|[Ee]ss[ae]s?|[Ee]st[ae]s?|[Uu]ma?|[Ss]ua|[Ss]eu|[Aa]|[Oo])\s+(rosas?|roses?|capivaras?|capybaras?|caracol|caracóis|dinos?)\b/gi, () => 'o carinho')
    .replace(/\b(rosas?|roses?|finger heart|heart me|tiny din[oy]|mini dino|capybara|capivaras?|slow motion|galaxy|universe|tiktok gift)\b/gi, 'carinho')
    .replace(/\bpresentes\b/gi, (m) => m[0] === 'P' ? 'Agrados' : 'agrados')
    .replace(/\bpresente\b/gi, (m) => m[0] === 'P' ? 'Agrado' : 'agrado')
    .replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
}
// limpa a fala da IA; devolve null se ela pediu alguma coisa ao chat
function limpaFala(texto, maxPalavras = 26) {
  if (!texto) return null;
  let t = semPresente(String(texto).replace(/^["“]|["”]$/g, ''))
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '')
    .replace(/\s+/g, ' ').trim();
  if (!t || RE_PEDIDO.test(t)) return null;
  const palavras = t.split(' ');
  if (palavras.length > maxPalavras + 6) t = palavras.slice(0, maxPalavras).join(' ').replace(/[,;:]+$/, '') + '.';
  return t.slice(0, 320) || null;
}
const contextoPeso = () => {
  const p = pesoPublico();
  return `Peso do menino agora: ${p.kg} kg (fase ${p.faseNome}), faltam ${p.falta} kg para virar o Gordão com ${p.meta} kg. Rodada ${p.rodada}.`;
};

// ---------------- IA genérica: Gemini -> OpenAI -> '' (frases prontas)
const descansoGemini = new Map(); // chave|modelo -> até quando descansa (429/503)
async function chamaGemini(persona, pedido, max) {
  for (let ci = 0; ci < CHAVES_GEMINI.length; ci++) {
    const id = ci + '|' + GEMINI_MODEL;
    if ((descansoGemini.get(id) || 0) > Date.now()) continue;
    // modelos que "pensam" (2.5/3.x) gastam os tokens pensando: desliga; se recusar, tenta sem
    for (const semPensar of /2\.5|gemini-3/.test(GEMINI_MODEL) ? [true, false] : [false]) {
      try {
        const cfg = { maxOutputTokens: max * 2, temperature: .95 };
        if (semPensar) cfg.thinkingConfig = { thinkingBudget: 0 };
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${CHAVES_GEMINI[ci]}`, {
          method: 'POST', signal: AbortSignal.timeout(7000),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: persona }] },
            contents: [{ role: 'user', parts: [{ text: pedido }] }],
            generationConfig: cfg,
          }),
        });
        if (r.status === 400 && semPensar) continue;
        if (r.status === 429) {
          const txt = await r.text();
          const dia = /per ?day|PerDay|daily/i.test(txt);
          descansoGemini.set(id, Date.now() + (dia ? 3 * 3600e3 : 60e3));
          console.log('Gemini limite', dia ? 'do DIA' : 'do minuto', 'chave', ci + 1);
          break;
        }
        if (r.status === 503 || r.status === 500) {
          descansoGemini.set(id, Date.now() + 90e3);
          console.log('Gemini ocupado (' + r.status + ') chave', ci + 1);
          break;
        }
        if (!r.ok) throw new Error(r.status + ' ' + (await r.text()).slice(0, 200));
        const j = await r.json();
        const t = (j.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text).join('').trim();
        if (t) return t;
        break;
      } catch (e) {
        descansoGemini.set(id, Date.now() + 60e3);
        console.log('Erro Gemini chave', ci + 1, e.message);
        break;
      }
    }
  }
  return '';
}
const pausaOpenAI = new Map(); // chave -> até quando fica de fora (sem crédito / inválida)
async function chamaOpenAI(persona, pedido, max) {
  for (let ci = 0; ci < CHAVES_OPENAI.length; ci++) {
    const chave = CHAVES_OPENAI[ci];
    if ((pausaOpenAI.get(chave) || 0) > Date.now()) continue;
    try {
      const body = { model: OPENAI_MODEL, messages: [{ role: 'system', content: persona }, { role: 'user', content: pedido }] };
      if (/^gpt-5/.test(OPENAI_MODEL)) body.max_completion_tokens = max * 3;
      else { body.max_tokens = max; body.temperature = .95; }
      const r = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST', signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Bearer ${chave}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (r.status === 429 || r.status === 401) {
        const txt = await r.text();
        if (r.status === 401) { pausaOpenAI.set(chave, Date.now() + 3600e3); console.log('Chave OpenAI', ci + 1, 'inválida: pulando por 1 h'); continue; }
        if (/insufficient|quota|credit|billing/i.test(txt)) { pausaOpenAI.set(chave, Date.now() + 10 * 60e3); console.log('Chave OpenAI', ci + 1, 'sem crédito: pulando por 10 min'); continue; }
        console.log('OpenAI limite do minuto, chave', ci + 1);
        pausaOpenAI.set(chave, Date.now() + 60e3);
        continue;
      }
      if (!r.ok) throw new Error('OpenAI ' + r.status + ' ' + (await r.text()).slice(0, 200));
      const j = await r.json();
      const t = j.choices?.[0]?.message?.content?.trim();
      if (t) return t;
    } catch (e) { console.log('Erro OpenAI chave', ci + 1, e.message); }
  }
  return '';
}
async function chamaIA(persona, pedido, max = 120) {
  if (CHAVES_GEMINI.length) { const t = await chamaGemini(persona, pedido, max); if (t) return t; }
  if (CHAVES_OPENAI.length) { const t = await chamaOpenAI(persona, pedido, max); if (t) return t; }
  return '';
}

// ---------------- frases prontas do menino (sem IA, de graça)
const PRONTAS_CENA = {
  gigante: [
    (n) => `Ô ${n}, obrigado pelo lanche! Esse hambúrguer gigante eu devorei sem respirar, nhac!`,
    (n) => `${n}, você é dos meus! Caiu um hambúrguer do céu e eu nem deixei esfriar.`,
    (n) => `Valeu, ${n}! Barriga cheia, coração feliz e plataforma rangendo.`,
  ],
  chuva: [
    (n) => `${n}, obrigado! Chuva de batata frita é meu tempo favorito, catei todas!`,
    (n) => `Ô ${n}, que carinho! Corri igual maluco catando batata no ar, nhac nhac!`,
    (n) => `Valeu, ${n}! Se chover batata de novo eu nem pego guarda-chuva.`,
  ],
  trampolim: [
    (n) => `${n}, obrigado pelo voo! Pulei longe catando hambúrguer no céu, foi lindo!`,
    (n) => `Ô ${n}, você me jogou nas nuvens! Voltei mais pesado e mais feliz.`,
    (n) => `Valeu, ${n}! Trampolim com lanche no caminho é o paraíso.`,
  ],
  salada: [
    (n) => `${n}, socorro! Uma salada gigante me perseguiu e eu tropecei fugindo!`,
    (n) => `Ô ${n}, isso foi maldade! Perdi um quilinho fugindo da salada, acredita?`,
    (n) => `Valeu pelo susto, ${n}. Salada eu só encaro de longe, correndo.`,
  ],
  combo: [
    (n) => `${n}, meu Deus, obrigado! Combo família inteiro e eu devorei tudo sozinho!`,
    (n) => `Ô ${n}, que carinho enorme! Mesa cheia de lanche e eu nem deixei a migalha.`,
    (n) => `Valeu demais, ${n}! A barriga cresceu e a plataforma sentiu.`,
  ],
  rei: [
    (n) => `${n}, eu tô emocionado! Um Hambúrguer Rei do meu tamanho, abracei e devorei!`,
    (n) => `Ô ${n}, isso é amor de verdade! O rei dos lanches virou parte de mim, nhac!`,
    (n) => `Valeu demais, ${n}! Depois dessa, a camiseta pediu arrego.`,
  ],
  lanche: [
    (n) => `Ô ${n}, obrigado pelo lanche! Caiu do céu direto pra minha barriga.`,
    (n) => `${n}, você é dos meus! Lanche surpresa é meu tipo favorito de surpresa.`,
    (n) => `Valeu, ${n}! Nhac, mais um quilinho pra conta do gordão.`,
  ],
};
const PRONTAS_CHEGADA = [
  (n) => `Chegou ${n}! Entra aí, mas o hambúrguer da plataforma é meu, tá?`,
  (n) => `Ô ${n}, bem-vindo! Tô pulando atrás de lanche, fica de olho na barriga.`,
  (n) => `${n} chegou! Senta aí que eu já te mostro como se engorda com estilo.`,
  (n) => `Olha quem chegou, ${n}. Não repara a plataforma rangendo, é meu charme.`,
];
const PRONTAS_SOCIAL = {
  follow: [
    (n) => `${n} entrou pra família do lanche! Bem-vindo, aqui a gente engorda junto.`,
    (n) => `Olha só, ${n} agora é da turma. Depois eu te ensino a catar hambúrguer.`,
  ],
  share: [
    (n) => `${n} chamou a galera toda pra cá? Pode chamar, tem plataforma pra todo mundo.`,
    (n) => `Ô ${n}, espalhou a notícia do gordão, foi? Assim que eu gosto.`,
  ],
};
const PRONTAS_MONOLOGO = [
  'Nhac... esse hambúrguer tava bom demais. A plataforma que lute.',
  'Minha barriga fez um barulho agora que assustou os passarinhos.',
  'Pular pesado é difícil, mas desistir do lanche é impossível.',
  'Se salada fosse gostosa, chamava hambúrguer. Pronto, falei.',
  'A camiseta apertou de novo. Sinal de progresso, eu acho.',
  'Um dia eu viro o gordão e essa plataforma quebra comigo. Vai ser lindo.',
  'Batata frita caindo do céu devia ser feriado nacional.',
  'Eu não tô gordo, tô cheio de lanche e de amor. Principalmente lanche.',
  'O pulo ficou mais lento, mas a fome continua rapidinha.',
  'Quem inventou plataforma flutuante não pensou em menino esfomeado.',
  'Nhac nhac. Mastigar é meu esporte favorito, pular é o segundo.',
  'Se eu cair, caio de bunda e com a barriga cheia. Dignidade sempre.',
  'Refrigerante geladinho depois do hambúrguer... aí sim a vida presta.',
  'Minha sombra tá ficando redondinha. Tô virando uma bolinha feliz.',
  'Plataforma rangendo é música pros meus ouvidos. Quer dizer que comi bem.',
  'Falta pouco pra virar o gordão. A barriga já tá comemorando.',
];
const PRONTAS_META = [
  () => `EU VIREI O GORDÃO! A plataforma quebrou comigo, caí de bunda, mas valeu cada nhac! Rodada nova, magrinho de novo!`,
  () => `META BATIDA! Virei uma bola, a plataforma não aguentou e eu caí rindo! Bora engordar tudo de novo!`,
  () => `Consegui! Gordão oficial, plataforma quebrada e bunda no chão! Agora recomeça a comilança do zero!`,
];
const RECUSA_SALVE = [
  (n) => `Salve pra ninguém, ${n}. Minha boca tá ocupada mastigando.`,
  (n) => `${n}, eu não mando recado pra ninguém. Quem quiser, que venha pular comigo.`,
  (n) => `Manda você, ${n}. Eu só falo com quem tá aqui e com hambúrguer.`,
];

// ---------------- frases prontas do streamer (fallback sem IA)
const PRONTAS_STREAMER = {
  gigante: [
    'ihhh, {quem} derrubou um hambúrguer gigante nele kkkk',
    'ele devorou sem respirar, família, olha a barriga hahaha',
  ],
  chuva: [
    'chuva de batata frita, {quem}! Ele catando tudo correndo kkkk',
    'ele nem deixou uma batata cair, eu não aguento hahaha',
  ],
  trampolim: [
    'o trampolim jogou ele longe, {quem} kkkk catando lanche no ar',
    'ele voando e comendo ao mesmo tempo, família hahaha',
  ],
  salada: [
    'a salada perseguindo ele, {quem} kkkk ele tropeçou fugindo',
    'ele tem medo de salada, eu não aguento hahaha',
  ],
  combo: [
    'combo família inteiro, {quem}! Ele devorou tudo sozinho kkkk',
    'a plataforma tá rangendo, família, olha isso hahaha',
  ],
  rei: [
    'um Hambúrguer Rei do tamanho dele, {quem}! Ele abraçou o lanche kkkk',
    'ele tá virando uma bola, família, olha a camiseta hahaha',
  ],
  lanche: [
    'caiu lanche do céu pra ele, {quem} kkkk',
    'mais um quilinho pra conta do gordão hahaha',
  ],
  meta: [
    'ELE VIROU O GORDÃO, família! A plataforma quebrou kkkk',
    'caiu de bunda com a barriga cheia, eu não aguento hahaha',
  ],
  chat: [
    '{quem}, boa! Tô de olho no chat e no Ortiz virando uma bola kkkk',
    'Fala, {quem}! Aqui quem responde sou eu, o Ortiz tá ocupado mastigando hahaha',
    '{quem}, anotado! Enquanto isso a plataforma tá rangendo com ele kkkk',
    'Boa, {quem}! O Ortiz ouviu, mas a boca dele tá cheia de hambúrguer hahaha',
    '{quem}, tamo junto! Olha a barriga dele balançando no pulo kkkk',
    'Entendi, {quem}. Agora segura que o gordão vai pular de novo hahaha',
  ],
  chegada: ['chegou gente nova pra ver o gordão, família!', 'ele já tá de olho em quem chegou kkkk'],
  monologo: ['ele resmungando de fome é meu programa favorito kkkk', 'a plataforma rangendo e ele nem aí, família hahaha'],
  geral: [
    'ihhh, a plataforma não aguenta mais ele kkkk',
    'ele tá virando uma bola, {quem} hahaha',
    'olha a barriga dele balançando no pulo kkkk',
  ],
};
// o Ortiz só entra de vez em quando depois da resposta do streamer,
// resmungando de boca cheia sem responder o comentário de novo
const PRONTAS_ORTIZ_APARTE = [
  'Nhac... ouvi isso daqui, mas minha boca tá ocupada.',
  'Nhac nhac. A plataforma rangeu, mas eu continuo pulando.',
  'Mastigando aqui, família. A barriga tá trabalhando.',
  'Nhac. Se for hambúrguer, eu aceito. Se for salada, eu fujo.',
];
function chaveCenaStreamer(cena) {
  const c = String(cena || '').toLowerCase();
  if (CENAS[c]) return c;
  if (/gigante/.test(c)) return 'gigante';
  if (/chuva|batata/.test(c)) return 'chuva';
  if (/trampolim/.test(c)) return 'trampolim';
  if (/salada/.test(c)) return 'salada';
  if (/combo/.test(c)) return 'combo';
  if (/rei/.test(c)) return 'rei';
  if (/lanche/.test(c)) return 'lanche';
  return '';
}
function fraseProntaStreamer(ctx) {
  const lista = PRONTAS_STREAMER[chaveCenaStreamer(ctx.cena)] || PRONTAS_STREAMER[ctx.tipo] || PRONTAS_STREAMER.geral;
  return daPilha('streamer:' + (chaveCenaStreamer(ctx.cena) || ctx.tipo || 'geral'), lista)
    .replaceAll('{quem}', limpaNome(ctx.nome, ctx.quem) || 'você');
}
const pesoTexto = (peso) => {
  if (!peso) return contextoPeso();
  if (typeof peso === 'string') return peso.slice(0, 120);
  return `Peso do menino: ${peso.kg ?? ''} kg (fase ${peso.faseNome || ''}), faltam ${peso.falta ?? ''} kg para virar o Gordão.`;
};
// uma fala do streamer ao contexto real (IA -> frase pronta contextualizada).
// No chat ele é o respondente principal: nomeia a pessoa e responde direto.
// Nas cenas ele só reage, depois do agradecimento do Ortiz.
async function reagirStreamer(ctx) {
  const cena = chaveCenaStreamer(ctx.cena);
  const nome = limpaNome(ctx.nome, ctx.quem);
  const comentario = String(ctx.comentario || '').slice(0, 150);
  if (ctx.tipo === 'chat' && RE_CUIDADO.test(comentario)) {
    const texto = `${nome}, agora falando sério: você importa, viu? Procura alguém de confiança ou liga pro CVV, no 188. É de graça, a qualquer hora. Se cuida.`;
    return { texto, fonte: 'cuidado', rindo: false };
  }
  if (ctx.tipo === 'chat' && RE_SALVE.test(comentario)) {
    const texto = daPilha('streamer:salve', [
      `{quem}, salve pra ninguém não. Fala comigo aqui que eu respondo kkkk`,
      `{quem}, eu não mando recado pra terceiro. Quem quiser, cola na live hahaha`,
      `Aí não, {quem}. Minha conversa é com quem tá no chat agora.`,
    ]).replaceAll('{quem}', nome);
    return { texto, fonte: 'pronta', rindo: /kkk|haha/i.test(texto) };
  }
  const pedido = ctx.tipo === 'chat' ? [
    pesoTexto(ctx.peso),
    `Comentário do chat de ${nome}: "${comentario}"`,
    `Responda DIRETAMENTE a ${nome}, chamando pelo nome, como streamer lendo o chat. Primeiro a resposta de verdade ao que foi perguntado/comentado; depois, se couber, uma zoeira curta com o Ortiz e o peso dele. Até 26 palavras. Não repita estas falas recentes nem o começo delas: ${sessao.recentes.join(' | ') || 'nenhuma'}`,
    RE_FE.test(comentario) ? '(Fala de Deus/fé: responda com respeito e sinceridade, sem piada e sem ironia.)' : '',
    sessao.fila.filter(i => i.tipo === 'comentario').length > 5 ? '(O chat está cheio: responda bem curto, até 15 palavras.)' : '',
  ].filter(Boolean).join('\n') : [
    `Cena acontecendo agora: ${cena ? CENAS[cena].rotulo + ' — ' + DESCRICAO_CENA[cena] : ctx.tipo || 'cena do Ortiz pulando atrás de lanche'}.`,
    ctx.quem || ctx.nome ? `Quem fez acontecer foi ${nome}.` : '',
    ctx.falaMenino ? `O Ortiz acabou de falar: "${String(ctx.falaMenino).slice(0, 200)}".` : '',
    pesoTexto(ctx.peso),
    'Reaja a isso como streamer, curto e natural, zoando o Ortiz, o peso dele e a plataforma. Até 16 palavras.',
  ].filter(Boolean).join('\n');
  let texto = limpaFala(
    await chamaIA(PERSONA_STREAMER, pedido, ctx.tipo === 'chat' ? 90 : 60),
    ctx.tipo === 'chat' ? 26 : 16,
  );
  const fonte = texto ? IA_NOME : 'pronta';
  if (!texto) texto = fraseProntaStreamer(ctx);
  // no chat, a pessoa tem que se reconhecer na resposta
  if (ctx.tipo === 'chat' && nome && !new RegExp(`\\b${nome.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(texto)) {
    texto = `${nome}, ${texto.charAt(0).toLowerCase()}${texto.slice(1)}`;
  }
  return { texto, fonte, rindo: /kkk|haha|rsrs/i.test(texto) };
}
app.post('/streamer/reage', async (req, res) => {
  const ctx = {
    tipo: String(req.body?.tipo || 'cena').slice(0, 30),
    cena: String(req.body?.cena || '').slice(0, 80),
    quem: String(req.body?.quem || '').replace(/^@/, '').slice(0, 40),
    nome: String(req.body?.nome || '').slice(0, 40),
    comentario: String(req.body?.comentario || '').slice(0, 160),
    falaMenino: String(req.body?.falaMenino || req.body?.falaCida || '').slice(0, 240),
    peso: req.body?.peso || req.body?.meta,
  };
  res.json(await reagirStreamer(ctx));
});
// voz do streamer sob demanda: mesma cadeia do jogo (Fish -> Eleven -> Edge);
// 501 só se nenhuma voz sintetizar (aí o cliente usa speechSynthesis)
app.post('/streamer/voz', async (req, res) => {
  const texto = limpaFala(String(req.body?.texto || '').slice(0, 240), 40);
  if (!texto) return res.status(400).json({ ok: false, motivo: 'texto vazio' });
  const { audio } = await gerarAudio(texto, 'streamer');
  const buf = audio && audios.get(audio.split('/').pop())?.buf;
  if (!buf) return res.status(501).json({ ok: false, motivo: 'sem voz configurada; usar speechSynthesis' });
  res.set('Content-Type', 'audio/mpeg');
  res.set('Cache-Control', 'no-store');
  res.send(buf);
});

// ---------------- voz: Fish -> ElevenLabs -> Edge (Microsoft) -> null
function textoPraVoz(t) {
  return String(t || '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '')
    .replace(/\b(k{3,}|(ha){2,}h?|(rs){2,})\b/gi, '')
    .replace(/\.{2,}|…/g, ',').replace(/([!?])[!?]+/g, '$1').replace(/[~*_#"“”]/g, '')
    .replace(/\s{2,}/g, ' ').trim();
}
async function vozFish(texto, quem, feliz) {
  const voz = VOZES[quem].fish;
  if (!FISH_API_KEY || !voz) return null;
  try {
    const r = await fetch('https://api.fish.audio/v1/tts', {
      method: 'POST', signal: AbortSignal.timeout(40000),
      headers: { Authorization: `Bearer ${FISH_API_KEY}`, 'Content-Type': 'application/json', model: FISH_MODEL },
      body: JSON.stringify({ text: (feliz ? '[excited] ' : '') + textoPraVoz(texto), reference_id: voz, format: 'mp3', mp3_bitrate: 64, latency: 'balanced', normalize: true }),
    });
    if (!r.ok) throw new Error('Fish ' + r.status + ' ' + (await r.text()).slice(0, 200));
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 500) throw new Error('áudio vazio');
    return buf;
  } catch (e) { console.log('Erro Fish (' + quem + '):', e.message); sessao.ultimoErro = e.message; return null; }
}
async function vozEleven(texto, quem) {
  const voz = VOZES[quem].eleven;
  if (!ELEVEN_API_KEY || !voz) return null;
  try {
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voz)}?output_format=mp3_44100_64`, {
      method: 'POST', signal: AbortSignal.timeout(40000),
      headers: { 'xi-api-key': ELEVEN_API_KEY, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({ text: textoPraVoz(texto), model_id: ELEVEN_MODEL, language_code: 'pt', voice_settings: { stability: .45, similarity_boost: .8, style: .3 } }),
    });
    if (!r.ok) throw new Error('Eleven ' + r.status + ' ' + (await r.text()).slice(0, 200));
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 500) throw new Error('áudio vazio');
    return buf;
  } catch (e) { console.log('Erro ElevenLabs (' + quem + '):', e.message); sessao.ultimoErro = e.message; return null; }
}
const edges = new Map(); // uma conexão Edge por personagem, reusada
let filaEdge = Promise.resolve(); // serializa: a mesma conexão não toca duas falas juntas
function vozEdge(texto, quem) {
  const run = async () => {
    const cfg = VOZES[quem];
    try {
      let edge = edges.get(quem);
      if (!edge) {
        edge = new MsEdgeTTS();
        await edge.setMetadata(cfg.edge, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
        edges.set(quem, edge);
      }
      const { audioStream } = edge.toStream(textoPraVoz(texto).replace(/[<>&]/g, ' '), { rate: cfg.rate, pitch: cfg.pitch });
      const chunks = [];
      await new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error('timeout')), 30000);
        audioStream.on('data', c => chunks.push(c));
        audioStream.on('close', () => { clearTimeout(timer); res(); });
        audioStream.on('end', () => { clearTimeout(timer); res(); });
        audioStream.on('error', (e) => { clearTimeout(timer); rej(e); });
      });
      const buf = Buffer.concat(chunks);
      if (buf.length < 500) throw new Error('áudio vazio');
      return buf;
    } catch (e) {
      console.log('Erro voz Microsoft (' + quem + '):', e.message);
      try { edges.get(quem)?.close(); } catch { /* já fechada */ }
      edges.delete(quem);
      return null;
    }
  };
  const p = filaEdge.then(run, run);
  filaEdge = p.catch(() => {});
  return p;
}
const cacheVoz = new Map(); // voz das frases prontas repetidas (monólogos), pra não pagar de novo
async function gerarAudio(texto, quem, { feliz = false, guardar = false } = {}) {
  const chave = quem + '|' + texto;
  let buf = guardar ? cacheVoz.get(chave) : null;
  let qual = 'guardado';
  if (!buf) {
    buf = await vozFish(texto, quem, feliz); qual = 'fish';
    if (!buf) { buf = await vozEleven(texto, quem); qual = 'eleven'; }
    if (!buf) { buf = await vozEdge(texto, quem); qual = 'microsoft'; }
    if (buf && guardar) {
      cacheVoz.set(chave, buf);
      if (cacheVoz.size > 300) cacheVoz.delete(cacheVoz.keys().next().value);
    }
  }
  if (!buf) return { audio: null, qual: 'navegador' };
  return { audio: guardaAudio(buf), qual };
}

// ---------------- fila de cenas/falas (sequencial, com trava)
// Cena tem prioridade e fura comentários (entre cenas, FIFO); mas o chat
// não fica esperando várias cenas: depois de 1 cena, o próximo é o
// comentário (o streamer responde logo em seguida).
// Comentário de quem mandou presente há pouco passa na frente dos outros
// comentários; quem foi respondido há menos de 1 min vai pro fim da fila.
const sessao = {
  fila: [], ocupado: false, cenasSeguidas: 0,
  ultimaFala: Date.now(), ultimoTocou: 0, ultimoComentario: 0, ultimaChegada: 0,
  ultimoStreamer: 0, ultimaBoasVindasSocial: 0,
  recentes: [], vistos: new Map(), respondidos: new Map(), presenteRecente: new Map(),
  ultimoErro: '',
};
const chavePessoa = (i) => String(i.arroba || i.nome || '').toLowerCase();
function enfileira(item) {
  item.t = Date.now();
  // chegada/monólogo/boas-vindas: só um esperando de cada tipo
  if (['chegada', 'monologo', 'social'].includes(item.tipo)
    && sessao.fila.some(i => i.tipo === item.tipo)) return;
  sessao.fila.push(item);
  // comentários esperando: no máximo 12 (os mais novos ficam)
  const coms = sessao.fila.filter(i => i.tipo === 'comentario');
  if (coms.length > 12) {
    const fora = new Set(coms.slice(0, coms.length - 12));
    sessao.fila = sessao.fila.filter(i => !fora.has(i));
  }
  processa();
}
function enfileiraAnunciosMeta(anuncios) {
  for (const a of anuncios) enfileira({ tipo: 'meta', ...a });
}
function limpaFila() {
  const agora = Date.now();
  sessao.fila = sessao.fila.filter(i => {
    if (i.tipo === 'comentario') return agora - i.t < 5 * 60e3; // comentário expira em 5 min
    if (['chegada', 'monologo', 'social'].includes(i.tipo)) return agora - i.t < 2 * 60e3;
    return true; // cena e meta nunca expiram: quem mandou é atendido
  });
}
function pegaProximo() {
  limpaFila();
  if (!sessao.fila.length) return null;
  const agora = Date.now();
  const prioritarios = sessao.fila.filter(i => i.tipo === 'cena' || i.tipo === 'meta');
  const comentarios = sessao.fila.filter(i => i.tipo === 'comentario');
  let escolhido = null;
  if (prioritarios.length && !(sessao.cenasSeguidas >= 1 && comentarios.length)) {
    escolhido = prioritarios[0]; // FIFO entre cenas/anúncios de meta
  } else if (comentarios.length) {
    const respondidoHaPouco = (i) => agora - (sessao.respondidos.get(chavePessoa(i)) || 0) < 60e3;
    const mandouPresente = (i) => agora - (sessao.presenteRecente.get(chavePessoa(i)) || 0) < 3 * 60e3;
    escolhido = [...comentarios].sort((a, b) =>
      (respondidoHaPouco(a) - respondidoHaPouco(b))
      || (mandouPresente(b) - mandouPresente(a))
      || (a.t - b.t))[0];
  } else if (prioritarios.length) {
    escolhido = prioritarios[0];
  } else {
    escolhido = sessao.fila.find(i => i.tipo === 'social') || sessao.fila[0];
  }
  sessao.fila = sessao.fila.filter(i => i !== escolhido);
  return escolhido;
}

// espera a tela avisar ('tocou'/'cenaFim'); timeout destrava sozinho
const esperas = new Map();
function espera(id, timeoutMs) {
  if (!id || timeoutMs <= 0 || !io.engine.clientsCount) return Promise.resolve();
  return new Promise((res) => {
    const timer = setTimeout(() => { esperas.delete(id); res(); }, timeoutMs);
    esperas.set(id, () => { clearTimeout(timer); esperas.delete(id); res(); });
  });
}
function resolveEspera(id) { const f = esperas.get(id); if (f) f(); }
const timeoutFala = (texto, audio) =>
  Math.min(32000, Math.max(7000, 5000 + texto.length * (audio ? 105 : 125)));

// emite uma fala e espera ela terminar de tocar na tela que fala
async function falaEespera({ quem, texto, nome = '', arroba = '', foto = '', pergunta = '', presenteImg = null, qtd = 0, rindo = false, feliz = false, guardar = false }) {
  const txt = semPresente(texto).slice(0, 320);
  const { audio, qual } = await gerarAudio(txt, quem, { feliz, guardar });
  const id = randomUUID();
  const tocou = espera(id, timeoutFala(txt, audio));
  sessao.ultimaFala = Date.now();
  io.emit('fala', { id, quem, texto: txt, audio, nome, arroba, foto, pergunta, presenteImg, qtd, rindo: !!rindo });
  console.log('Fala enviada: [' + quem + ']', nome || '-', '|', txt.slice(0, 70), '| voz:', qual);
  await tocou;
  sessao.ultimoTocou = Date.now();
  return txt;
}
// reação do streamer às cenas/monólogos: probabilidade + cooldown curto
// de 10 s para não virar falatório (meta força). Ele sempre fala DEPOIS do
// Ortiz, porque a fila é sequencial — nunca por cima dele.
async function talvezStreamer(ctx, chance, forcar = false) {
  if (!forcar && (Math.random() > chance || Date.now() - sessao.ultimoStreamer < 10000)) return;
  sessao.ultimoStreamer = Date.now();
  const { texto, rindo } = await reagirStreamer(ctx);
  await falaEespera({
    quem: 'streamer', texto, rindo,
    nome: ctx.nome || '', arroba: ctx.arroba || '', foto: ctx.foto || '',
    presenteImg: ctx.presenteImg || null, qtd: ctx.qtd || 0,
  });
}
// resposta DIRETA ao chat: o streamer sempre responde, nomeando a pessoa.
// Cooldown de só 3 s entre o começo de duas falas dele, apenas para não
// atropelar cena/agradecimento — como a fila é sequencial, se houver cena
// tocando ele responde logo depois dela.
async function streamerRespondeChat(it) {
  const esperaMs = sessao.ultimoStreamer + 3000 - Date.now();
  if (esperaMs > 0) await new Promise((r) => setTimeout(r, esperaMs));
  sessao.ultimoStreamer = Date.now();
  const { texto, rindo } = await reagirStreamer({
    tipo: 'chat', quem: it.arroba, nome: it.nome, foto: it.foto, comentario: it.texto,
  });
  await falaEespera({
    quem: 'streamer', texto, rindo,
    nome: it.nome, arroba: it.arroba || '', foto: it.foto || '',
    pergunta: it.texto,
  });
  return texto;
}

// ---------------- textos do menino (IA ou frase pronta)
async function textoCena(it) {
  const n = limpaNome(it.nome, it.arroba);
  const kgTxt = it.kg < 0 ? `tirou ${Math.abs(it.kg)} kg dele` : `somou ${it.kg} kg nele`;
  const pedido = `${contextoPeso()}
Acabou de acontecer esta cena: ${DESCRICAO_CENA[it.cena]}.
Quem fez acontecer foi ${n}${it.qtd > 1 ? ` (caprichou, foram ${it.qtd} de uma vez)` : ''}, e isso ${kgTxt}.
Fale com ${n} pelo nome, de boca cheia: agradeça pelo lanche E/OU reclame/implicante do jeitão esfomeado dele (na salada, reclame do susto). Até 26 palavras. Não diga o que ${n} mandou, nem nome de presente, e não peça nada. Não repita estas falas recentes: ${sessao.recentes.join(' | ') || 'nenhuma'}`;
  return limpaFala(await chamaIA(PERSONA_MENINO, pedido, 90), 26)
    || daPilha('cena:' + it.cena, PRONTAS_CENA[it.cena] || PRONTAS_CENA.lanche)(n);
}
async function textoMeta(it) {
  const pedido = `O menino acabou de bater a meta: virou o Gordão com ${PESO_META} kg, a plataforma quebrou com o peso dele, ele caiu de bunda numa nuvem de poeira e a rodada recomeçou magrinho com ${PESO_INICIAL} kg. ${it.nome ? `Quem ajudou a fechar foi ${limpaNome(it.nome, it.arroba)}.` : ''} ${contextoPeso()}
Anuncie a conquista pra live, de boca cheia e emocionado do seu jeito, e já avise que a comilança recomeça do zero. Até 26 palavras, sem pedir nada e sem nome de presente.`;
  return limpaFala(await chamaIA(PERSONA_MENINO, pedido, 90), 26)
    || daPilha('prontaMeta', PRONTAS_META)();
}
function anotaResposta(it, txt) {
  sessao.respondidos.set(chavePessoa(it), Date.now());
  if (sessao.respondidos.size > 500) sessao.respondidos.clear();
  sessao.recentes.push(txt.slice(0, 90));
  if (sessao.recentes.length > 5) sessao.recentes.shift();
}

async function processaItem(it) {
  if (it.tipo === 'cena') {
    sessao.cenasSeguidas++;
    const id = randomUUID();
    const fim = espera(id, 16000); // animação da cena; timeout de 16 s destrava
    io.emit('cena', {
      id, cena: it.cena, nome: it.nome, arroba: it.arroba || '', foto: it.foto || '',
      presenteImg: it.presenteImg || null, qtd: it.qtd || 1, kg: it.kg || 0,
      peso: pesoPublico(),
    });
    console.log('Cena:', it.cena, '|', it.nome, 'x' + (it.qtd || 1), '|', it.kg, 'kg');
    await fim;
    const txt = await textoCena(it);
    anotaResposta(it, txt);
    await falaEespera({
      quem: 'menino', texto: txt, nome: it.nome, arroba: it.arroba || '', foto: it.foto || '',
      presenteImg: it.presenteImg || null, qtd: it.qtd || 1,
      feliz: it.cena === 'rei' || it.cena === 'combo',
    });
    await talvezStreamer(
      { tipo: 'cena', cena: it.cena, quem: it.arroba, nome: it.nome, foto: it.foto, falaMenino: txt, presenteImg: it.presenteImg, qtd: it.qtd },
      .65,
    );
    return;
  }
  if (it.tipo === 'meta') {
    const txt = await textoMeta(it);
    await falaEespera({
      quem: 'menino', texto: txt, feliz: true,
      nome: it.nome || '', arroba: it.arroba || '', foto: it.foto || '',
    });
    await talvezStreamer(
      { tipo: 'meta', quem: it.arroba, nome: it.nome, foto: it.foto, falaMenino: txt },
      1, true, // meta batida: o streamer sempre comemora junto
    );
    return;
  }
  if (it.tipo === 'comentario') {
    sessao.cenasSeguidas = 0;
    // quem responde o chat é o streamer, direto e nomeando a pessoa;
    // o Ortiz não responde o mesmo comentário (sem duplicar)
    const txt = await streamerRespondeChat(it);
    anotaResposta(it, txt);
    // de vez em quando o Ortiz só resmunga de boca cheia depois, sem
    // competir nem responder de novo — e nunca em comentário delicado
    if (!RE_CUIDADO.test(it.texto) && Math.random() < .15) {
      await falaEespera({
        quem: 'menino', texto: daPilha('ortizAparte', PRONTAS_ORTIZ_APARTE),
        nome: it.nome, arroba: it.arroba || '', foto: it.foto || '',
      });
    }
    return;
  }
  if (it.tipo === 'chegada') {
    const txt = daPilha('chegada', PRONTAS_CHEGADA)(limpaNome(it.nome, it.arroba));
    await falaEespera({ quem: 'menino', texto: txt, nome: it.nome, arroba: it.arroba || '', foto: it.foto || '' });
    await talvezStreamer({ tipo: 'chegada', quem: it.arroba, nome: it.nome, foto: it.foto, falaMenino: txt }, .25);
    return;
  }
  if (it.tipo === 'social') {
    const lista = PRONTAS_SOCIAL[it.socialTipo] || PRONTAS_SOCIAL.follow;
    const txt = daPilha('social:' + it.socialTipo, lista)(limpaNome(it.nome, it.arroba));
    await falaEespera({ quem: 'menino', texto: txt, nome: it.nome, arroba: it.arroba || '', foto: it.foto || '' });
    return;
  }
  if (it.tipo === 'monologo') {
    const txt = daPilha('monologo', PRONTAS_MONOLOGO);
    await falaEespera({ quem: 'menino', texto: txt, guardar: true });
    await talvezStreamer({ tipo: 'monologo', falaMenino: txt }, .30);
  }
}
async function processa() {
  if (sessao.ocupado) return;
  sessao.ocupado = true;
  try {
    let it;
    while ((it = pegaProximo())) {
      try { await processaItem(it); }
      catch (e) { console.log('Erro processando', it.tipo + ':', e.message); }
    }
    sessao.cenasSeguidas = 0;
  } finally {
    sessao.ocupado = false;
  }
  if (sessao.fila.length) processa(); // chegou item bem na hora de esvaziar
}
// resmunga sozinha quando o chat fica quieto (frases prontas: não gasta IA)
setInterval(() => {
  if (!MONOLOGO_SEG || !io.engine.clientsCount) return;
  if (![...io.sockets.sockets.values()].some(x => x.data.iniciou)) return;
  if (sessao.ocupado || sessao.fila.length) return;
  if (Date.now() - (sessao.ultimoComentario || 0) < 15000) return;
  if (Date.now() - Math.max(sessao.ultimaFala, sessao.ultimoTocou || 0) < MONOLOGO_SEG * 1000) return;
  sessao.ultimaFala = Date.now();
  enfileira({ tipo: 'monologo', nome: '', texto: '' });
}, 5000);

// presente (real ou de teste): soma os kg na hora, enfileira a cena e,
// depois dela, o anúncio de meta se o Gordão foi batido. Presentes iguais
// da mesma pessoa ainda esperando viram uma cena só (qtd/kg somam).
function recebePresente({ cena, kg, nome, arroba = '', foto = '', presenteImg = null, qtd = 1 }) {
  sessao.presenteRecente.set(String(arroba || nome).toLowerCase(), Date.now());
  if (sessao.presenteRecente.size > 1000) sessao.presenteRecente.clear();
  const anuncios = somarKg(kg, { nome, arroba, foto });
  const ja = sessao.fila.find(i => i.tipo === 'cena' && i.cena === cena && chavePessoa(i) === String(arroba || nome).toLowerCase());
  if (ja) { ja.qtd += qtd; ja.kg += kg; }
  else enfileira({ tipo: 'cena', cena, nome, arroba, foto, presenteImg, qtd, kg });
  enfileiraAnunciosMeta(anuncios);
}

// ---------------- filtros do chat
function comentarioOk(nome, texto) {
  if (!texto || texto.length < 2) return false;
  if (/https?:|www\./i.test(texto)) return false;
  if (!/[a-zà-ú0-9]/i.test(texto)) return false; // só emoji
  const limpo = texto.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/(.)\1+/g, '$1').trim();
  const agora = Date.now();
  const minhas = (sessao.vistos.get(nome) || []).filter(x => agora - x.t < 180000);
  if (minhas.some(x => x.f === limpo)) return false; // a mesma pessoa repetindo a mesma coisa (3 min)
  minhas.push({ f: limpo, t: agora });
  sessao.vistos.set(nome, minhas.slice(-20));
  if (sessao.vistos.size > 2000) sessao.vistos.clear();
  return true;
}
function fotoDe(u) {
  const url = u?.profilePicture?.url?.[0] || u?.profilePicture?.urls?.[0] || u?.avatarThumb?.urlList?.[0]
    || u?.avatarThumb?.url?.[0] || u?.avatarMedium?.urlList?.[0] || u?.avatarLarge?.urlList?.[0]
    || u?.profilePictureUrl || '';
  return url ? '/foto?u=' + encodeURIComponent(url) : '';
}
function nomeDe(d) {
  const u = d.user || {};
  return u.nickname || u.displayId || u.uniqueId || d.nickname || d.uniqueId || '';
}
const arrobaDe = (d) => d.user?.uniqueId || d.uniqueId || '';
const vistosTT = new Map();
function repetido(d, tipo) {
  const u = d.user?.userId || d.user?.uniqueId || '';
  const id = d.common?.msgId && String(d.common.msgId) !== '0' ? tipo + ':' + d.common.msgId : null;
  const chave2 = tipo === 'gift'
    ? 'gift:' + u + ':' + (d.giftId || '') + ':' + (d.groupId || d.logId || '') + ':' + (d.repeatCount || 1)
    : null;
  const agora = Date.now();
  if ((id && vistosTT.has(id)) || (chave2 && d.groupId && String(d.groupId) !== '0' && vistosTT.has(chave2))) return true;
  if (id) vistosTT.set(id, agora);
  if (chave2) vistosTT.set(chave2, agora);
  if (vistosTT.size > 2000) for (const [k, t] of vistosTT) if (agora - t > 120e3) vistosTT.delete(k);
  return false;
}

// ---------------- TikTok
let live = null, liveUser = '', conectadoLive = false, conectandoUser = '';
let ultimoEvento = Date.now(), reconTimer = null, retryTimer = null, conexGen = 0;
let semInfoSala = false, semSinalDesdeConexao = true, pacoteInicialAte = Infinity;
const estadoLive = () => ({ conectado: conectadoLive, usuario: liveUser });
function emitEstado() { io.emit('estado', { peso: pesoPublico(),
  kg: pesoEstado.kg,
  fase: FASES_PESO[faseDoPeso(pesoEstado.kg)].nome, live: estadoLive() }); }
function reconectar(motivo, espera = 15000) {
  if (reconTimer) return;
  const u = liveUser;
  if (!u) return;
  conectadoLive = false;
  console.log('Reconectando na live (' + motivo + ') em', espera / 1000, 's');
  io.emit('status', { texto: 'Procurando a live de novo…', ok: false });
  emitEstado();
  reconTimer = setTimeout(() => {
    reconTimer = null; conexGen++; conectandoUser = '';
    try { live?.disconnect(); } catch { /* já caiu */ }
    live = null; liveUser = ''; ultimoEvento = Date.now();
    conectar(u);
  }, espera);
}
// se logo depois de conectar não chega NADA, é sala velha: tenta de novo
setInterval(() => {
  if (!live || !liveUser || conectandoUser || reconTimer || !io.engine.clientsCount) return;
  const parado = Date.now() - ultimoEvento;
  if (semSinalDesdeConexao && parado > 60e3) reconectar('1 min sem nenhum sinal desde que conectou (sala antiga?)', 1000);
  else if (parado > 180e3) reconectar('3 min sem sinal da live', 1000);
}, 15000);
// ao conectar, o TikTok manda de novo um pacote de comentários/presentes
// antigos (às vezes da live passada): ignora os primeiros segundos e
// qualquer evento com carimbo velho
function eventoVelho(d) {
  if (Date.now() < pacoteInicialAte) return true;
  let ct = Number(d?.common?.createTime || d?.createTime || d?.common?.clientSendTime || 0);
  if (ct && ct < 1e12) ct *= 1000;
  return !!ct && Date.now() - ct > 60e3;
}
// curtidas chegam em enxurrada: junta e emite 'social' no máximo a cada 1,5 s
let likeBuffer = { qtd: 0, nome: '', arroba: '', foto: '', timer: null };
function registraLike(d) {
  likeBuffer.qtd += Math.max(1, Number(d.likeCount || d.count || 1));
  likeBuffer.nome = nomeDe(d);
  likeBuffer.arroba = arrobaDe(d);
  likeBuffer.foto = fotoDe(d.user);
  if (likeBuffer.timer) return;
  likeBuffer.timer = setTimeout(() => {
    const { qtd, nome, arroba, foto } = likeBuffer;
    likeBuffer = { qtd: 0, nome: '', arroba: '', foto: '', timer: null };
    io.emit('social', { tipo: 'like', nome, arroba, foto, qtd });
  }, 1500);
}
function trataSocial(tipo, d) {
  if (eventoVelho(d) || repetido(d, 'social:' + tipo)) return;
  const nome = nomeDe(d), arroba = arrobaDe(d), foto = fotoDe(d.user);
  io.emit('social', { tipo, nome, arroba, foto, qtd: 1 });
  // de vez em quando (no máximo a cada 90 s) vira fala curta de boas-vindas
  if (Date.now() - sessao.ultimaBoasVindasSocial < 90000 || !nome) return;
  sessao.ultimaBoasVindasSocial = Date.now();
  enfileira({ tipo: 'social', socialTipo: tipo, nome, arroba, foto, texto: '' });
}
async function conectar(usuario) {
  if (!usuario) return;
  if (live && conectadoLive && liveUser === usuario && Date.now() - ultimoEvento < 90e3) return;
  if (conectandoUser === usuario) return;
  clearTimeout(retryTimer); retryTimer = null;
  const gen = ++conexGen;
  try { live?.disconnect(); } catch { /* conexão anterior já morta */ }
  liveUser = usuario; conectandoUser = usuario; conectadoLive = false;
  const opts = { processInitialData: false, fetchRoomInfoOnConnect: !semInfoSala };
  if (EULER_API_KEY) opts.signApiKey = EULER_API_KEY;
  live = new TikTokLiveConnection(usuario, opts);
  const esta = live;
  const sinal = () => {
    if (live !== esta || Date.now() < pacoteInicialAte) return;
    ultimoEvento = Date.now();
    semSinalDesdeConexao = false;
  };
  for (const ev of [WebcastEvent.CHAT, WebcastEvent.GIFT, WebcastEvent.MEMBER, WebcastEvent.LIKE,
    WebcastEvent.ROOM_USER, WebcastEvent.FOLLOW, WebcastEvent.SHARE, WebcastEvent.SOCIAL]) {
    if (ev) live.on(ev, sinal);
  }
  live.on(WebcastEvent.CHAT, (d) => {
    if (live !== esta || eventoVelho(d) || repetido(d, 'chat')) return;
    const nome = nomeDe(d), texto = String(d.content ?? d.comment ?? '').trim();
    console.log('Comentário:', nome, '→', texto);
    if (!comentarioOk(nome, texto)) return;
    const arroba = arrobaDe(d);
    const esperando = sessao.fila.filter(i => i.tipo === 'comentario'
      && chavePessoa(i) === String(arroba || nome).toLowerCase()).length;
    if (esperando >= 2) return; // no máximo 2 comentários esperando por pessoa
    sessao.ultimoComentario = Date.now();
    enfileira({ tipo: 'comentario', nome, arroba, foto: fotoDe(d.user), texto: texto.slice(0, 150) });
  });
  live.on(WebcastEvent.GIFT, (d) => {
    if (live !== esta || eventoVelho(d)) return;
    const tipoP = d.giftType ?? d.giftDetails?.giftType ?? d.gift?.type;
    if (tipoP === 1 && !d.repeatEnd) return; // sequência (streak) ainda em andamento
    if (repetido(d, 'gift')) return;
    const nome = nomeDe(d), arroba = arrobaDe(d);
    const giftName = d.giftDetails?.giftName || d.gift?.name || d.extendedGiftInfo?.name || 'agrado';
    const gImg = d.giftDetails?.giftImage?.url?.[0] || d.giftDetails?.giftImage?.urlList?.[0]
      || d.gift?.image?.url_list?.[0] || d.gift?.image?.urlList?.[0] || d.giftPictureUrl || '';
    const qtd = Math.max(1, Number(d.repeatCount || d.comboCount || 1));
    const moedas = Number(d.gift?.diamondCount || d.giftDetails?.diamondCount || d.extendedGiftInfo?.diamond_count || 0);
    const cena = cenaDoPresente(giftName);
    const kg = kgDoPresente(giftName, moedas, qtd);
    console.log('Presente:', nome, '→', giftName, 'x' + qtd, '| cena', cena, '|', kg, 'kg');
    recebePresente({
      cena, kg, nome, arroba, foto: fotoDe(d.user),
      presenteImg: gImg ? '/foto?u=' + encodeURIComponent(gImg) : null, qtd,
    });
  });
  live.on(WebcastEvent.MEMBER, (d) => {
    if (live !== esta || eventoVelho(d)) return;
    // chegada só de vez em quando (90 s) e só com a fila vazia
    if (Date.now() - sessao.ultimaChegada < 90000 || sessao.fila.length || sessao.ocupado) return;
    const nome = nomeDe(d);
    if (!nome) return;
    sessao.ultimaChegada = Date.now();
    enfileira({ tipo: 'chegada', nome, arroba: arrobaDe(d), foto: fotoDe(d.user), texto: '' });
  });
  if (WebcastEvent.LIKE) live.on(WebcastEvent.LIKE, (d) => { if (live === esta && !eventoVelho(d)) registraLike(d); });
  if (WebcastEvent.FOLLOW) live.on(WebcastEvent.FOLLOW, (d) => { if (live === esta) trataSocial('follow', d); });
  if (WebcastEvent.SHARE) live.on(WebcastEvent.SHARE, (d) => { if (live === esta) trataSocial('share', d); });
  if (WebcastEvent.SOCIAL) live.on(WebcastEvent.SOCIAL, (d) => {
    if (live !== esta) return;
    const tipo = String(d.displayType || d.action || d.socialType || '').toLowerCase();
    if (tipo.includes('share')) trataSocial('share', d);
    else if (tipo.includes('follow')) trataSocial('follow', d);
  });
  live.on(WebcastEvent.STREAM_END, () => {
    if (live !== esta) return;
    console.log('A live terminou');
    reconectar('a live terminou', 20000);
  });
  live.on(ControlEvent.DISCONNECTED, () => {
    if (live !== esta) return;
    console.log('Desconectado da live');
    reconectar('conexão caiu', 20000);
  });
  pacoteInicialAte = Infinity;
  io.emit('status', { texto: `Conectando na live de @${usuario}…`, ok: false });
  try {
    const st = await Promise.race([
      live.connect(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('demorou demais para conectar (40 s)')), 40000)),
    ]);
    if (gen !== conexGen) { try { esta.disconnect(); } catch { /* substituída */ } return; }
    conectandoUser = '';
    conectadoLive = true;
    pacoteInicialAte = Date.now() + 4000; // os primeiros segundos são o pacote antigo
    semSinalDesdeConexao = true;
    ultimoEvento = Date.now();
    io.emit('status', { texto: `Conectado na live de @${usuario}`, ok: true });
    emitEstado();
    console.log('Conectado na live', usuario, st?.roomId);
  } catch (e) {
    if (gen !== conexGen) return;
    conectandoUser = '';
    conectadoLive = false;
    try { esta.disconnect(); } catch { /* já caiu */ }
    console.log('Erro ao conectar:', e.message);
    if (/online|offline/i.test(e.message)) console.log('A live de @' + usuario + ' ainda não está no ar (ou é uma live antiga). Tentando de novo...');
    else if (!semInfoSala && /room ?info|roominfo|fetchRoomInfo/i.test(e.message)) { semInfoSala = true; console.log('Sem informação da sala: conectando sem conferir'); }
    sessao.ultimoErro = new Date().toISOString().slice(11, 19) + ' ' + e.message;
    io.emit('status', { texto: `Não consegui conectar em @${usuario} (a live está aberta?). Tentando de novo em 30 s…`, ok: false });
    emitEstado();
    live = null; // liveUser fica: é o usuário que estamos tentando alcançar
    retryTimer = setTimeout(() => { retryTimer = null; conectar(usuario); }, 30000);
  }
}

// ---------------- telas do jogo
// só UMA tela fala em voz alta (a do OBS/LIVE Studio); as outras ficam mudas,
// para não sair eco na live. A tela de verdade ganha da tela de teste.
let telaVoz = null;
function defineVoz(id) {
  telaVoz = id;
  for (const [sid, so] of io.sockets.sockets) so.emit('papel', { voz: sid === telaVoz });
}
// foto de mentirinha para os testes (bolinha colorida com a inicial)
const fotoTeste = (n) => {
  const cores = ['#f97316', '#0ea5e9', '#a855f7', '#22c55e', '#ef4444'];
  const c = cores[[...n].reduce((a, ch) => a + ch.charCodeAt(0), 0) % cores.length];
  return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="32" fill="${c}"/><text x="32" y="43" font-size="32" font-family="Arial" font-weight="bold" fill="#fff" text-anchor="middle">${n[0].toUpperCase()}</text></svg>`);
};
const COMENTARIOS_TESTE = [
  'Menino, quantos quilos você tá?',
  'boa noite Menino Lanche, tudo bem?',
  'qual é seu hambúrguer favorito?',
  'falta quanto pra virar o gordão?',
  'Menino, você gosta de salada?',
];
let testeK = 0;
io.on('connection', (s) => {
  s.emit('estado', { peso: pesoPublico(),
  kg: pesoEstado.kg,
  fase: FASES_PESO[faseDoPeso(pesoEstado.kg)].nome, live: estadoLive() });
  s.emit('papel', { voz: s.id === telaVoz });
  s.on('disconnect', () => {
    if (telaVoz !== s.id) return;
    const outra = [...io.sockets.sockets.values()].find(x => x.id !== s.id && x.data.iniciou && !x.data.teste)
      || [...io.sockets.sockets.values()].find(x => x.id !== s.id && x.data.iniciou);
    defineVoz(outra ? outra.id : null);
  });
  s.on('iniciar', ({ usuario, teste, voz } = {}) => {
    s.data.iniciou = true;
    s.data.teste = !!teste;
    // `voz` pode ser booleano (quer ser a tela que fala) ou o id de uma voz
    // Fish (padrão antigo): id comprido vira a voz do menino nesta sessão
    if (typeof voz === 'string' && /^[a-z0-9-]{20,}$/i.test(voz.trim())) VOZES.menino.fish = voz.trim();
    const querVoz = voz !== false;
    const atual = telaVoz && io.sockets.sockets.get(telaVoz);
    if (querVoz && (!teste || !atual || atual.data.teste)) defineVoz(s.id);
    else s.emit('papel', { voz: s.id === telaVoz });
    s.emit('estado', { peso: pesoPublico(),
  kg: pesoEstado.kg,
  fase: FASES_PESO[faseDoPeso(pesoEstado.kg)].nome, live: estadoLive() });
    s.emit('status', {
      texto: `Voz do menino: ${vozPrincipal('menino')} · Voz do streamer: ${vozPrincipal('streamer')} · IA: ${IA_NOME}`,
      ok: true,
    });
    sessao.ultimaFala = Date.now();
    const user = String(usuario || '').replace(/^@/, '').trim();
    if (!teste && user) conectar(user);
    else if (!teste && TIKTOK_USERNAME) conectar(TIKTOK_USERNAME); // env: conecta quando houver tela
  });
  // a tela que fala avisa que a fala/cena terminou (destrava a fila)
  const idDe = (p) => (typeof p === 'string' ? p : p?.id);
  s.on('tocou', (p) => {
    if (telaVoz && s.id !== telaVoz) return;
    sessao.ultimoTocou = Date.now();
    resolveEspera(idDe(p));
  });
  s.on('cenaFim', (p) => {
    if (telaVoz && s.id !== telaVoz) return;
    resolveEspera(idDe(p));
  });
  // lanche colhido pelo piloto: só a tela que fala conta, no máximo
  // 0,5 kg por vez e 1 a cada 800 ms (o peso continua no servidor)
  s.on('comeu', (p) => {
    if (!s.data.iniciou || (telaVoz && s.id !== telaVoz)) return;
    const agora = Date.now();
    if (agora - (s.data.ultimoComeu || 0) < 800) return;
    s.data.ultimoComeu = agora;
    const kg = Math.min(0.5, Math.max(0, Number(p?.kg) || 0));
    if (kg > 0) enfileiraAnunciosMeta(somarKg(kg));
  });
  // testes: só da tela de teste e sem live ativa, para nada vazar pra live
  const podeTestar = () => s.data.teste && !conectadoLive;
  s.on('testeCena', (p) => {
    if (!podeTestar()) return;
    const cena = typeof p === 'string' ? p : p?.cena;
    if (!CENAS[cena]) return;
    recebePresente({
      cena, kg: CENAS[cena].kg, nome: 'Amigo Teste', arroba: 'teste',
      foto: fotoTeste('Amigo Teste'), presenteImg: null, qtd: 1,
    });
  });
  s.on('testeComentario', (p) => {
    if (!podeTestar()) return;
    const texto = String((typeof p === 'string' ? p : p?.texto) || COMENTARIOS_TESTE[testeK++ % COMENTARIOS_TESTE.length]).slice(0, 150);
    sessao.ultimoComentario = Date.now();
    enfileira({ tipo: 'comentario', nome: 'Amigo Teste', arroba: 'teste', foto: fotoTeste('Amigo Teste'), texto });
  });
  const testePeso = (p) => {
    if (!podeTestar()) return;
    const kg = Math.max(-200, Math.min(200, Math.round(Number(p?.kg ?? p?.pontos ?? p) || 0)));
    enfileiraAnunciosMeta(somarKg(kg, { nome: 'Amigo Teste', arroba: 'teste', foto: fotoTeste('Amigo Teste') }));
  };
  s.on('testePeso', testePeso);
  s.on('testeMeta', testePeso); // alias antigo
  const testeReset = () => { if (podeTestar()) resetPeso(); };
  s.on('testeResetPeso', testeReset);
  s.on('testeResetMeta', testeReset); // alias antigo
});

http.listen(PORT, () => console.log('Menino Lanche no ar na porta', PORT,
  '| IA:', IA_NOME, '| voz menino:', vozPrincipal('menino'), '| voz streamer:', vozPrincipal('streamer'),
  TIKTOK_USERNAME ? '| live do env: @' + TIKTOK_USERNAME : ''));
