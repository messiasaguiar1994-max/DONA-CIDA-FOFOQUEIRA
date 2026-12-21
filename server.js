// Protótipo "Dona Cida, a síndica do prédio" + streamer de máscara com IA própria.
// O streamer RECONHECE a cena real: o cliente manda o contexto para
// POST /streamer/reage e aqui geramos UMA fala curta e natural dele.
// IA: Gemini (GEMINI_API_KEY) -> OpenAI (OPENAI_API_KEY / _2), modelo barato,
// poucos tokens, timeout curto. Sem chave/erro: frases prontas contextualizadas.
// Voz própria: ver README (FISH_VOICE_STREAMER / ELEVEN_VOICE_STREAMER);
// no protótipo, o navegador usa speechSynthesis com pitch próprio.
import express from 'express';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const app = express();
const aqui = path.dirname(fileURLToPath(import.meta.url));
app.use(express.json({ limit: '16kb' }));
app.use(express.static(path.join(aqui, 'public')));
app.get('/saude', (req, res) => res.json({
  ok: true,
  jogo: 'dona-cida-prototipo',
  iaStreamer: process.env.GEMINI_API_KEY ? 'gemini'
    : (process.env.OPENAI_API_KEY || process.env.OPENAI_API_KEY_2) ? 'openai' : 'frases prontas',
}));

const sorteia = (arr) => arr[Math.floor(Math.random() * arr.length)];

// Frases prontas contextualizadas (fallback sem chave / erro de IA).
// {quem} é trocado pelo nome de quem mandou.
const PRONTAS = {
  'interfone': [
    'ihhh, {quem} chamou o entregador perdido de novo kkkk',
    'a tia já sabe que é encomenda errada, olha a cara dela hahaha',
  ],
  'elevador quebrado': [
    'coitado do vizinho preso, {quem} kkkk a tia vai resolver na marra',
    'esse elevador quebra toda semana, eu não aguento hahaha',
  ],
  'gato no telhado': [
    'o gato aprontou de novo, {quem} kkkk',
    'a tia chamando o gato com a vassoura é o auge hahaha',
  ],
  'vazamento': [
    'ihhh, {quem}, a tia vai tomar banho de cano estourado kkkk',
    'guarda-chuva dentro do condomínio, só a Cida mesmo hahaha',
  ],
  'churrasco do vizinho': [
    'a tia reclamando mas dançando escondido, eu vi, {quem} kkkk',
    'ela quer é um espetinho, isso sim hahaha',
  ],
  'meta': ['META BATIDA, família! A tia tá emocionada, olha isso!'],
  'chat': ['a tia respondeu na lata kkkk', 'ela não deixa passar nada hahaha'],
  'abertura': ['salve, família! Hoje a tia tá impossível, já tô vendo kkkk'],
  'geral': [
    'ihhh, {quem} se deu mal kkkk',
    'a tia não brinca em serviço hahaha',
    'eu avisei que ela ia implicar, {quem} kkkk',
  ],
};
function frasePronta(ctx) {
  const lista = PRONTAS[ctx.cena] || PRONTAS[ctx.tipo] || PRONTAS.geral;
  return sorteia(lista).replaceAll('{quem}', ctx.quem || 'você');
}

function promptStreamer(ctx) {
  return [
    'Você é um streamer gamer brasileiro jovem, de máscara, assistindo à live do jogo da Dona Cida,',
    'uma síndica de prédio fofoqueira e ácida. Você reage à cena como quem está jogando junto:',
    'comentário CURTO (máximo 14 palavras), natural, zoeiro e carinhoso com a Cida, pode rir (kkkk/hahaha).',
    'NUNCA peça presente, NUNCA prometa nada, NUNCA fale nome de presente do TikTok, sem xingar.',
    `Cena acontecendo agora: ${ctx.cena || ctx.tipo || 'cena do condomínio'}.`,
    ctx.quem ? `Quem mandou foi @${ctx.quem}.` : '',
    ctx.comentario ? `Comentário do chat: "${String(ctx.comentario).slice(0, 120)}".` : '',
    ctx.falaCida ? `A Cida acabou de falar: "${String(ctx.falaCida).slice(0, 200)}".` : '',
    ctx.meta ? `Meta do condomínio: ${ctx.meta}.` : '',
    'Responda SÓ com a sua fala, sem aspas.',
  ].filter(Boolean).join('\n');
}

