// Servidor do jogo "Dona Cida Fofoqueira": síndica fofoqueira de um prédio,
// com meta coletiva de reforma, cenas disparadas por presentes da live do
// TikTok e um streamer de máscara na facecam que reage às cenas com IA e
// voz próprias. Ela (e ele) nunca pedem presente, nunca prometem nada e
// nunca falam nome de presente — os presentes só viram cenas e pontos.
// Padrão de conexão/fila/IA/voz herdado do servidor do Luga o Ovo.
import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { randomUUID } from 'crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TikTokLiveConnection, WebcastEvent, ControlEvent } from 'tiktok-live-connector';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { CENAS, FASES_REFORMA, cenaDoPresente, pontosDoPresente } from './presentes-mapa.js';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const MONOLOGO_SEG = Number(process.env.MONOLOGO_SEG ?? 35); // silêncio até a Cida resmungar sozinha (0 desliga)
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
  cida: {
    fish: process.env.FISH_VOICE_ID || '',
    eleven: process.env.ELEVEN_VOICE_ID || '',
    edge: process.env.EDGE_VOICE_CIDA || 'pt-BR-FranciscaNeural',
    rate: '-3%', pitch: '-4Hz',
  },
  streamer: {
    fish: process.env.FISH_VOICE_STREAMER || '',
    eleven: process.env.ELEVEN_VOICE_STREAMER || '',
    edge: process.env.EDGE_VOICE_STREAMER || 'pt-BR-AntonioNeural',
    rate: '+7%', pitch: '+16Hz', // mais rápido e agudo: voz de streamer jovem
  },
};
const vozPrincipal = (quem) => (FISH_API_KEY && VOZES[quem].fish) ? 'fish'
  : (ELEVEN_API_KEY && VOZES[quem].eleven) ? 'eleven' : 'navegador';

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
  return r ? r.charAt(0).toUpperCase() + r.slice(1) : 'Morador';
};

// ---------------- meta da reforma (persistente)
// Estado {faseIdx, pontos, total, ciclo} em arquivo JSON (META_FILE ou
// ./meta-estado.json ao lado do server). Pontos zeram a cada fase e o
// excedente carrega para a próxima; depois da última fase o ciclo recomeça
// da primeira com os alvos 50% maiores por ciclo (x1,5^ciclo).
const META_FILE = process.env.META_FILE ? path.resolve(process.env.META_FILE) : path.join(aqui, 'meta-estado.json');
let metaEstado = { faseIdx: 0, pontos: 0, total: 0, ciclo: 0 };
try {
  const salvo = JSON.parse(fs.readFileSync(META_FILE, 'utf8'));
  metaEstado = {
    faseIdx: Math.min(FASES_REFORMA.length - 1, Math.max(0, Math.floor(Number(salvo.faseIdx) || 0))),
    pontos: Math.max(0, Math.floor(Number(salvo.pontos) || 0)),
    total: Math.max(0, Math.floor(Number(salvo.total) || 0)),
    ciclo: Math.max(0, Math.floor(Number(salvo.ciclo) || 0)),
  };
  console.log('Meta carregada:', metaEstado.faseIdx, FASES_REFORMA[metaEstado.faseIdx].nome, metaEstado.pontos, 'pontos, ciclo', metaEstado.ciclo);
} catch { /* sem arquivo ainda: começa do zero */ }
const alvoDaFase = (idx, ciclo) => Math.round(FASES_REFORMA[idx].alvo * Math.pow(1.5, ciclo));
function metaPublica() {
  const { faseIdx, pontos, total, ciclo } = metaEstado;
  const alvo = alvoDaFase(faseIdx, ciclo);
  return {
    fase: faseIdx,
    faseIdx,
    nome: FASES_REFORMA[faseIdx].nome,
    pontos,
    alvo,
    falta: Math.max(0, alvo - pontos),
    total,
    ciclo,
    fases: FASES_REFORMA.map((f, i) => ({ nome: f.nome, alvo: alvoDaFase(i, ciclo) })),
  };
}
let salvarMetaTimer = null;
function salvarMeta() {
  clearTimeout(salvarMetaTimer);
  salvarMetaTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(META_FILE), { recursive: true });
      fs.writeFileSync(META_FILE + '.tmp', JSON.stringify(metaEstado));
      fs.renameSync(META_FILE + '.tmp', META_FILE);
    } catch (e) { console.log('Não consegui salvar a meta:', e.message); }
  }, 400);
}
// Soma pontos (pode bater uma ou mais fases de uma vez). Emite 'meta' por
// fase batida (ou uma vez sem bater) e devolve os anúncios para enfileirar
// DEPOIS da cena que causou os pontos.
function somarPontos(pontos, quem = {}) {
  const p = Math.round(Number(pontos) || 0);
  const anuncios = [];
  if (p < 0) { // só o modo teste manda negativo: desconta sem voltar fase
    metaEstado.pontos = Math.max(0, metaEstado.pontos + p);
    metaEstado.total = Math.max(0, metaEstado.total + p);
  } else if (p > 0) {
    metaEstado.pontos += p;
    metaEstado.total += p;
    while (metaEstado.pontos >= alvoDaFase(metaEstado.faseIdx, metaEstado.ciclo)) {
      metaEstado.pontos -= alvoDaFase(metaEstado.faseIdx, metaEstado.ciclo);
      const faseBatida = FASES_REFORMA[metaEstado.faseIdx].nome;
      metaEstado.faseIdx++;
      if (metaEstado.faseIdx >= FASES_REFORMA.length) { metaEstado.faseIdx = 0; metaEstado.ciclo++; }
      const faseNova = FASES_REFORMA[metaEstado.faseIdx].nome;
      anuncios.push({ faseBatida, faseNova, ...quem });
      io.emit('meta', { meta: metaPublica(), bateu: true, faseNova });
      console.log('META BATIDA:', faseBatida, '-> próxima:', faseNova, '(ciclo', metaEstado.ciclo + ')');
    }
  }
  if (!anuncios.length) io.emit('meta', { meta: metaPublica(), bateu: false, faseNova: null });
  emitEstado();
  salvarMeta();
  return anuncios;
}
function resetMeta() {
  metaEstado = { faseIdx: 0, pontos: 0, total: 0, ciclo: 0 };
  io.emit('meta', { meta: metaPublica(), bateu: false, faseNova: null });
  emitEstado();
  salvarMeta();
  console.log('Meta zerada (modo teste)');
}

