// Mapa compartilhado (servidor + cliente) do jogo "Menino Lanche":
// qual presente do TikTok dispara qual cena, quantos kg cada cena soma
// (ou tira) no peso do menino e quais são as fases do peso até a meta.
// Módulo ESM puro (sem dependências): o servidor importa direto e o
// cliente importa no bundle (ou via GET /presentes-mapa.js).

// Cenas do jogo. `kg` = quilos que UMA unidade do presente soma no peso
// (negativo = ele emagrece). `rotulo` = nome curto da cena (cardápio na
// tela e prompts da IA). Ninguém FALA nome de presente: só a cena.
export const CENAS = {
  gigante:  { kg: 2,  rotulo: 'hambúrguer gigante', icone: '🍔' },
  chuva:    { kg: 5,  rotulo: 'chuva de batata frita', icone: '🍟' },
  trampolim:{ kg: 8,  rotulo: 'trampolim maluco', icone: '🤸' },
  salada:   { kg: -5, rotulo: 'salada gigante', icone: '🥗' },
  combo:    { kg: 20, rotulo: 'combo família', icone: '🍽️' },
  rei:      { kg: 40, rotulo: 'Hambúrguer Rei', icone: '👑' },
  lanche:   { kg: 1,  rotulo: 'lanche surpresa', icone: '🥪' },
};

// Peso do menino: começa magrinho, a meta é virar o Gordão (bola).
// Ao bater a meta, festa + plataforma quebra + nova rodada do zero.
export const PESO_INICIAL = 40;
export const PESO_META = 130;
export const FASES_PESO = [
  { nome: 'magrinho',     min: 40,  corCamiseta: '#22c55e', corShort: '#2563eb' },
  { nome: 'barriguinha',  min: 55,  corCamiseta: '#f59e0b', corShort: '#7c3aed' },
  { nome: 'gordinho',     min: 75,  corCamiseta: '#ef4444', corShort: '#0ea5e9' },
  { nome: 'gordão',       min: 100, corCamiseta: '#ec4899', corShort: '#16a34a' },
  { nome: 'bola',         min: 130, corCamiseta: '#a855f7', corShort: '#f97316' },
];
export function faseDoPeso(kg) {
  let idx = 0;
  for (let i = 0; i < FASES_PESO.length; i++) if (kg >= FASES_PESO[i].min) idx = i;
  return idx;
}

const normaliza = (s) => String(s || '')
  .toLowerCase()
  .normalize('NFD')
  .replace(/[̀-ͯ]/g, '')
  .trim();

// Presente conhecido -> cena dele. Qualquer outro presente vira 'lanche'
// (um lanche surpresa cai na plataforma), para nenhum agrado passar em branco.
export function cenaDoPresente(giftName) {
  const n = normaliza(giftName);
  if (/\b(rosa|rose)\b/.test(n)) return 'gigante';
  if (/finger heart/.test(n)) return 'chuva';
  if (/tiny dino|mini dino/.test(n)) return 'trampolim';
  if (/slow motion|caracol|snail/.test(n)) return 'salada';
  if (/capivara|capybara|capy/.test(n)) return 'combo';
  if (/chapeu e bigode|hat and mustache|mustache/.test(n)) return 'rei';
  return 'lanche';
}

// Kg que o presente soma no peso.
// - Conhecido: kg fixos da cena x quantidade (a sequência/streak já vem
//   somada em `qtd` pelo servidor).
// - Desconhecido (cena 'lanche'): proporcional às moedas, de 1 a 30 kg por
//   unidade (teto para um presente caríssimo não pular a rodada inteira).
export function kgDoPresente(giftName, moedas, qtd) {
  const q = Math.max(1, Math.floor(Number(qtd) || 1));
  const cena = cenaDoPresente(giftName);
  if (cena !== 'lanche') return CENAS[cena].kg * q;
  const m = Math.max(0, Math.floor(Number(moedas) || 0));
  return Math.min(30, Math.max(1, Math.ceil(m / 10))) * q;
}