async function comTimeout(promessa, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try { return await promessa(ctrl.signal); } finally { clearTimeout(timer); }
}

async function falaGemini(ctx) {
  const chave = process.env.GEMINI_API_KEY;
  if (!chave) return null;
  const modelo = process.env.GEMINI_MODEL || 'gemini-2.0-flash';
  const r = await comTimeout((signal) => fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${chave}`,
    {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: promptStreamer(ctx) }] }],
        generationConfig: { maxOutputTokens: 60, temperature: .95 },
      }),
    }), 6000);
  if (!r.ok) return null;
  const j = await r.json();
  return j.candidates?.[0]?.content?.parts?.map(p => p.text).join('').trim() || null;
}

async function falaOpenAI(ctx) {
  const chave = process.env.OPENAI_API_KEY || process.env.OPENAI_API_KEY_2;
  if (!chave) return null;
  const r = await comTimeout((signal) => fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${chave}` },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
      max_tokens: 60, temperature: .95,
      messages: [{ role: 'user', content: promptStreamer(ctx) }],
    }),
  }), 6000);
  if (!r.ok) return null;
  const j = await r.json();
  return j.choices?.[0]?.message?.content?.trim() || null;
}

// Limpeza de segurança: nada de pedir presente / prometer / nome de presente.
function limpaFala(texto) {
  if (!texto) return null;
  const t = texto.replace(/^["“]|["”]$/g, '').trim().slice(0, 160);
  if (/manda (um |uma )?(presente|rosa)|rosquinha|capivara|tiny dino|finger heart|slow motion/i.test(t)) return null;
  return t || null;
}

app.post('/streamer/reage', async (req, res) => {
  const ctx = {
    tipo: String(req.body?.tipo || 'cena').slice(0, 30),
    cena: String(req.body?.cena || '').slice(0, 80),
    quem: String(req.body?.quem || '').replace(/^@/, '').slice(0, 40),
    comentario: String(req.body?.comentario || '').slice(0, 160),
    falaCida: String(req.body?.falaCida || '').slice(0, 240),
    meta: String(req.body?.meta || '').slice(0, 120),
  };
  let texto = null, fonte = 'pronta';
  try { texto = limpaFala(await falaGemini(ctx)); if (texto) fonte = 'gemini'; } catch { /* cai para o próximo */ }
  if (!texto) {
    try { texto = limpaFala(await falaOpenAI(ctx)); if (texto) fonte = 'openai'; } catch { /* idem */ }
  }
  if (!texto) texto = frasePronta(ctx);
  res.json({ texto, fonte, rindo: /kkk|haha|rsrs|😂|🤣/i.test(texto) });
});

// Voz própria do streamer (caminho pronto para o jogo de verdade):
// se houver FISH_API_KEY + FISH_VOICE_STREAMER (ou ElevenLabs equivalente),
// sintetiza aqui e devolve o áudio; senão responde 501 e o cliente usa
// speechSynthesis com pitch próprio. Não implementado no protótipo para
// não gastar crédito sem necessidade — ver README.
app.post('/streamer/voz', (req, res) => {
  const temVoz = (process.env.FISH_API_KEY && process.env.FISH_VOICE_STREAMER)
    || (process.env.ELEVEN_API_KEY && process.env.ELEVEN_VOICE_STREAMER);
  if (!temVoz) return res.status(501).json({ ok: false, motivo: 'sem voz configurada; usar speechSynthesis' });
  return res.status(501).json({ ok: false, motivo: 'TTS do streamer entra na versão de verdade (ver README)' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Dona Cida (protótipo) no ar na porta ${PORT}`));