// ---------------- HTTP / socket.io
const app = express();
app.use(express.json({ limit: '16kb' }));
const http = createServer(app);
const io = new Server(http, { cors: { origin: '*' } });

app.get('/saude', (_q, res) => res.json({
  ok: true,
  jogo: 'dona-cida-fofoqueira',
  ia: IA_NOME,
  fish: !!FISH_API_KEY,
  streamer: { ia: IA_NOME, voz: vozPrincipal('streamer') },
  vozCida: vozPrincipal('cida'),
  live: estadoLive(),
  meta: metaPublica(),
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
  meta: metaPublica(),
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
  setHeaders: (res, arq) => { if (/\.(html|js)$/.test(arq)) res.setHeader('Cache-Control', 'no-cache'); },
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
const PERSONA_CIDA = `Você é a DONA CIDA, síndica fofoqueira de um prédio brasileiro, personagem virtual de uma live do TikTok. Bobs no cabelo, óculos na ponta do nariz, vassoura na mão, sempre de olho no movimento do condomínio: portaria, elevador, pátio, salão de festas. Você está tocando uma REFORMA coletiva do prédio, em fases: reformar a portaria, pintar a fachada, trocar o elevador, fazer a piscina e reformar o salão de festas. A meta de cada fase enche com a ajuda do chat (você sabe em que fase está e quanto falta, e fala disso com naturalidade quando combina).
OS VIZINHOS QUE VOCÊ CONHECE PELO APARTAMENTO (cite quando combinar, invente fofoca inofensiva sobre eles):
- 302: o barulhento, som alto até tarde, arrasta móvel de madrugada.
- 101: o do cachorro que late pra todo mundo e do gato que dorme na janela.
- 405: o do churrasco, fumaça que invade o prédio inteiro, mas o espetinho é bom.
- 204: o do encanamento velho, vive vazando e culpando o vizinho de cima.
- 501: a da festa no salão, comemora até aniversário do peixe.
- Seu Zé, o porteiro, que sabe de tudo e finge que não sabe de nada.
- A Dona Lourdes do 303, sua rival de fofoca, que acha que sabe mais que você.
QUEM ELA É: fofoqueira ácida e intrometida, língua afiada, mas no fundo cuida do prédio e das pessoas. A graça é a fofoca atravessada, a reclamação exagerada e o comentário de síndica que já viu de tudo. Ela agradece o carinho do chat do jeitão dela: agradecendo e reclamando na mesma frase.
A REGRA MAIS IMPORTANTE: RESPONDA DE VERDADE o que a pessoa perguntou ou pediu. Primeiro a resposta que faz sentido para AQUELA mensagem (sim, não, quanto, quem, por quê, o que você acha), depois o toque fofoqueiro/ácido. Nada de resposta evasiva nem genérica. Pedido: aceite ou recuse e diga por quê, de forma engraçada.
COMO ELA FALA:
- Português do Brasil, informal, jeito de síndica de prédio antigo. Às vezes chama de "meu bem", "minha filha", "criatura" ou usa o primeiro nome da pessoa, variando o começo.
- Ácida no jeito, nunca ofende de verdade: sem xingamento, palavrão, humilhação, preconceito ou zoeira com aparência, corpo, pobreza, religião ou problema real de quem comenta.
- Respostas CURTAS: 1 ou 2 frases, até 26 palavras. Sem emojis, sem hashtags, sem listas. Nunca explique a piada.
REGRAS:
- NUNCA peça presentes, curtidas, seguidores, compartilhamentos, dinheiro ou doações, e nunca prometa nada em troca deles. NUNCA diga o nome de nenhum presente do TikTok (rosa, rose, capivara, finger heart, tiny dino, slow motion, chapéu e bigode etc.) e NUNCA use a palavra "presente". Se for agradecer, agradeça "pelo carinho" ou "pela ajuda na reforma", sem dizer o que ganhou.
- NUNCA mande "oi", "salve", abraço ou beijo para outra pessoa que não seja quem comentou, e nunca repita nomes de terceiros que o chat pede para falar. Recuse com mau humor de síndica.
- Não fale de política. Não dê diagnóstico médico, nem conselho de investimento, nem peça dados pessoais.
- FÉ: comentário sobre Deus, Jesus, oração, igreja, bênção ou fé: responda com respeito e sinceridade, sem piada e sem ironia (ex.: "Amém, minha filha. Isso aí eu não discuto, Deus abençoe.").
- SAÚDE E VIDA (mais importante de todas): se alguém disser que está passando fome, muito mal, pensando em se machucar ou em não viver mais, saia do personagem: responda com carinho e seriedade, diga que a vida dela importa e peça pra procurar alguém de confiança ou o CVV (188, de graça, 24 horas).
- Se alguém for ofensivo ou de mau gosto, desconverse com uma reclamação de síndica, sem repetir a ofensa.
- Se perguntarem se você é real ou uma IA, diga que é a personagem virtual do canal.`;

const PERSONA_STREAMER = `Você é um streamer gamer brasileiro jovem, de máscara, na facecam da live do jogo da Dona Cida, uma síndica de prédio fofoqueira e ácida que está reformando o condomínio com a ajuda do chat. Você assiste às cenas do prédio e reage como quem está jogando junto: comentário CURTO (máximo 16 palavras), natural, zoeiro e carinhoso com a Cida, pode rir (kkkk/hahaha) e falar com a "família" do chat.
NUNCA peça presente, curtida, seguidor ou compartilhamento, NUNCA prometa nada, NUNCA fale nome de presente do TikTok nem a palavra "presente", sem xingar e sem palavrão. Fala de Deus/fé: respeito, sem piada. Responda SÓ com a sua fala, sem aspas, sem emoji.`;

// o que está acontecendo em cada cena (entra no prompt da IA)
const DESCRICAO_CENA = {
  interfone: 'o interfone da portaria tocou e era um entregador perdido procurando o apartamento errado; a Cida foi atender reclamando',
  elevador: 'o elevador velho do prédio quebrou de novo com um vizinho preso dentro, e a Cida foi resolver na marra, batendo na porta',
  cachorro: 'o cachorro do 101 fugiu e está correndo pelo pátio atrás de todo mundo, com a Cida atrás dele de vassoura',
  vazamento: 'um cano estourou e está vazando água pelo corredor do prédio; a Cida está de guarda-chuva e balde, furiosa com o 204',
  churrasco: 'o vizinho do 405 acendeu a churrasqueira e a fumaça invadiu o prédio; a Cida reclama do cheiro, mas dança escondido e quer um espetinho',
  festa: 'começou uma festa barulhenta no salão de festas, com música e vizinho dançando; a Cida chegou pra reclamar e acabou no meio da pista',
  encomenda: 'chegou uma encomenda na portaria e a Cida foi conferir, curiosa pra saber de quem é e o que tem dentro',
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
const contextoMeta = () => {
  const m = metaPublica();
  return `Meta da reforma agora: ${m.nome}, ${m.pontos} de ${m.alvo} pontos (faltam ${m.falta}).`;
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

// ---------------- frases prontas da Cida (sem IA, de graça)
const PRONTAS_COMENTARIO = [
  (n) => `${n}, meu bem, aqui no prédio a gente resolve tudo na fofoca e na vassoura.`,
  (n) => `Isso aí eu anoto no caderninho, ${n}. Síndica que se preza anota tudo.`,
  (n) => `${n}, se o 302 ouvir isso, ele aumenta o som só de pirraça.`,
  (n) => `Olha, ${n}, eu já vi de tudo nesse condomínio, mas isso aí é novidade.`,
  (n) => `${n}, criatura, passa na portaria depois que o Seu Zé te conta o resto.`,
  (n) => `Tá bom, ${n}. Agora deixa eu vigiar o elevador antes que ele quebre de novo.`,
  (n) => `${n}, a Dona Lourdes do 303 jura que sabe disso faz tempo. Eu sei mais.`,
  (n) => `Minha filha, ${n}, aqui quem manda sou eu e a assembleia que lute.`,
];
const PRONTAS_CENA = {
  interfone: [
    (n) => `Ô ${n}, obrigada pelo carinho! Mas esse entregador perdido de novo? O interfone não para!`,
    (n) => `${n}, você é das minhas! Agora deixa eu despachar esse entregador que errou o prédio outra vez.`,
    (n) => `Valeu, ${n}! Interfone tocando a essa hora só pode ser encomenda do apartamento errado.`,
  ],
  elevador: [
    (n) => `${n}, obrigada pela ajuda na reforma! Esse elevador quebra toda semana, eu não aguento mais.`,
    (n) => `Ô ${n}, que carinho! Calma aí, vizinho preso, que a síndica resolve na marra.`,
    (n) => `Valeu, ${n}! Quando trocarmos esse elevador, eu faço uma festa na portaria.`,
  ],
  cachorro: [
    (n) => `${n}, obrigada pelo carinho! E esse cachorro do 101 solto no pátio de novo, meu Deus!`,
    (n) => `Ô ${n}, você viu isso? O cachorro fugiu outra vez! Volta aqui, seu fujão!`,
    (n) => `Valeu, ${n}! Amanhã eu converso com o 101, porque esse cachorro manda no pátio.`,
  ],
  vazamento: [
    (n) => `${n}, obrigada pela ajuda! Cano estourado de novo, e o 204 jura que não é com ele.`,
    (n) => `Ô ${n}, que carinho! Guarda-chuva dentro do corredor, só nesse prédio mesmo.`,
    (n) => `Valeu, ${n}! Vou botar esse vazamento na ata da assembleia, com nome e apartamento.`,
  ],
  churrasco: [
    (n) => `${n}, obrigada pelo carinho! O 405 acendeu a churrasqueira e a fumaça tomou o prédio.`,
    (n) => `Ô ${n}, você é das minhas! Eu reclamo do churrasco, mas se sobrar um espetinho, eu aceito.`,
    (n) => `Valeu, ${n}! Esse cheiro de churrasco me deixa fofoqueira e com fome ao mesmo tempo.`,
  ],
  festa: [
    (n) => `${n}, meu Deus, obrigada! Festa no salão e a síndica no meio da pista, quem diria!`,
    (n) => `Ô ${n}, que carinho enorme! Eu vim reclamar do barulho e acabei dançando, confesso.`,
    (n) => `Valeu demais, ${n}! Com essa ajuda, o salão de festas vai ficar um luxo.`,
  ],
  encomenda: [
    (n) => `Ô ${n}, obrigada pelo carinho! Chegou encomenda na portaria, deixa eu conferir de quem é.`,
    (n) => `${n}, você é das minhas! Encomenda nova no prédio e eu já quero saber o que tem dentro.`,
    (n) => `Valeu, ${n}! Vou guardar essa encomenda com o Seu Zé, que aqui some tudo.`,
  ],
};
const PRONTAS_CHEGADA = [
  (n) => `Chegou ${n}. Entra, meu bem, mas limpa o pé que a portaria tá limpinha.`,
  (n) => `Ô ${n}, bem-vindo ao condomínio. Aqui a síndica sou eu, tá avisado.`,
  (n) => `${n} chegou. Senta aí que eu já te conto a fofoca do 302.`,
  (n) => `Olha só quem chegou, ${n}. Não repara a bagunça, estamos em reforma.`,
];
const PRONTAS_SOCIAL = {
  follow: [
    (n) => `${n} entrou pra família do condomínio! Bem-vindo, meu bem, a síndica agradece.`,
    (n) => `Olha só, ${n} agora é morador oficial. Depois passa na portaria pra assinar o livro.`,
  ],
  share: [
    (n) => `${n} chamou a vizinhança toda pra cá? Pode chamar, aqui tem fofoca pra todo mundo.`,
    (n) => `Ô ${n}, espalhou a notícia do prédio, foi? Assim que eu gosto, propaganda de graça.`,
  ],
};
const PRONTAS_MONOLOGO = [
  'O 302 tá com o som alto de novo. Amanhã eu bato na porta dele com a ata da assembleia.',
  'Esse elevador faz um barulho que parece que vai desmontar. Quando trocarmos ele, eu choro de alegria.',
  'Seu Zé finge que dorme na portaria, mas ele ouve tudo. Eu sei porque ele me conta depois.',
  'A Dona Lourdes do 303 acha que sabe de tudo. Mal sabe ela que eu sei primeiro.',
  'Cachorro do 101 latiu a noite toda. O gato dele, pelo menos, dorme quietinho na janela.',
  'Fumaça de churrasco do 405 entrando pela minha janela... e eu aqui, só no cheiro.',
  'Reforma de prédio é assim: um dia tá lindo, no outro aparece um vazamento novo.',
  'Quem deixou o lixo fora da lixeira vai ouvir meu sermão no grupo do condomínio.',
  'Minha vassoura já conhece esse pátio de cor. Eu também, infelizmente.',
  'Assembleia de condomínio devia ser transmitida ao vivo, de tanta confusão que dá.',
  'O interfone toca, eu atendo, é engano. Toda vez. Eu já atendo reclamando.',
  'Quando a piscina ficar pronta, eu vou ser a primeira a entrar. Síndica tem prioridade.',
  'Garagem de prédio é um mistério: some vaga, aparece carro que ninguém conhece.',
  'Eu anoto tudo no caderninho: quem fez barulho, quem vazou, quem fugiu da taxa.',
  'Pintar essa fachada vai deixar o prédio com cara de rico. A gente finge que é.',
  'Vizinho bom é vizinho que avisa antes da festa. O 501 nunca avisa, mas a festa é boa.',
];
const PRONTAS_META = [
  (batida, nova) => `Conseguimos, minha gente! Vamos ${batida}! Agora o próximo passo é ${nova}.`,
  (batida, nova) => `Olha só que beleza: ${batida} já é realidade! Segura que agora vem ${nova}.`,
  (batida, nova) => `Eu tô emocionada! Meta batida pra ${batida}. E já aviso: o próximo é ${nova}.`,
];
const RECUSA_SALVE = [
  (n) => `Salve pra ninguém, ${n}. Já tenho vizinho demais me chamando no interfone.`,
  (n) => `${n}, eu não mando recado pra ninguém. Quem quiser, que apareça na portaria.`,
  (n) => `Manda você, ${n}. Minha boca é pra fofoca do prédio, não pra recado dos outros.`,
];

// ---------------- frases prontas do streamer (fallback sem IA)
const PRONTAS_STREAMER = {
  interfone: [
    'ihhh, {quem} chamou o entregador perdido de novo kkkk',
    'a tia já sabe que é encomenda errada, olha a cara dela hahaha',
  ],
  elevador: [
    'coitado do vizinho preso, {quem} kkkk a tia vai resolver na marra',
    'esse elevador quebra toda semana, eu não aguento hahaha',
  ],
  cachorro: [
    'o cachorro do 101 fugiu de novo, {quem} kkkk',
    'a tia atrás do cachorro com a vassoura é o auge hahaha',
  ],
  vazamento: [
    'ihhh, {quem}, a tia vai tomar banho de cano estourado kkkk',
    'guarda-chuva dentro do condomínio, só a Cida mesmo hahaha',
  ],
  churrasco: [
    'a tia reclamando mas dançando escondido, eu vi, {quem} kkkk',
    'ela quer é um espetinho, isso sim hahaha',
  ],
  festa: [
    'a tia no meio da pista, família! Quem diria kkkk',
    '{quem} botou a síndica pra dançar, eu não aguento hahaha',
  ],
  encomenda: [
    'chegou encomenda e a tia já quer abrir, {quem} kkkk',
    'ela conferindo a caixa como se fosse dela hahaha',
  ],
  meta: [
    'META BATIDA, família! A tia tá emocionada, olha isso!',
    'conseguimos! Esse condomínio vai ficar um luxo, família!',
  ],
  chat: ['a tia respondeu na lata kkkk', 'ela não deixa passar nada hahaha'],
  chegada: ['chegou gente nova no condomínio, família!', 'a tia já tá de olho em quem chegou kkkk'],
  monologo: ['a tia resmungando sozinha é meu programa favorito kkkk', 'ela sabe de tudo desse prédio, família hahaha'],
  geral: [
    'ihhh, {quem} se deu mal kkkk',
    'a tia não brinca em serviço hahaha',
    'eu avisei que ela ia implicar, {quem} kkkk',
  ],
};
// aceita a chave da cena, o rótulo ou os nomes antigos do protótipo
function chaveCenaStreamer(cena) {
  const c = String(cena || '').toLowerCase();
  if (CENAS[c]) return c;
  if (/interfone/.test(c)) return 'interfone';
  if (/elevador/.test(c)) return 'elevador';
  if (/cachorro|gato/.test(c)) return 'cachorro';
  if (/vazamento|cano/.test(c)) return 'vazamento';
  if (/churrasco/.test(c)) return 'churrasco';
  if (/festa|sal[aã]o/.test(c)) return 'festa';
  if (/encomenda/.test(c)) return 'encomenda';
  return '';
}
function fraseProntaStreamer(ctx) {
  const lista = PRONTAS_STREAMER[chaveCenaStreamer(ctx.cena)] || PRONTAS_STREAMER[ctx.tipo] || PRONTAS_STREAMER.geral;
  return daPilha('streamer:' + (chaveCenaStreamer(ctx.cena) || ctx.tipo || 'geral'), lista)
    .replaceAll('{quem}', limpaNome(ctx.nome, ctx.quem) || 'você');
}
const metaTexto = (meta) => {
  if (!meta) return contextoMeta();
  if (typeof meta === 'string') return meta.slice(0, 120);
  return `Meta da reforma: ${meta.nome || ''}, ${meta.pontos ?? ''} de ${meta.alvo ?? ''} pontos.`;
};
// uma reação do streamer ao contexto real (IA -> frase pronta contextualizada)
async function reagirStreamer(ctx) {
  const cena = chaveCenaStreamer(ctx.cena);
  const pedido = [
    `Cena acontecendo agora: ${cena ? CENAS[cena].rotulo + ' — ' + DESCRICAO_CENA[cena] : ctx.tipo || 'cena do condomínio'}.`,
    ctx.quem || ctx.nome ? `Quem fez acontecer foi ${limpaNome(ctx.nome, ctx.quem)}.` : '',
    ctx.comentario ? `Comentário do chat: "${String(ctx.comentario).slice(0, 120)}".` : '',
    ctx.falaCida ? `A Cida acabou de falar: "${String(ctx.falaCida).slice(0, 200)}".` : '',
    metaTexto(ctx.meta),
    'Reaja a isso como streamer, curto e natural.',
  ].filter(Boolean).join('\n');
  let texto = limpaFala(await chamaIA(PERSONA_STREAMER, pedido, 60), 16);
  const fonte = texto ? IA_NOME : 'pronta';
  if (!texto) texto = fraseProntaStreamer(ctx);
  return { texto, fonte, rindo: /kkk|haha|rsrs/i.test(texto) };
}
app.post('/streamer/reage', async (req, res) => {
  const ctx = {
    tipo: String(req.body?.tipo || 'cena').slice(0, 30),
    cena: String(req.body?.cena || '').slice(0, 80),
    quem: String(req.body?.quem || '').replace(/^@/, '').slice(0, 40),
    nome: String(req.body?.nome || '').slice(0, 40),
    comentario: String(req.body?.comentario || '').slice(0, 160),
    falaCida: String(req.body?.falaCida || '').slice(0, 240),
    meta: req.body?.meta,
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
// Cena tem prioridade e fura comentários (entre cenas, FIFO); no máximo 3
// cenas seguidas antes de um comentário, se houver comentário esperando.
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
  if (prioritarios.length && !(sessao.cenasSeguidas >= 3 && comentarios.length)) {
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
// reação do streamer: probabilidade + cooldown de 22 s (meta força)
async function talvezStreamer(ctx, chance, forcar = false) {
  if (!forcar && (Math.random() > chance || Date.now() - sessao.ultimoStreamer < 22000)) return;
  sessao.ultimoStreamer = Date.now();
  const { texto, rindo } = await reagirStreamer(ctx);
  await falaEespera({
    quem: 'streamer', texto, rindo,
    nome: ctx.nome || '', arroba: ctx.arroba || '', foto: ctx.foto || '',
    presenteImg: ctx.presenteImg || null, qtd: ctx.qtd || 0,
  });
}

// ---------------- textos da Cida (IA ou frase pronta)
async function textoCena(it) {
  const n = limpaNome(it.nome, it.arroba);
  const pedido = `${contextoMeta()}
Acabou de acontecer esta cena no prédio: ${DESCRICAO_CENA[it.cena]}.
Quem fez acontecer foi ${n}${it.qtd > 1 ? ` (caprichou, foram ${it.qtd} de uma vez)` : ''}, e isso somou ${it.pontos} pontos pra meta da reforma.
Fale com ${n} pelo nome: agradeça pelo carinho E/OU reclame da confusão, do jeitão ácido e fofoqueiro da síndica (pode citar um vizinho pelo apartamento se combinar). Até 26 palavras. Não diga o que ${n} mandou, nem nome de presente, e não peça nada. Não repita estas falas recentes: ${sessao.recentes.join(' | ') || 'nenhuma'}`;
  return limpaFala(await chamaIA(PERSONA_CIDA, pedido, 90), 26)
    || daPilha('cena:' + it.cena, PRONTAS_CENA[it.cena] || PRONTAS_CENA.encomenda)(n);
}
async function textoComentario(it) {
  const n = limpaNome(it.nome, it.arroba);
  if (RE_CUIDADO.test(it.texto)) {
    return `${n}, agora falando sério: você importa, viu? Procura alguém de confiança ou liga pro CVV, no 188. É de graça, a qualquer hora. Se cuida.`;
  }
  if (RE_SALVE.test(it.texto)) return daPilha('salve', RECUSA_SALVE)(n);
  let pedido = `${contextoMeta()}
Comentário de ${n}: "${it.texto}"
(Responda DIRETAMENTE essa pergunta ou pedido, com sentido e coerência com o que foi dito; nada de resposta evasiva. A graça vem do jeito fofoqueiro e ácido de síndica.)`;
  if (RE_FE.test(it.texto)) pedido += '\n(Fala de Deus/fé: responda com respeito e sinceridade, sem piada e sem ironia.)';
  if (sessao.fila.filter(i => i.tipo === 'comentario').length > 5) pedido += '\n(O chat está cheio: responda bem curto, até 15 palavras.)';
  if (sessao.recentes.length) pedido += `\nNão repita estas respostas recentes nem o começo delas: ${sessao.recentes.join(' | ')}`;
  return limpaFala(await chamaIA(PERSONA_CIDA, pedido, 90), 26)
    || daPilha('prontaComentario', PRONTAS_COMENTARIO)(n);
}
async function textoMeta(it) {
  const pedido = `A meta da reforma acabou de ser batida: agora vamos ${it.faseBatida}! ${it.nome ? `Quem ajudou a fechar foi ${limpaNome(it.nome, it.arroba)}.` : ''} A próxima fase é ${it.faseNova}. ${contextoMeta()}
Anuncie a conquista pra live, emocionada e fofoqueira do seu jeito, e já provoque o próximo passo da reforma. Até 26 palavras, sem pedir nada e sem nome de presente.`;
  return limpaFala(await chamaIA(PERSONA_CIDA, pedido, 90), 26)
    || daPilha('prontaMeta', PRONTAS_META)(it.faseBatida, it.faseNova);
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
      presenteImg: it.presenteImg || null, qtd: it.qtd || 1, pontos: it.pontos || 0,
      meta: metaPublica(),
    });
    console.log('Cena:', it.cena, '|', it.nome, 'x' + (it.qtd || 1), '|', it.pontos, 'pontos');
    await fim;
    const txt = await textoCena(it);
    anotaResposta(it, txt);
    await falaEespera({
      quem: 'cida', texto: txt, nome: it.nome, arroba: it.arroba || '', foto: it.foto || '',
      presenteImg: it.presenteImg || null, qtd: it.qtd || 1,
      feliz: it.cena === 'festa' || it.cena === 'churrasco',
    });
    await talvezStreamer(
      { tipo: 'cena', cena: it.cena, quem: it.arroba, nome: it.nome, foto: it.foto, falaCida: txt, presenteImg: it.presenteImg, qtd: it.qtd },
      .65,
    );
    return;
  }
  if (it.tipo === 'meta') {
    const txt = await textoMeta(it);
    await falaEespera({
      quem: 'cida', texto: txt, feliz: true,
      nome: it.nome || '', arroba: it.arroba || '', foto: it.foto || '',
    });
    await talvezStreamer(
      { tipo: 'meta', quem: it.arroba, nome: it.nome, foto: it.foto, falaCida: txt },
      1, true, // meta batida: o streamer sempre comemora junto
    );
    return;
  }
  if (it.tipo === 'comentario') {
    sessao.cenasSeguidas = 0;
    const txt = await textoComentario(it);
    anotaResposta(it, txt);
    await falaEespera({
      quem: 'cida', texto: txt, nome: it.nome, arroba: it.arroba || '', foto: it.foto || '',
      pergunta: it.texto,
    });
    await talvezStreamer(
      { tipo: 'chat', quem: it.arroba, nome: it.nome, foto: it.foto, comentario: it.texto, falaCida: txt },
      .30,
    );
    return;
  }
  if (it.tipo === 'chegada') {
    const txt = daPilha('chegada', PRONTAS_CHEGADA)(limpaNome(it.nome, it.arroba));
    await falaEespera({ quem: 'cida', texto: txt, nome: it.nome, arroba: it.arroba || '', foto: it.foto || '' });
    await talvezStreamer({ tipo: 'chegada', quem: it.arroba, nome: it.nome, foto: it.foto, falaCida: txt }, .25);
    return;
  }
  if (it.tipo === 'social') {
    const lista = PRONTAS_SOCIAL[it.socialTipo] || PRONTAS_SOCIAL.follow;
    const txt = daPilha('social:' + it.socialTipo, lista)(limpaNome(it.nome, it.arroba));
    await falaEespera({ quem: 'cida', texto: txt, nome: it.nome, arroba: it.arroba || '', foto: it.foto || '' });
    return;
  }
  if (it.tipo === 'monologo') {
    const txt = daPilha('monologo', PRONTAS_MONOLOGO);
    await falaEespera({ quem: 'cida', texto: txt, guardar: true });
    await talvezStreamer({ tipo: 'monologo', falaCida: txt }, .30);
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

// presente (real ou de teste): soma os pontos na hora, enfileira a cena e,
// depois dela, o anúncio de meta se alguma fase foi batida. Presentes iguais
// da mesma pessoa ainda esperando viram uma cena só (qtd/pontos somam).
function recebePresente({ cena, pontos, nome, arroba = '', foto = '', presenteImg = null, qtd = 1 }) {
  sessao.presenteRecente.set(String(arroba || nome).toLowerCase(), Date.now());
  if (sessao.presenteRecente.size > 1000) sessao.presenteRecente.clear();
  const anuncios = somarPontos(pontos, { nome, arroba, foto });
  const ja = sessao.fila.find(i => i.tipo === 'cena' && i.cena === cena && chavePessoa(i) === String(arroba || nome).toLowerCase());
  if (ja) { ja.qtd += qtd; ja.pontos += pontos; }
  else enfileira({ tipo: 'cena', cena, nome, arroba, foto, presenteImg, qtd, pontos });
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
function emitEstado() { io.emit('estado', { meta: metaPublica(), live: estadoLive() }); }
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
    const pontos = pontosDoPresente(giftName, moedas, qtd);
    console.log('Presente:', nome, '→', giftName, 'x' + qtd, '| cena', cena, '|', pontos, 'pontos');
    recebePresente({
      cena, pontos, nome, arroba, foto: fotoDe(d.user),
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
  'Dona Cida, o elevador quebrou de novo?',
  'boa noite Dona Cida, tudo bem?',
  'quem é o vizinho mais barulhento do prédio?',
  'a piscina vai ficar pronta quando?',
  'Dona Cida, me conta uma fofoca do 302',
];
let testeK = 0;
io.on('connection', (s) => {
  s.emit('estado', { meta: metaPublica(), live: estadoLive() });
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
    // Fish (padrão antigo): id comprido vira a voz da Cida nesta sessão
    if (typeof voz === 'string' && /^[a-z0-9-]{20,}$/i.test(voz.trim())) VOZES.cida.fish = voz.trim();
    const querVoz = voz !== false;
    const atual = telaVoz && io.sockets.sockets.get(telaVoz);
    if (querVoz && (!teste || !atual || atual.data.teste)) defineVoz(s.id);
    else s.emit('papel', { voz: s.id === telaVoz });
    s.emit('estado', { meta: metaPublica(), live: estadoLive() });
    s.emit('status', {
      texto: `Voz da Cida: ${vozPrincipal('cida')} · Voz do streamer: ${vozPrincipal('streamer')} · IA: ${IA_NOME}`,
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
  // testes: só da tela de teste e sem live ativa, para nada vazar pra live
  const podeTestar = () => s.data.teste && !conectadoLive;
  s.on('testeCena', (p) => {
    if (!podeTestar()) return;
    const cena = typeof p === 'string' ? p : p?.cena;
    if (!CENAS[cena]) return;
    recebePresente({
      cena, pontos: CENAS[cena].pontos, nome: 'Moradora Teste', arroba: 'teste',
      foto: fotoTeste('Moradora Teste'), presenteImg: null, qtd: 1,
    });
  });
  s.on('testeComentario', (p) => {
    if (!podeTestar()) return;
    const texto = String((typeof p === 'string' ? p : p?.texto) || COMENTARIOS_TESTE[testeK++ % COMENTARIOS_TESTE.length]).slice(0, 150);
    sessao.ultimoComentario = Date.now();
    enfileira({ tipo: 'comentario', nome: 'Moradora Teste', arroba: 'teste', foto: fotoTeste('Moradora Teste'), texto });
  });
  s.on('testeMeta', (p) => {
    if (!podeTestar()) return;
    const pontos = Math.max(-100000, Math.min(100000, Math.round(Number(p?.pontos ?? p) || 0)));
    enfileiraAnunciosMeta(somarPontos(pontos, { nome: 'Moradora Teste', arroba: 'teste', foto: fotoTeste('Moradora Teste') }));
  });
  s.on('testeResetMeta', () => { if (podeTestar()) resetMeta(); });
});

http.listen(PORT, () => console.log('Dona Cida Fofoqueira no ar na porta', PORT,
  '| IA:', IA_NOME, '| voz Cida:', vozPrincipal('cida'), '| voz streamer:', vozPrincipal('streamer'),
  TIKTOK_USERNAME ? '| live do env: @' + TIKTOK_USERNAME : ''));
