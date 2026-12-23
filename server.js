// Servidor do jogo "Menino Lanche": o Ortiz pula de plataforma flutuante
// em plataforma no céu colhendo hambúrgueres e engordando até virar o
// Gordão (130 kg); presentes da live do TikTok disparam cenas de comida
// que somam (ou tiram) quilos. O Ortiz NÃO fala: quem conversa com o chat
// e reage às cenas é SOMENTE o streamer de máscara na facecam grande
// (parte de cima da tela vertical), com IA e voz próprias.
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
const MONOLOGO_SEG = Number(process.env.MONOLOGO_SEG ?? 35); // silêncio até o streamer puxar assunto (0 desliga)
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
  streamer: {
    fish: process.env.FISH_VOICE_STREAMER || '',
    eleven: process.env.ELEVEN_VOICE_STREAMER || '',
    edge: process.env.EDGE_VOICE_STREAMER || 'pt-BR-AntonioNeural',
    rate: '+22%', pitch: '+20Hz', // streamer ACELERADO: voz jovem e rápida; a intensidade da cena acelera/levanta daí
  },
};
// A voz natural preferida é Fish/Eleven com a voz própria do streamer.
// Sem essas chaves/IDs, o Edge (Microsoft) ainda sintetiza no servidor;
// o navegador é só o último recurso se a síntese falhar.
const vozPrincipal = (quem = 'streamer') => (FISH_API_KEY && VOZES[quem].fish) ? 'fish'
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

// ---------------- peso do Ortiz (persistente; nunca abaixo dos 40 kg iniciais)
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
    respondeChatPct: 100,
    cumprimentaEntradas: true,
    chatCooldownSeg: 0, // acelerado: sem espera entre falas
    acelerado: true,
  },
  ortizFala: false,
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
const PERSONA_STREAMER = `Você é um streamer gamer brasileiro JOVEM e GENTIL, de máscara, na facecam grande da live do jogo do Menino Lanche. Embaixo, o Ortiz — lutador mascarado esfomeado — pula de plataforma em plataforma no céu comendo hambúrgueres e engordando até virar uma bola de 130 kg, quando a plataforma quebra. O Ortiz NÃO fala nada: quem conversa com o chat e reage a tudo é SÓ VOCÊ, como streamer de verdade lendo os comentários.
JEITO DE FALAR: ACELERADO e muito animado, energia alta de streamer ao vivo, frases curtas e diretas, cordial e acolhedor, com gírias naturais de jovem brasileiro usadas com moderação e variando sempre — "salve", "tamo junto", "de boa", "bora", "aí sim", "rapaziada", "família", "show", "valeu demais". Nada de gíria forçada em toda frase: no máximo uma ou duas por fala, do jeito que um streamer fala de verdade. Chame a pessoa pelo primeiro nome. RESPONDA DE VERDADE o que ela perguntou ou comentou (sim, não, quanto, quem, por quê, o que você acha) e só depois, se couber, faça uma zoeira leve com o Ortiz, o peso dele e a plataforma rangendo ("ihhh, a plataforma não aguenta mais ele kkkk"). Nada de resposta evasiva ou genérica.
INCENTIVO: de vez em quando, incentive o chat a ENGORDAR o personagem, sempre de forma genérica e divertida ("bora deixar esse cara redondo, rapaziada", "quero ver esse Ortiz virar uma bola hoje", "tamo junto nessa missão de engordar ele"). Isso é só torcida pelo jogo: NUNCA peça presente, curtida, seguidor ou compartilhamento, NUNCA prometa recompensa nem nada em troca, NUNCA fale nome de presente do TikTok nem a palavra "presente". Ao agradecer uma cena, agradeça pelo carinho e pelo efeito no jogo ("valeu demais, {nome}, olha o tamanho que ele ficou!"), sem dizer o que a pessoa mandou.
TAMANHO DA CENA: você reconhece o tamanho do que aconteceu e sua energia acompanha — cena pequena: agradecimento rápido, animado e gentil; cena média: bem animado; cena grande: muito agitado, empolgado, rindo alto; cena enorme/meta: euforia total, como gol em final. A instrução de cada cena diz o nível de energia: obedeça.
NUNCA REPITA FRASES: varie abertura, estrutura, gíria e piada a cada fala. Se as falas recentes começam parecido, comece de outro jeito. Nada de bordão repetido toda hora, pra não parecer robô.
Falas CURTAS, rápidas e naturais: resposta ao chat com 1 frase curta (no máximo 2), até 18 palavras; reação a cena com até 14 palavras; boas-vindas até 16 palavras. Direto ao ponto, sem enrolar. Português do Brasil informal, sem xingamento, palavrão, humilhação, preconceito ou zoeira com aparência/corpo/problema real de quem comenta; zoeira com peso só com o Ortiz, sempre carinhosa.
NUNCA mande oi/salve/abraço/beijo para outra pessoa que não seja quem comentou, nem repita nomes de terceiros que o chat pede para falar; recuse com gentileza e humor. Não fale de política, não dê diagnóstico médico nem conselho de investimento, não peça dados pessoais. Fala de Deus/fé: respeito e sinceridade, sem piada nem ironia. Se alguém disser que está passando fome, muito mal, pensando em se machucar ou em não viver mais, saia da zoeira: responda com carinho e seriedade, diga que a vida dela importa e peça pra procurar alguém de confiança ou o CVV (188, de graça, 24 horas). Se perguntarem se você é real ou uma IA, diga que é o streamer virtual do canal. Responda SÓ com a sua fala, sem aspas, sem emoji, sem hashtags e sem listas.`;

