// Mapa compartilhado (servidor + cliente) do jogo "Dona Cida Fofoqueira":
// qual presente do TikTok dispara qual cena do condomínio, quantos pontos
// cada cena soma na meta da reforma e quais são as fases da meta.
// Módulo ESM puro (sem dependências): o servidor importa direto e o cliente
// importa no bundle (ou via GET /presentes-mapa.js).

// Cenas do jogo. `pontos` = pontos que UMA unidade do presente soma na meta.
// `rotulo` = nome curto da cena (cardápio na tela, prompts da IA).
export const CENAS = {
  interfone: { pontos: 5, rotulo: 'interfone', icone: '🔔' },
  elevador: { pontos: 25, rotulo: 'elevador', icone: '🛗' },
  cachorro: { pontos: 50, rotulo: 'cachorro no pátio', icone: '🐶' },
  vazamento: { pontos: 150, rotulo: 'vazamento', icone: '💦' },
  churrasco: { pontos: 495, rotulo: 'churrasco do vizinho', icone: '🍖' },
  festa: { pontos: 1000, rotulo: 'festa no salão', icone: '🎉' },
  encomenda: { pontos: 10, rotulo: 'encomenda', icone: '📦' },
};

// Fases da meta coletiva da reforma do prédio, na ordem.
// `alvo` é o alvo DA FASE (os pontos zeram quando a fase é batida e o
// excedente carrega para a próxima). Depois da última fase, o ciclo
// recomeça da primeira com os alvos 50% maiores a cada ciclo completo
// (ciclo 1: x1,5; ciclo 2: x2,25; e assim por diante) — ver server.js.
export const FASES_REFORMA = [
  { nome: 'reformar a portaria', alvo: 1000 },
  { nome: 'pintar a fachada', alvo: 2500 },
  { nome: 'trocar o elevador', alvo: 4000 },
  { nome: 'fazer a piscina', alvo: 6000 },
  { nome: 'reformar o salão de festas', alvo: 8000 },
];

const normaliza = (s) => String(s || '')
  .toLowerCase()
  .normalize('NFD')
  .replace(/[̀-ͯ]/g, '')
  .trim();

// Presente conhecido -> cena dele. Qualquer outro presente vira 'encomenda'
// (a Cida recebe uma encomenda na portaria), para nenhum agrado passar em branco.
export function cenaDoPresente(giftName) {
  const n = normaliza(giftName);
  if (/\b(rosa|rose)\b/.test(n)) return 'interfone';
  if (/finger heart/.test(n)) return 'elevador';
  if (/tiny dino|mini dino/.test(n)) return 'cachorro';
  if (/slow motion|caracol|snail/.test(n)) return 'vazamento';
  if (/capivara|capybara|capy/.test(n)) return 'churrasco';
  if (/chapeu e bigode|hat and mustache|mustache/.test(n)) return 'festa';
  return 'encomenda';
}

// Pontos que o presente soma na meta.
// - Conhecido: pontos fixos da cena x quantidade (a sequência/streak já vem
//   somada em `qtd` pelo servidor).
// - Desconhecido (cena 'encomenda'): proporcional às moedas do presente,
//   no mínimo 5 e no máximo 2500 por unidade, x quantidade. O teto evita
//   que um presente caríssimo sozinho pule várias fases da reforma.
export function pontosDoPresente(giftName, moedas, qtd) {
  const q = Math.max(1, Math.floor(Number(qtd) || 1));
  const cena = cenaDoPresente(giftName);
  if (cena !== 'encomenda') return CENAS[cena].pontos * q;
  const m = Math.max(0, Math.floor(Number(moedas) || 0));
  return Math.min(2500, Math.max(5, m)) * q;
}