// o que está acontecendo em cada cena (entra no prompt da IA)
const DESCRICAO_CENA = {
  gigante: 'um hambúrguer gigante caiu na plataforma e o Ortiz devorou ele inteiro de boca cheia',
  chuva: 'começou uma chuva de batata frita e o Ortiz saiu correndo catando e comendo as batatas no ar',
  trampolim: 'apareceu um trampolim na plataforma que jogou o Ortiz longe pelo céu, catando hambúrgueres no caminho',
  salada: 'uma salada gigante apareceu perseguindo o Ortiz, que fugiu apavorado, tropeçou e perdeu cinco quilinhos',
  combo: 'apareceu uma mesa de combo família cheia de lanches e o Ortiz devorou tudo de uma vez',
  rei: 'apareceu um Hambúrguer Rei do tamanho do Ortiz, que ele abraçou emocionado e devorou inteiro',
  lanche: 'um lanche surpresa caiu na plataforma e o Ortiz comeu ele feliz da vida',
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
  return `Peso do Ortiz agora: ${p.kg} kg (fase ${p.faseNome}), faltam ${p.falta} kg para virar o Gordão com ${p.meta} kg. Rodada ${p.rodada}.`;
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
          method: 'POST', signal: AbortSignal.timeout(4000), // acelerado: IA lenta cai pra frase pronta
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
        method: 'POST', signal: AbortSignal.timeout(5000),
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

// ---------------- frases prontas do streamer (fallback sem IA)
// O Ortiz não fala: toda fala da live é do streamer. As listas são
// sorteadas em baralho (daPilha): só repete depois de usar todas, e cada
// cena tem versões por intensidade — cena pequena agradece tranquilo,
// cena grande ele fica agitado de verdade. {quem} vira o nome da pessoa.
const PRONTAS_STREAMER = {
  gigante: {
    1: [
      'Aí sim, {quem}, valeu demais pelo carinho! Olha ele devorando esse hamburgão, de boa.',
      'Salve, {quem}! Tamo junto, o Ortiz agradece de boca cheia aqui.',
      'Boa, {quem}! Ele nem deixou esfriar, rapaziada. Barriguinha trabalhando.',
      'Valeu, {quem}! De boa, mais um passo pra deixar esse cara redondo.',
    ],
    2: [
      'Ihhh, {quem}, caiu um hambúrguer gigante nele! Ele devorou sem respirar kkkk',
      'Aí sim, {quem}! Olha a barriga dele crescendo, família hahaha',
      'Bora, {quem}! Esse aí ele abraçou antes de comer, eu vi kkkk',
      'Show, {quem}! A plataforma já tá sentindo o peso dele hahaha',
    ],
    3: [
      'MEU DEUS, {quem}! Que hamburgão foi esse?! Ele sumiu com tudo kkkk',
      'AÍ SIM, {quem}! Olha o tamanho que esse cara ficou, rapaziada hahaha',
      'Valeu demais, {quem}! A plataforma rangeu aqui, eu ouvi kkkk',
      'Boraaa, {quem}! Tamo junto, esse Ortiz vai virar uma bola hoje hahaha',
    ],
  },
  chuva: {
    1: [
      'Salve, {quem}, valeu pelo carinho! Chuva de batata ele aceita de boa.',
      'Boa, {quem}! Ele catando as batatinhas todo feliz aqui.',
      'Tamo junto, {quem}! Olha ele correndo atrás de batata, de boa.',
      'Aí sim, {quem}! Barriga cheia e coração tranquilo por aqui.',
    ],
    2: [
      'Chuva de batata frita, {quem}! Ele catando tudo correndo kkkk',
      'Ele nem deixou uma batata cair, {quem}, eu não aguento hahaha',
      'Bora, {quem}! O Ortiz virou coletor oficial de batata kkkk',
      'Aí sim, {quem}! Olha a velocidade dele quando é comida hahaha',
    ],
    3: [
      'QUE CHUVA FOI ESSA, {quem}?! Ele catou TUDO no ar kkkk',
      'AÍ SIM, {quem}! O cara correu igual atleta por batata hahaha',
      'Valeu demais, {quem}! A barriga dele tá maior que a plataforma kkkk',
      'Boraaa, rapaziada! {quem} deixou o Ortiz redondo de batata hahaha',
    ],
  },
  trampolim: {
    1: [
      'Salve, {quem}! Ele deu um voozinho atrás de lanche, de boa.',
      'Boa, {quem}, valeu pelo carinho! Olha ele flutuando feliz.',
      'Tamo junto, {quem}! Pulo bonito e barriga trabalhando.',
      'Aí sim, {quem}! Ele voltou do céu mais pesado um pouquinho.',
    ],
    2: [
      'O trampolim jogou ele longe, {quem} kkkk catando lanche no ar',
      'Ele voando e comendo ao mesmo tempo, {quem}, família hahaha',
      'Bora, {quem}! Esse voo aí rendeu lanche e risada kkkk',
      'Aí sim, {quem}! Olha a cara dele no ar, eu não aguento hahaha',
    ],
    3: [
      'ELE VOOU, {quem}! Catando hambúrguer no céu igual passarinho kkkk',
      'AÍ SIM, {quem}! Que voo foi esse, rapaziada hahaha',
      'Valeu demais, {quem}! Ele pousou mais redondo do que saiu kkkk',
      'Boraaa, {quem}! A plataforma quase não aguentou a volta dele hahaha',
    ],
  },
  salada: {
    1: [
      'Ih, {quem}... salada atrás dele. Ele fugiu e perdeu uns quilinhos, coitado.',
      'Salve, {quem}! Ele tá traumatizado com essa salada aqui, de boa.',
      'Boa, {quem}! O Ortiz correu mais fugindo de salada do que atrás de lanche.',
      'Tamo junto, {quem}, mas olha a cara de pânico dele com a salada.',
    ],
    2: [
      'A salada perseguindo ele, {quem} kkkk ele tropeçou fugindo',
      'Ele tem medo de salada, {quem}, eu não aguento hahaha',
      'Bora, {quem}! Perdeu cinco quilinhos nessa fuga aí kkkk',
      'Aí sim, {quem}! O pânico dele com verdura é real hahaha',
    ],
    3: [
      'SOCORRO, {quem}! A salada gigante pegou ele de jeito kkkk',
      'Ele fugiu igual maluco, {quem}! Cinco quilos a menos nessa brincadeira hahaha',
      'AÍ SIM, {quem}! Nunca vi o Ortiz correr tanto na vida kkkk',
      'Valeu, {quem}! Agora bora recuperar esses quilinhos, rapaziada hahaha',
    ],
  },
  combo: {
    1: [
      'Salve, {quem}, valeu pelo carinho! Mesa cheia e ele feliz da vida.',
      'Boa, {quem}! Ele encarou aquela mesa toda de boa, acredita?',
      'Tamo junto, {quem}! Olha a barriga dele depois dessa.',
      'Aí sim, {quem}! Combo inteiro e nem migalha sobrou.',
    ],
    2: [
      'Combo família inteiro, {quem}! Ele devorou tudo sozinho kkkk',
      'A plataforma tá rangendo, {quem}, olha isso hahaha',
      'Bora, {quem}! Ele nem chamou ninguém pra dividir kkkk',
      'Aí sim, {quem}! A camiseta dele tá pedindo arrego hahaha',
    ],
    3: [
      'MEU DEUS, {quem}! Um combo família INTEIRO e ele comeu sozinho kkkk',
      'AÍ SIM, {quem}! Olha o tamanho que esse cara ficou, rapaziada hahaha',
      'Valeu demais, {quem}! A plataforma tá chorando aqui kkkk',
      'Boraaa, {quem}! Tamo junto, hoje esse Ortiz vira uma bola hahaha',
    ],
  },
  rei: {
    1: [
      'Salve, {quem}, valeu pelo carinho! Ele abraçou aquele lanche todo emocionado.',
      'Boa, {quem}! Olha o respeito dele pelo rei dos lanches.',
      'Tamo junto, {quem}! Ele tratou o lanche igual troféu, de boa.',
      'Aí sim, {quem}! Barriga real por aqui agora.',
    ],
    2: [
      'Um Hambúrguer Rei do tamanho dele, {quem}! Ele abraçou o lanche kkkk',
      'Ele tá virando uma bola, {quem}, olha a camiseta hahaha',
      'Bora, {quem}! O rei caiu e o Ortiz nem perdoou kkkk',
      'Aí sim, {quem}! Que cena linda, ele emocionado com comida hahaha',
    ],
    3: [
      'O REI CHEGOU, {quem}! Do tamanho dele e ele devorou TUDO kkkk',
      'AÍ SIM, {quem}! Valeu demais, olha esse cara redondo, rapaziada hahaha',
      'MEU DEUS, {quem}! A plataforma tá rangendo de verdade aqui kkkk',
      'Boraaa, {quem}! Tamo junto, falta pouco pra esse Ortiz virar bola hahaha',
    ],
  },
  lanche: {
    1: [
      'Salve, {quem}, valeu pelo carinho! Caiu um lanchinho pra ele, de boa.',
      'Boa, {quem}! Ele aceita qualquer lanche com um sorriso.',
      'Tamo junto, {quem}! Mais um quilinho pra conta dele.',
      'Aí sim, {quem}! Barriguinha trabalhando em silêncio.',
    ],
    2: [
      'Caiu lanche do céu pra ele, {quem} kkkk',
      'Mais um quilinho pra conta do gordão, {quem} hahaha',
      'Bora, {quem}! Ele nem mastigou direito de tanta alegria kkkk',
      'Aí sim, {quem}! Olha a felicidade dele comendo hahaha',
    ],
    3: [
      'QUE LANCHE FOI ESSE, {quem}?! Ele devorou num piscar de olhos kkkk',
      'AÍ SIM, {quem}! Valeu demais, o cara tá cada vez mais redondo hahaha',
      'Boraaa, {quem}! A plataforma sentiu esse aí, rapaziada kkkk',
      'Show, {quem}! Tamo junto nessa missão de engordar ele hahaha',
    ],
  },
  meta: [
    'ELE VIROU O GORDÃO, família! A plataforma quebrou com ele kkkk',
    'META BATIDA, rapaziada! Caiu de bunda com a barriga cheia hahaha',
    'AÍ SIM! O Ortiz virou uma bola e a plataforma não aguentou kkkk',
    'Boraaa, família! Rodada nova, magrinho de novo, tamo junto hahaha',
  ],
  chat: [
    'Salve, {quem}! Tamo junto, tô de olho no chat e no Ortiz virando uma bola.',
    'Fala, {quem}! De boa por aqui, e o Ortiz só mastigando em silêncio kkkk',
    'Boa, {quem}! Anotado. Enquanto isso a plataforma tá rangendo com ele hahaha',
    'Aí sim, {quem}! Valeu por colar na live, família.',
    '{quem}, tamo junto! Olha a barriga dele balançando no pulo kkkk',
    'Entendi, {quem}. Agora segura que o gordão vai pular de novo hahaha',
    'Salve, {quem}! De boa? Aqui a missão é deixar esse cara redondo.',
    'Boa demais, {quem}! O Ortiz ouviu, mas tá ocupado comendo kkkk',
    '{quem}, show! Bora torcer pra esse cara virar uma bola hoje.',
    'Fala comigo, {quem}! Chat animado e barriga crescendo por aqui hahaha',
    'Valeu, {quem}! Tamo junto nessa, rapaziada.',
    '{quem}, de boa demais. Olha ele pulando todo feliz atrás de lanche.',
  ],
  // boas-vindas a quem acabou de entrar (live pequena: cumprimenta todo
  // mundo pelo nome, variando sempre — baralho só repete depois de usar todas)
  chegada: [
    'Salve, {quem}! Chegou na hora boa, o Ortiz tá virando uma bola. Fica aí com a gente!',
    'Aí sim, {quem}! Bem-vindo à família, de boa por aqui. Tá assistindo de onde?',
    'Boa, {quem}! Cola aí que a missão é engordar esse cara até ele virar bola.',
    'Tamo junto, {quem}! Senta aí e olha a plataforma rangendo com ele kkkk',
    'Fala, {quem}! Que bom que você colou. Já viu o tamanho que o Ortiz tá ficando?',
    'Show, {quem}! Chegou bem na hora do lanche, família. Fica de boa aí!',
    'Salve salve, {quem}! Aqui a gente conversa e torce pra esse cara ficar redondo.',
    'Boa demais, {quem}! Seja bem-vindo. Me conta aí no chat de onde você tá falando!',
    '{quem}, aí sim! Chegou pra ver o Ortiz pulando atrás de hambúrguer hahaha',
    'De boa, {quem}? Bem-vindo à live! Olha a barriga dele balançando no pulo.',
    'Valeu por colar, {quem}! Tamo junto nessa missão de deixar o Ortiz uma bola.',
    'E aí, {quem}! Chegou na melhor parte. Fica aí que já já a plataforma range de novo kkkk',
  ],
  // quando várias pessoas entram juntas, um cumprimento só nomeia todo mundo
  chegadaGrupo: [
    'Salve, {quem}! Chegaram na hora boa, família. Fiquem aí que o Ortiz tá virando uma bola!',
    'Aí sim, {quem}! Bem-vindos à live, de boa por aqui. Contem aí de onde vocês tão assistindo!',
    'Boa, {quem}! Colaram juntos pra ver esse cara engordar, tamo junto!',
    'Show, {quem}! Família aumentando e a barriga do Ortiz também hahaha',
    'Fala, {quem}! Que bom que vocês chegaram. Bora torcer pra plataforma aguentar ele kkkk',
    'Tamo junto, {quem}! Sentem aí, de boa, que a missão é deixar esse cara redondo.',
  ],
  social: [
    'Aí sim, {quem}! Valeu pelo carinho com a live, tamo junto.',
    'Salve, {quem}! Família crescendo e o Ortiz engordando junto.',
    'Boa, {quem}! De boa demais, valeu por fortalecer.',
    'Show, {quem}! Bora deixar esse cara redondo, rapaziada.',
  ],
  monologo: [
    'Rapaziada, olha esse Ortiz pulando atrás de lanche. Bora deixar esse cara redondo hoje.',
    'De boa por aqui, família. A plataforma rangendo e ele nem aí kkkk',
    'Salve pra quem tá chegando! A missão é simples: engordar esse cara até virar bola.',
    'Tamo junto, família. Olha a barriga dele balançando no pulo hahaha',
    'Aí sim, ele tá focado no hambúrguer. Quero ver esse Ortiz redondo hoje.',
    'Bora, rapaziada! Falta pouco pra plataforma não aguentar mais ele kkkk',
    'De boa, chat. Ele mastiga, eu converso, e a barriga só cresce.',
    'Show demais esse pulo dele. Imagina quando tiver o dobro do tamanho hahaha',
  ],
  geral: [
    'Ihhh, a plataforma não aguenta mais ele kkkk',
    'Ele tá virando uma bola, {quem} hahaha',
    'Olha a barriga dele balançando no pulo, {quem} kkkk',
    'Aí sim, {quem}! Tamo junto nessa missão de engordar ele.',
  ],
};
// intensidade da reação/voz conforme o tamanho do que aconteceu:
// 1 tranquilo (cena pequena), 2 animado, 3 agitado (cena grande/meta).
// Os kg da cena já vêm multiplicados pela quantidade.
function intensidadeDaCena(kg, tipo) {
  if (tipo === 'meta') return 3;
  const a = Math.abs(Number(kg) || 0);
  if (a >= 15) return 3;
  if (a >= 5) return 2;
  return 1;
}
const ENERGIA_TEXTO = {
  1: 'cena pequena: agradeça rápido, animado e gentil, energia alta sem gritar',
  2: 'cena média: reaja animado e rindo, energia de streamer empolgado',
  3: 'cena GRANDE: fique MUITO agitado e empolgado, como gol em final, rindo alto e agradecendo com euforia',
};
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
const juntaNomes = (nomes) => nomes.length <= 1 ? (nomes[0] || '')
  : nomes.slice(0, -1).join(', ') + ' e ' + nomes[nomes.length - 1];
function fraseProntaStreamer(ctx) {
  const cena = chaveCenaStreamer(ctx.cena);
  const intensidade = ctx.intensidade || intensidadeDaCena(ctx.kg, ctx.tipo);
  const grupo = ctx.tipo === 'chegada' && (ctx.nomes || []).length > 1;
  let lista = cena ? PRONTAS_STREAMER[cena]?.[intensidade]
    : grupo ? PRONTAS_STREAMER.chegadaGrupo : PRONTAS_STREAMER[ctx.tipo];
  if (!lista) lista = PRONTAS_STREAMER.geral;
  const chave = 'streamer:' + (cena ? cena + ':' + intensidade : grupo ? 'chegadaGrupo' : ctx.tipo || 'geral');
  const quem = grupo ? juntaNomes(ctx.nomes) : limpaNome(ctx.nome, ctx.quem) || 'você';
  return daPilha(chave, lista).replaceAll('{quem}', quem);
}
const pesoTexto = (peso) => {
  if (!peso) return contextoPeso();
  if (typeof peso === 'string') return peso.slice(0, 120);
  return `Peso do Ortiz: ${peso.kg ?? ''} kg (fase ${peso.faseNome || ''}), faltam ${peso.falta ?? ''} kg para virar o Gordão.`;
};
// uma fala do streamer ao contexto real (IA -> frase pronta contextualizada).
// Ele é a ÚNICA voz da live: responde o chat nomeando a pessoa, agradece
// as cenas com energia proporcional ao tamanho e incentiva a engordar o
// Ortiz — sem pedir nada, sem nome de presente e sem repetir frases.
async function reagirStreamer(ctx) {
  const cena = chaveCenaStreamer(ctx.cena);
  const intensidade = ctx.intensidade || intensidadeDaCena(ctx.kg, ctx.tipo);
  const nome = limpaNome(ctx.nome, ctx.quem);
  const comentario = String(ctx.comentario || '').slice(0, 150);
  if (ctx.tipo === 'chat' && RE_CUIDADO.test(comentario)) {
    const texto = `${nome}, agora falando sério: você importa, viu? Procura alguém de confiança ou liga pro CVV, no 188. É de graça, a qualquer hora. Se cuida.`;
    return { texto, fonte: 'cuidado', rindo: false, intensidade: 1 };
  }
  if (ctx.tipo === 'chat' && RE_SALVE.test(comentario)) {
    const texto = daPilha('streamer:salve', [
      `{quem}, salve pra você que tá aqui! Pra terceiro eu não mando não, de boa kkkk`,
      `Tamo junto, {quem}! Recado pra fora da live eu não mando, mas com você eu converso hahaha`,
      `Aí não, {quem}, de boa. Minha conversa é com quem tá no chat agora, igual você.`,
      `Salve, {quem}! Quem quiser falar comigo cola na live que eu respondo, show?`,
    ]).replaceAll('{quem}', nome);
    return { texto, fonte: 'pronta', rindo: /kkk|haha/i.test(texto), intensidade: 1 };
  }
  if (ctx.tipo === 'chegada') {
    // boas-vindas a quem acabou de entrar: sempre pelo nome (todos os
    // nomes, se entraram juntos), curto, variado e puxando conversa
    const nomes = (ctx.nomes && ctx.nomes.length ? ctx.nomes : [nome]).filter(Boolean);
    const maxPalavras = 16 + nomes.length * 3;
    const pedidoChegada = [
      pesoTexto(ctx.peso),
      nomes.length > 1
        ? `Acabaram de entrar na live, juntos: ${juntaNomes(nomes)}. Cumprimente TODOS pelo nome, numa fala só.`
        : `Acabou de entrar na live: ${nomes[0]}. Cumprimente pelo nome.`,
      `Boas-vindas curtas e calorosas de streamer jovem e gentil, com no máximo uma gíria leve, convidando a ficar e a conversar no chat (pode perguntar de onde a pessoa tá assistindo ou comentar o Ortiz engordando). Até ${maxPalavras} palavras. NUNCA peça presente, curtida ou seguidor, NUNCA fale nome de presente. NUNCA repita estas falas recentes, nem o começo, nem a estrutura delas — varie abertura e gíria: ${sessao.recentes.join(' | ') || 'nenhuma'}`,
    ].join('\n');
    let textoChegada = limpaFala(await chamaIA(PERSONA_STREAMER, pedidoChegada, 55), maxPalavras);
    const fonteChegada = textoChegada ? IA_NOME : 'pronta';
    // todo mundo que entrou tem que se ouvir no cumprimento
    const faltouNome = (t) => nomes.some((n) => !new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(t || ''));
    if (!textoChegada || faltouNome(textoChegada)) textoChegada = fraseProntaStreamer({ ...ctx, nomes });
    return { texto: textoChegada, fonte: fonteChegada, rindo: /kkk|haha|rsrs/i.test(textoChegada), intensidade: 1 };
  }
  const maxPalavrasChat = sessao.fila.filter(i => i.tipo === 'comentario').length > 3 ? 12 : 18;
  const pedido = ctx.tipo === 'chat' ? [
    pesoTexto(ctx.peso),
    `Comentário do chat de ${nome}: "${comentario}"`,
    `Responda DIRETAMENTE a ${nome}, chamando pelo nome, rápido e animado, com cordialidade de streamer jovem (gíria leve e variada, sem forçar). Primeiro a resposta de verdade ao que foi perguntado/comentado; depois, se couber, uma zoeira curta com o Ortiz ou um incentivo genérico pra engordar ele. Até ${maxPalavrasChat} palavras, frase curta e direta. NUNCA repita estas falas recentes, nem o começo, nem a estrutura delas — varie abertura e gíria: ${sessao.recentes.join(' | ') || 'nenhuma'}`,
    RE_FE.test(comentario) ? '(Fala de Deus/fé: responda com respeito e sinceridade, sem piada e sem ironia.)' : '',
    maxPalavrasChat <= 12 ? '(O chat está cheio: responda bem curto e rápido pra escoar a fila.)' : '',
  ].filter(Boolean).join('\n') : [
    `Cena acontecendo agora: ${cena ? CENAS[cena].rotulo + ' — ' + DESCRICAO_CENA[cena] : ctx.tipo || 'cena do Ortiz pulando atrás de lanche'}.`,
    ctx.quem || ctx.nome ? `Quem fez acontecer foi ${nome}.` : '',
    pesoTexto(ctx.peso),
    `Tamanho do que aconteceu: ${ENERGIA_TEXTO[intensidade]}. ${ctx.quem || ctx.nome ? `Agradeça ${nome} pelo nome e pelo carinho, sem dizer o que a pessoa mandou.` : ''} Reaja curto e natural, zoando o Ortiz, o peso dele e a plataforma, e se couber incentive o chat a deixar ele redondo. Até 14 palavras. NUNCA repita estas falas recentes, nem o começo delas: ${sessao.recentes.join(' | ') || 'nenhuma'}`, 
  ].filter(Boolean).join('\n');
  let texto = limpaFala(
    await chamaIA(PERSONA_STREAMER, pedido, ctx.tipo === 'chat' ? 70 : 50),
    ctx.tipo === 'chat' ? maxPalavrasChat : 14,
  );
  const fonte = texto ? IA_NOME : 'pronta';
  if (!texto) texto = fraseProntaStreamer(ctx);
  // no chat, a pessoa tem que se reconhecer na resposta
  if (ctx.tipo === 'chat' && nome && !new RegExp(`\\b${nome.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(texto)) {
    texto = `${nome}, ${texto.charAt(0).toLowerCase()}${texto.slice(1)}`;
  }
  return { texto, fonte, rindo: /kkk|haha|rsrs/i.test(texto), intensidade };
}
app.post('/streamer/reage', async (req, res) => {
  const ctx = {
    tipo: String(req.body?.tipo || 'cena').slice(0, 30),
    cena: String(req.body?.cena || '').slice(0, 80),
    quem: String(req.body?.quem || '').replace(/^@/, '').slice(0, 40),
    nome: String(req.body?.nome || '').slice(0, 40),
    comentario: String(req.body?.comentario || '').slice(0, 160),
    kg: Number(req.body?.kg) || 0,
    qtd: Math.max(1, Number(req.body?.qtd) || 1),
    intensidade: [1, 2, 3].includes(Number(req.body?.intensidade)) ? Number(req.body.intensidade) : undefined,
    peso: req.body?.peso || req.body?.meta,
  };
  res.json(await reagirStreamer(ctx));
});
// voz do streamer sob demanda: mesma cadeia do jogo (Fish -> Eleven -> Edge);
// 501 só se nenhuma voz sintetizar (aí o cliente usa speechSynthesis)
app.post('/streamer/voz', async (req, res) => {
  const texto = limpaFala(String(req.body?.texto || '').slice(0, 240), 40);
  if (!texto) return res.status(400).json({ ok: false, motivo: 'texto vazio' });
  const intensidade = [1, 2, 3].includes(Number(req.body?.intensidade)) ? Number(req.body.intensidade) : 1;
  const { audio } = await gerarAudio(texto, 'streamer', { intensidade });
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
// parâmetros de voz por intensidade da cena: quanto maior o que
// aconteceu, mais rápida, aguda e alta a voz do streamer
// streamer acelerado: a base já é rápida e a cena grande acelera mais
const VOZ_INTENSIDADE = {
  1: { fishTag: '[excited] ', fishSpeed: 1.18, fishVolume: 1, elevenStyle: .4, elevenStability: .45, elevenSpeed: 1.12, edgeRate: '+22%', edgePitch: '+20Hz' },
  2: { fishTag: '[excited] ', fishSpeed: 1.27, fishVolume: 3, elevenStyle: .55, elevenStability: .38, elevenSpeed: 1.16, edgeRate: '+32%', edgePitch: '+36Hz' },
  3: { fishTag: '[excited] ', fishSpeed: 1.38, fishVolume: 5, elevenStyle: .7, elevenStability: .32, elevenSpeed: 1.2, edgeRate: '+45%', edgePitch: '+52Hz' },
};
async function vozFish(texto, quem, feliz, intensidade = 1) {
  const voz = VOZES[quem].fish;
  if (!FISH_API_KEY || !voz) return null;
  try {
    const r = await fetch('https://api.fish.audio/v1/tts', {
      method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${FISH_API_KEY}`, 'Content-Type': 'application/json', model: FISH_MODEL },
      body: JSON.stringify({
        text: ((VOZ_INTENSIDADE[intensidade]?.fishTag) || (feliz ? '[excited] ' : '')) + textoPraVoz(texto),
        // latency 'low': acelerado, menor latência da Fish
        reference_id: voz, format: 'mp3', mp3_bitrate: 64, latency: 'low', normalize: true,
        prosody: { speed: VOZ_INTENSIDADE[intensidade]?.fishSpeed ?? 1, volume: VOZ_INTENSIDADE[intensidade]?.fishVolume ?? 0 },
      }),
    });
    if (!r.ok) throw new Error('Fish ' + r.status + ' ' + (await r.text()).slice(0, 200));
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 500) throw new Error('áudio vazio');
    return buf;
  } catch (e) { console.log('Erro Fish (' + quem + '):', e.message); sessao.ultimoErro = e.message; return null; }
}
async function vozEleven(texto, quem, intensidade = 1) {
  const voz = VOZES[quem].eleven;
  if (!ELEVEN_API_KEY || !voz) return null;
  try {
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voz)}?output_format=mp3_44100_64`, {
      method: 'POST', signal: AbortSignal.timeout(12000),
      headers: { 'xi-api-key': ELEVEN_API_KEY, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({ text: textoPraVoz(texto), model_id: ELEVEN_MODEL, language_code: 'pt', voice_settings: { stability: VOZ_INTENSIDADE[intensidade]?.elevenStability ?? .45, similarity_boost: .8, style: VOZ_INTENSIDADE[intensidade]?.elevenStyle ?? .3, speed: VOZ_INTENSIDADE[intensidade]?.elevenSpeed ?? 1 } }),
    });
    if (!r.ok) throw new Error('Eleven ' + r.status + ' ' + (await r.text()).slice(0, 200));
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 500) throw new Error('áudio vazio');
    return buf;
  } catch (e) { console.log('Erro ElevenLabs (' + quem + '):', e.message); sessao.ultimoErro = e.message; return null; }
}
const edges = new Map(); // conexão Edge do streamer, reusada
let filaEdge = Promise.resolve(); // serializa: a mesma conexão não toca duas falas juntas
function vozEdge(texto, quem, intensidade = 1) {
  const run = async () => {
    const cfg = VOZES[quem];
    try {
      let edge = edges.get(quem);
      if (!edge) {
        edge = new MsEdgeTTS();
        await edge.setMetadata(cfg.edge, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
        edges.set(quem, edge);
      }
      const vi = VOZ_INTENSIDADE[intensidade];
      const { audioStream } = edge.toStream(textoPraVoz(texto).replace(/[<>&]/g, ' '), { rate: vi?.edgeRate || cfg.rate, pitch: vi?.edgePitch || cfg.pitch });
      const chunks = [];
      await new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error('timeout')), 12000);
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
async function gerarAudio(texto, quem, { feliz = false, guardar = false, intensidade = 1 } = {}) {
  const chave = quem + '|' + intensidade + '|' + texto;
  let buf = guardar ? cacheVoz.get(chave) : null;
  let qual = 'guardado';
  if (!buf) {
    buf = await vozFish(texto, quem, feliz, intensidade); qual = 'fish';
    if (!buf) { buf = await vozEleven(texto, quem, intensidade); qual = 'eleven'; }
    if (!buf) { buf = await vozEdge(texto, quem, intensidade); qual = 'microsoft'; }
    if (buf && guardar) {
      cacheVoz.set(chave, buf);
      if (cacheVoz.size > 300) cacheVoz.delete(cacheVoz.keys().next().value);
    }
  }
  if (!buf) return { audio: null, qual: 'navegador' };
  return { audio: guardaAudio(buf), qual };
}

// ---------------- pré-preparo acelerado
// Enquanto o streamer está falando (ou a cena animando), a IA e a voz da
// PRÓXIMA fala já são geradas em paralelo: quando chega a vez dela, é só
// tocar — sem esperar IA/TTS na hora. A frase é anotada na memória
// anti-repetição já no preparo, pra duas falas preparadas juntas não
// saírem parecidas.
async function preparaFala(ctx) {
  const { texto, rindo, intensidade } = await reagirStreamer(ctx);
  const txt = semPresente(texto).slice(0, 320);
  const { audio, qual } = await gerarAudio(txt, 'streamer', { feliz: intensidade >= 3, intensidade });
  anotaFalaRecente(txt);
  return { texto: txt, rindo, intensidade, audio, qual };
}
function ctxPorItem(it) {
  if (it.tipo === 'cena') return { tipo: 'cena', cena: it.cena, quem: it.arroba, nome: it.nome, arroba: it.arroba, foto: it.foto, presenteImg: it.presenteImg, qtd: it.qtd, kg: it.kg };
  if (it.tipo === 'meta') return { tipo: 'meta', quem: it.arroba, nome: it.nome, arroba: it.arroba, foto: it.foto, kg: PESO_META };
  if (it.tipo === 'comentario') return { tipo: 'chat', quem: it.arroba, nome: it.nome, foto: it.foto, comentario: it.texto };
  if (it.tipo === 'chegada') {
    const pessoas = it.pessoas && it.pessoas.length ? it.pessoas : [{ nome: it.nome, arroba: it.arroba, foto: it.foto }];
    return { tipo: 'chegada', quem: pessoas[0].arroba, nome: pessoas[0].nome, arroba: pessoas[0].arroba, foto: pessoas[0].foto, nomes: pessoas.map((x) => limpaNome(x.nome, x.arroba)) };
  }
  if (it.tipo === 'social') return { tipo: 'social', quem: it.arroba, nome: it.nome, arroba: it.arroba, foto: it.foto };
  return { tipo: 'monologo' };
}
function preparaItem(it) {
  if (!it || it._prep) return;
  it._prep = preparaFala(ctxPorItem(it)).catch(() => null);
}
// prepara até as 3 próximas falas da fila em paralelo
function preparaProximos() {
  for (const it of sessao.fila.slice(0, 3)) preparaItem(it);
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
  cumprimentados: new Set(), cumprimentadosUser: '',
  ultimoErro: '',
};
const chavePessoa = (i) => String(i.arroba || i.nome || '').toLowerCase();
function enfileira(item) {
  item.t = Date.now();
  // monólogo/boas-vindas sociais: só um esperando de cada tipo
  if (['monologo', 'social'].includes(item.tipo)
    && sessao.fila.some(i => i.tipo === item.tipo)) return;
  if (item.tipo === 'chegada') {
    // live pequena: cumprimenta TODO MUNDO que entra, pelo nome, uma vez
    // só por pessoa na mesma live. Se várias entradas chegam enquanto ele
    // ainda tá falando/respondendo, elas se agrupam num cumprimento só
    // (até 4 nomes) pra não virar spam nem atropelar cena/comentário.
    const chave = chavePessoa(item);
    if (!chave || sessao.cumprimentados.has(chave)) return;
    sessao.cumprimentados.add(chave);
    if (sessao.cumprimentados.size > 3000) sessao.cumprimentados.clear();
    const esperando = sessao.fila.find(i => i.tipo === 'chegada' && (i.pessoas || []).length < 4);
    if (esperando) {
      esperando.pessoas.push({ nome: item.nome, arroba: item.arroba || '', foto: item.foto || '' });
      esperando._prep = null; // reprepara já incluindo o nome novo
      preparaProximos();
      return;
    }
    item.pessoas = [{ nome: item.nome, arroba: item.arroba || '', foto: item.foto || '' }];
  }
  sessao.fila.push(item);
  // comentários esperando: no máximo 12 (os mais novos ficam)
  const coms = sessao.fila.filter(i => i.tipo === 'comentario');
  if (coms.length > 12) {
    const fora = new Set(coms.slice(0, coms.length - 12));
    sessao.fila = sessao.fila.filter(i => !fora.has(i));
  }
  preparaProximos(); // IA+voz já rodando em paralelo, pra falar na hora
  processa();
}
function enfileiraAnunciosMeta(anuncios) {
  for (const a of anuncios) enfileira({ tipo: 'meta', ...a });
}
function limpaFila() {
  const agora = Date.now();
  sessao.fila = sessao.fila.filter(i => {
    if (i.tipo === 'comentario') return agora - i.t < 5 * 60e3; // comentário expira em 5 min
    if (i.tipo === 'chegada') return agora - i.t < 5 * 60e3; // cumprimento espera a vez dele
    if (['monologo', 'social'].includes(i.tipo)) return agora - i.t < 2 * 60e3;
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
    // cumprimento de entrada vem depois de cena e comentário, antes do resto
    escolhido = sessao.fila.find(i => i.tipo === 'chegada')
      || sessao.fila.find(i => i.tipo === 'social') || sessao.fila[0];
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
  Math.min(20000, Math.max(5000, 3500 + texto.length * (audio ? 80 : 100)));

// emite uma fala DO STREAMER (única voz da live; o Ortiz não fala) e
// espera ela terminar de tocar na tela que fala. A intensidade viaja
// junto: o cliente levanta o volume e o TTS de reserva acelera também.
async function falaEespera({ texto, nome = '', arroba = '', foto = '', presenteImg = null, qtd = 0, rindo = false, feliz = false, guardar = false, intensidade = 1, prep = null }) {
  const txt = semPresente(prep?.texto || texto).slice(0, 320);
  const { audio, qual } = prep?.audio !== undefined && prep?.qual
    ? prep
    : await gerarAudio(txt, 'streamer', { feliz, guardar, intensidade });
  const id = randomUUID();
  const tocou = espera(id, timeoutFala(txt, audio));
  sessao.ultimaFala = Date.now();
  io.emit('fala', { id, quem: 'streamer', texto: txt, audio, nome, arroba, foto, presenteImg, qtd, rindo: !!rindo, intensidade });
  console.log('Fala enviada: [streamer]', nome || '-', '|', txt.slice(0, 70), '| voz:', qual, '| intensidade:', intensidade);
  await tocou;
  sessao.ultimoTocou = Date.now();
  return txt;
}
// fala do streamer fora do chat. Cena e meta ele SEMPRE agradece/reage,
// com energia e voz proporcionais ao tamanho; chegada/social/monólogo
// social/monólogo são ocasionais (chance + cooldown); chegada é sempre.
async function streamerFala(ctx, chance = 1, forcar = false, prepPromise = null) {
  if (!forcar && (Math.random() > chance || Date.now() - sessao.ultimoStreamer < 2500)) return null;
  sessao.ultimoStreamer = Date.now();
  const prep = prepPromise ? await prepPromise : null;
  const { texto, rindo, intensidade } = prep || await reagirStreamer(ctx);
  const txt = await falaEespera({
    texto, rindo, intensidade, prep,
    nome: ctx.nome || '', arroba: ctx.arroba || '', foto: ctx.foto || '',
    presenteImg: ctx.presenteImg || null, qtd: ctx.qtd || 0,
    feliz: intensidade >= 3,
  });
  if (!prep) anotaFalaRecente(txt); // preparada já foi anotada no preparo
  return txt;
}
// resposta DIRETA ao chat: live ainda pequena, o streamer responde a
// TODOS os comentários que passam nos filtros anti-spam, nomeando a
// pessoa, SEM cooldown nenhum entre falas: a IA e a voz já foram
// pré-preparadas em paralelo enquanto a fala/cena anterior tocava, então
// a resposta sai praticamente na hora que chega a vez dela na fila.
async function streamerRespondeChat(it) {
  sessao.ultimoStreamer = Date.now();
  const prep = it._prep ? await it._prep : null;
  const { texto, rindo, intensidade } = prep || await reagirStreamer({
    tipo: 'chat', quem: it.arroba, nome: it.nome, foto: it.foto, comentario: it.texto,
  });
  await falaEespera({
    texto, rindo, intensidade, prep,
    nome: it.nome, arroba: it.arroba || '', foto: it.foto || '',
  });
  return texto;
}

function anotaFalaRecente(txt) {
  sessao.recentes.push(String(txt).slice(0, 90));
  if (sessao.recentes.length > 12) sessao.recentes.shift(); // memória anti-repetição da IA
}
function anotaResposta(it, txt) {
  sessao.respondidos.set(chavePessoa(it), Date.now());
  if (sessao.respondidos.size > 500) sessao.respondidos.clear();
  anotaFalaRecente(txt);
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
    // o Ortiz não fala: quem agradece/reage é o streamer, sempre,
    // com energia e voz proporcionais ao tamanho da cena
    const txt = await streamerFala(
      { tipo: 'cena', cena: it.cena, quem: it.arroba, nome: it.nome, arroba: it.arroba, foto: it.foto, presenteImg: it.presenteImg, qtd: it.qtd, kg: it.kg },
      1, true, it._prep,
    );
    if (txt) sessao.respondidos.set(chavePessoa(it), Date.now());
    return;
  }
  if (it.tipo === 'meta') {
    await streamerFala(
      { tipo: 'meta', quem: it.arroba, nome: it.nome, arroba: it.arroba, foto: it.foto, kg: PESO_META },
      1, true, it._prep, // meta batida: euforia máxima do streamer
    );
    return;
  }
  if (it.tipo === 'comentario') {
    sessao.cenasSeguidas = 0;
    // responde a todos (os filtros anti-spam já barraram o que não presta)
    const tinhaPrep = !!it._prep;
    const txt = await streamerRespondeChat(it);
    if (tinhaPrep) { // frase já anotada no preparo; só marca respondido
      sessao.respondidos.set(chavePessoa(it), Date.now());
      if (sessao.respondidos.size > 500) sessao.respondidos.clear();
    } else anotaResposta(it, txt);
    return;
  }
  if (it.tipo === 'chegada') {
    // sempre cumprimenta (forçado), nomeando todo mundo que entrou junto
    const pessoas = it.pessoas && it.pessoas.length ? it.pessoas : [{ nome: it.nome, arroba: it.arroba, foto: it.foto }];
    const nomes = pessoas.map((p) => limpaNome(p.nome, p.arroba));
    const txt = await streamerFala({
      tipo: 'chegada', quem: pessoas[0].arroba, nome: pessoas[0].nome,
      arroba: pessoas[0].arroba, foto: pessoas[0].foto, nomes,
    }, 1, true, it._prep);
    if (txt) console.log('Boas-vindas:', nomes.join(', '));
    return;
  }
  if (it.tipo === 'social') {
    await streamerFala({ tipo: 'social', quem: it.arroba, nome: it.nome, arroba: it.arroba, foto: it.foto }, .9, false, it._prep);
    return;
  }
  if (it.tipo === 'monologo') {
    // chat quieto: o streamer puxa assunto e incentiva a engordar o Ortiz
    await streamerFala({ tipo: 'monologo' }, 1, true, it._prep);
  }
}
async function processa() {
  if (sessao.ocupado) return;
  sessao.ocupado = true;
  try {
    let it;
    while ((it = pegaProximo())) {
      preparaProximos();
      try { await processaItem(it); }
      catch (e) { console.log('Erro processando', it.tipo + ':', e.message); }
    }
    sessao.cenasSeguidas = 0;
  } finally {
    sessao.ocupado = false;
  }
  if (sessao.fila.length) processa(); // chegou item bem na hora de esvaziar
}
// chat quieto: o streamer puxa assunto sozinho (frases prontas: não gasta IA)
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
  if (ja) { ja.qtd += qtd; ja.kg += kg; ja._prep = null; preparaProximos(); }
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
  if (sessao.cumprimentadosUser !== usuario) {
    sessao.cumprimentados.clear(); // outra live: cumprimenta todo mundo de novo
    sessao.cumprimentadosUser = usuario;
  }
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
    // live ainda pequena: cumprimenta pelo nome TODO MUNDO que entra,
    // uma vez por pessoa na mesma live (a fila agrupa entradas seguidas
    // e o cumprimento espera cena/comentário terminarem)
    const nome = nomeDe(d);
    if (!nome) return;
    console.log('Entrou na live:', nome);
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
    sessao.cumprimentados.clear(); // próxima live cumprimenta todo mundo de novo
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
    // Fish (padrão antigo): id comprido vira a voz do streamer nesta sessão
    if (typeof voz === 'string' && /^[a-z0-9-]{20,}$/i.test(voz.trim())) VOZES.streamer.fish = voz.trim();
    const querVoz = voz !== false;
    const atual = telaVoz && io.sockets.sockets.get(telaVoz);
    if (querVoz && (!teste || !atual || atual.data.teste)) defineVoz(s.id);
    else s.emit('papel', { voz: s.id === telaVoz });
    s.emit('estado', { peso: pesoPublico(),
  kg: pesoEstado.kg,
  fase: FASES_PESO[faseDoPeso(pesoEstado.kg)].nome, live: estadoLive() });
    s.emit('status', {
      texto: `Voz do streamer: ${vozPrincipal('streamer')} · IA: ${IA_NOME}`, 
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
    const nome = String(p?.nome || 'Amigo Teste').slice(0, 40);
    const arroba = String(p?.arroba || 'teste').replace(/^@/, '').slice(0, 40);
    sessao.ultimoComentario = Date.now();
    enfileira({ tipo: 'comentario', nome, arroba, foto: fotoTeste(nome), texto });
  });
  // simula alguém entrando na live (cumprimento pelo nome)
  s.on('testeEntrada', (p) => {
    if (!podeTestar()) return;
    const nome = String((typeof p === 'string' ? p : p?.nome) || 'Visitante Teste').slice(0, 40);
    const arroba = String(p?.arroba || nome).replace(/^@/, '').replace(/\s+/g, '').toLowerCase().slice(0, 40);
    enfileira({ tipo: 'chegada', nome, arroba, foto: fotoTeste(nome), texto: '' });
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
  '| IA:', IA_NOME, '| voz streamer:', vozPrincipal('streamer'),
  TIKTOK_USERNAME ? '| live do env: @' + TIKTOK_USERNAME : ''));
