# Menino Lanche

Jogo interativo de live do TikTok em **tela vertical**: na parte de cima
(~1/3) fica o **streamer de máscara em facecam grande** (cadeira gamer,
fone com microfone, selo AO VIVO) **respondendo diretamente ao chat**,
nomeando quem comentou, e reagindo às cenas com IA e voz próprias; na
parte de baixo (~2/3) o **Ortiz pula sozinho de
plataforma flutuante em plataforma no céu colhendo hambúrgueres** e vai
engordando — magrinho (40 kg) → barriguinha (55) → gordinho (75) → gordão
(100) → bola (130 kg = meta). Ao bater a meta: festa com confete e dança,
a plataforma quebra com o peso, ele cai de bunda numa nuvem de poeira,
levanta e a rodada recomeça magrinho. **Quem responde os comentários do
chat é o streamer** (IA ou frases prontas, sempre nomeando a pessoa). O
**Ortiz não fala nada** (sem voz e sem balão): é só o personagem do jogo;
quem fala na live é somente o streamer, e só por voz (nenhum texto dele
nem do comentário aparece na tela). Presentes disparam cenas de comida que
somam (ou tiram) quilos. **Ninguém pede presente, promete recompensa nem fala
nome de presente** — os presentes só viram cenas e kg (filtro final no
servidor).

Em telas largas a coluna vertical 9:16 fica centralizada com fundo.

## Como rodar

```sh
npm install
npm run build   # gera public/jogo.bundle.js (Three.js via esbuild)
npm start       # http://localhost:3000  (PORT muda a porta)
```

- **Teste sem live:** abra `http://localhost:3000/?teste=1&auto=1`. Botões
  e teclas **1–6** disparam as cenas, há comentário simulado, **+10 kg** e
  **reset de peso**. Os testes só funcionam na tela de teste e **sem live
  ativa**, para nada vazar pra live.
- **Live:** abra `http://localhost:3000/?user=@animacaobarata&auto=1`
  (troque pelo @ da conta) ou cadastre `TIKTOK_USERNAME` no ambiente — com
  a variável, o servidor conecta sozinho quando a primeira tela abre.
  Parâmetros: `?user=&auto=1&teste=1&voz=&volume=0..1`. Sem `auto=1`,
  clique para liberar o som.
- Só **uma tela fala em voz alta** (a do OBS/LIVE Studio recebe
  `papel {voz:true}`); as outras animam mudas, para não sair eco. A tela
  que fala também conta os lanchinhos do piloto (`comeu`, frações de kg).
- Diagnóstico: `GET /saude` (ok/ia/fish/streamer/live/kg/fase) e
  `GET /estado` (fila, peso e logs recentes).

## Presentes → cenas → kg

O mapa vive em `presentes-mapa.js` (compartilhado servidor + cliente):

| Presente | Cena | Kg (cada) |
|---|---|---|
| Rosa / Rose | 🍔 hambúrguer gigante cai na plataforma | +2 |
| Finger Heart | 🍟 chuva de batata frita que ele cata correndo | +5 |
| Tiny Dino | 🤸 trampolim que joga ele longe catando hambúrgueres no ar | +8 |
| Slow Motion / caracol | 🥗 salada gigante que ele foge e tropeça | −5 |
| Capivara | 🍽️ combo família: mesa de lanches devorada | +20 |
| Chapéu e Bigode | 👑 Hambúrguer Rei do tamanho dele, abraçado e devorado | +40 |
| qualquer outro | 🥪 lanche surpresa | proporcional às moedas (1–30) |

Sequências (streak) contam uma vez só, com a quantidade somada. Os kg
entram no peso **na hora**; a cena entra na fila com prioridade (fura
comentários; depois de 1 cena, um comentário esperando entra antes da
próxima cena), o cardápio some durante a cena, e depois da animação o
**streamer sempre agradece/reage nomeando quem mandou**, com energia e
voz (velocidade/tom/volume no Fish/Eleven/Edge e no cliente)
proporcionais ao tamanho da cena: pequena = rápido e animado, média = mais animado,
grande/meta = bem agitado. Como a live ainda é pequena, **o streamer
cumprimenta pelo nome todo mundo que entra** (uma vez por pessoa na
mesma live; entradas seguidas se agrupam num cumprimento só nomeando
todos, e o cumprimento espera cena/comentário terminarem) e **responde
a todos os comentários** que passam nos filtros anti-spam, nomeando a
pessoa com cordialidade e gírias leves variadas; quem mandou presente
há pouco tem prioridade na fila de comentários. Ele incentiva o chat a engordar o Ortiz de forma
genérica, nunca pede presente nem fala nome de presente, e não repete
frases (memória das últimas 12 falas no prompt; frases prontas em
baralho por cena/intensidade). **Streamer acelerado**: sem cooldown
entre falas (`chatCooldownSeg: 0` no `/saude`), voz mais rápida em todas
as intensidades (Fish `latency: 'low'` e velocidade 1,18–1,38; fallbacks
acompanham), frases mais curtas (chat até 18 palavras, 12 com fila cheia;
cena até 14) e **pré-preparo em paralelo** — a IA e a voz das próximas
falas (até 3 da fila) são geradas enquanto a fala/cena atual toca, então
cumprimento e resposta saem praticamente na hora que chega a vez deles. Os lanchinhos das plataformas também
somam frações (hambúrguer +0,40 kg, batata +0,20, refri +0,15) e disparam
**sons ASMR reais** ao serem coletados: hambúrguer e batata têm som
próprio, refri alterna entre os dois; as cenas de comilança (hambúrguer
gigante/Rei/lanche surpresa, chuva de batata, trampolim e combo) também
tocam os ASMR acompanhando a ação, com no máximo 2 sons simultâneos,
variação leve de pitch/volume e volume reduzido enquanto o streamer fala.
Os MP3 ficam em texto base64 em `public/sons/*.b64`, baixados uma vez e
decodificados via Web Audio depois do desbloqueio de áudio.

## Peso persistente

Estado `{kg, rodada, totalKg}` em arquivo JSON (`META_FILE` ou
`./estado.json` ao lado do `server.js`), salvo com debounce e sincronizado
para telas novas. Nunca abaixo dos 40 kg iniciais; ao bater 130 kg o
servidor emite a festa e já zera para a rodada nova.

> ⚠️ **Persistência no Render free:** o disco é efêmero — a cada deploy ou
> reinício, o `estado.json` volta ao que estava no repositório (ou some).
> Para o peso sobreviver entre lives no plano gratuito: commitar o arquivo
> de tempos em tempos, usar disco persistente pago apontando `META_FILE`
> para ele, ou guardar o estado num serviço externo.

## Modelos 3D embutidos em base64 (`public/modelos/`, ~8,0 MB de texto)

A ferramenta de push do GitHub só aceita arquivos de texto UTF-8, então os
`.glb` (binários) **não vão para o repositório**: eles ficam em
`public/models/` só no PC de quem edita (estão no `.gitignore`) e o jogo
carrega as cópias em texto base64 de `public/modelos/*.b64` — o cliente
baixa, decodifica e faz `GLTFLoader.parse`, com cache no navegador
(chave com hash do `public/modelos/indice.json`) e progresso na tela de
carregamento. Se algo falhar, tudo segue nas pecinhas/procedural.

**Trocar ou adicionar um modelo:** coloque o `.glb` em `public/models/`
(mesmo nome), ajuste a lista `INCLUIR` em `tools/empacota-modelos.mjs` se
for modelo novo, rode `npm run modelos` e commite os `.b64` gerados.
`node tools/empacota-modelos.mjs --verificar` confere que cada `.b64`
decodifica para um GLB válido (magic `glTF`, tamanho e hash).

Por tamanho, ficaram fora do pacote: `arvore_2`/`pinheiro_1` (a
`arvore_1` varia escala/rotação/tom nas ilhas) e as animações
`entediado`/`empolgado`/`vitoria`/`parado` (usos caem em
`comemorando`/`parado_feliz`). Os `.glb` originais abaixo são a fonte:

- `menino.glb` — `homem_base_roupa_cinza` da biblioteca (mesh único
  `SuperHero_Male`, materiais `MI_Superhero_Male`/`MI_Eyes`/`MI_Hair_1`;
  ossos `root, pelvis, spine_01/02/03, neck_01, Head, clavicle_l/r,
  upperarm_l/r, lowerarm_l/r, hand_l/r` + dedos, `thigh_l/r, calf_l/r,
  foot_l/r, ball_l/r`). A roupa é tingida por altura do vértice
  (camiseta/shorts/tênis, cores por fase de peso) + camiseta/barriga/
  shorts/bochechas de pecinha. **Engordar**: escala X/Z progressiva de
  `spine_01/02/03, pelvis, thigh, calf, upperarm, lowerarm, Head` +
  escala não-uniforme do corpo — visivelmente bola nos 130 kg.
- `cabelo.glb` — `cabelo_repartido`, mesh ligado ao mesmo esqueleto,
  material castanho.
- `anim/*.glb` (18 clipes no pacote, um por arquivo, mesmos ossos —
  retarget direto por nome; deslocamento horizontal removido): `correndo`
  (pulo/corrida, mais lento quando gordão), `andando_feliz`, `tropecando`,
  `parado_feliz`, `comemorando`, `rindo`, `palmas`, `susto`,
  `equilibrando`, `bravo`, `danca_galinha`/`danca_samba`/`danca_gangnam`
  (sorteadas na festa e na cena grande), `caindo_no_ar`, `aterrissando`,
  `aterrissando_pesado`, `escorregando`, `levantando`. O que faltar cai no
  procedural.
- `arvore_1.glb` — nas ilhas variando escala (~1,5–1,85 de altura),
  rotação e tom de verde, para não cobrir menino/hambúrgueres.
- Sem algum arquivo, tudo segue nas **pecinhas** sem erro. O carregamento
  mostra progresso simples no overlay inicial. O hambúrguer é de código
  (peça-herói: pão dourado brilhante com gergelim 3D, alface ondulada,
  queijo escorrendo, carne texturizada, tomate, contorno, glow e
  partículas douradas) e é reaproveitado em todos os tamanhos/cenas.

O streamer da facecam é SVG caprichado (não o `homem_base_roupa_preta`):
uma segunda cena 3D na parte de cima era arriscada/feia sem teste visual;
o SVG respira, vira a cabeça, acena e treme de rir sincronizado com a voz.

## Variáveis de ambiente (Render)

Nunca colocar valor de chave em código ou neste README.

| Variável | Para quê |
|---|---|
| `GEMINI_API_KEY` | IA principal do streamer, única voz da live (respostas ao chat e reações; várias chaves por vírgula; chave que estoura o limite descansa 429/503) |
| `GEMINI_MODEL` | modelo Gemini (padrão `gemini-2.0-flash`) |
| `OPENAI_API_KEY` / `OPENAI_API_KEY_2` / `OPENAI_API_KEY_3` | IA reserva, em rodízio (chave sem crédito pausa 10 min) |
| `OPENAI_MODEL` | modelo OpenAI (padrão `gpt-4o-mini`) |
| `FISH_API_KEY` | voz Fish Audio (principal) |
| `FISH_VOICE_STREAMER` | id da voz natural do streamer na Fish (obrigatório junto do `FISH_API_KEY` para a voz Fish dele) |
| `FISH_MODEL` | modelo Fish (padrão `s2.1-pro-free`) |
| `ELEVEN_API_KEY` | voz ElevenLabs (reserva da Fish) |
| `ELEVEN_VOICE_STREAMER` | id da voz do streamer na ElevenLabs (reserva natural se a Fish faltar/falhar) |
| `ELEVEN_MODEL` | modelo ElevenLabs (padrão `eleven_flash_v2_5`) |
| `EULER_API_KEY` | assinatura da conexão com a live do TikTok (Euler, `signApiKey`) |
| `TIKTOK_USERNAME` | @ da live para conectar sozinho quando a tela abrir |
| `META_FILE` | caminho do arquivo do peso (padrão `./estado.json`) |
| `MONOLOGO_SEG` | segundos de silêncio até o streamer puxar assunto sozinho (padrão 35; `0` desliga) |
| `EDGE_VOICE_STREAMER` | voz Microsoft Edge do streamer (padrão `pt-BR-AntonioNeural`; velocidade/tom sobem com a intensidade da cena) |
| `PORT` | porta HTTP (o Render define sozinho) |

**Para o streamer responder ao chat com IA e voz natural**, cadastre no
Environment do serviço no Render, copiando os valores dos outros jogos
(ex.: Luga o Ovo / Tio Julius) sem colar chave em chat: `GEMINI_API_KEY`
(ou `OPENAI_API_KEY`) + `FISH_API_KEY` + `FISH_VOICE_STREAMER`. A reserva
de voz é `ELEVEN_API_KEY` + `ELEVEN_VOICE_STREAMER`. Confira em `GET
/saude`: `streamer.ia` mostra `gemini`/`openai` e `streamer.voz` mostra
`fish`/`eleven` quando está tudo certo (`streamer.respondeChat: true`).

Sem nenhuma chave de IA, o streamer usa frases prontas contextualizadas
(por cena e intensidade) e o jogo não trava. Sem Fish/Eleven, a voz cai
para a Microsoft (Edge, grátis, `streamer.voz: "microsoft-edge"`) e, se
nem isso responder, para a voz do navegador — sempre com
velocidade/tom/volume acompanhando a intensidade da cena.

## Protocolo socket.io (resumo)

- Cliente → servidor: `iniciar {usuario, teste, voz}`, `tocou {id}`,
  `cenaFim {id}`, `comeu {kg}` (só a tela que fala), testes
  `testeCena {cena}`, `testeComentario {texto}`, `testePeso {kg}`,
  `testeResetPeso {}` (aliases antigos `testeMeta`/`testeResetMeta`).
- Servidor → cliente: `status {texto, ok}`, `papel {voz}`,
  `estado {peso, live}`, `peso {peso, bateu, novaRodada}`,
  `cena {id, cena, nome, arroba, foto, presenteImg, qtd, kg, peso}`,
  `fala {id, quem:'streamer', texto, audio, nome, arroba, foto,
  presenteImg, qtd, rindo, intensidade:1|2|3}` (só o streamer fala),
  `social {tipo:'like'|'share'|'follow', nome, arroba, foto, qtd}`.
- HTTP: `POST /streamer/reage {tipo, cena, quem, comentario, kg, qtd,
  intensidade, peso}` → `{texto, fonte, rindo, intensidade}`;
  `POST /streamer/voz {texto, intensidade}` →
  `audio/mpeg` (ou 501); `GET /foto?u=...` (proxy só de hosts do TikTok),
  `GET /audio/:id`, `GET /presentes-mapa.js`, `GET /saude`, `GET /estado`.

## O que falta

1. **Repo/Render novos** para este jogo (ainda não criado) + chaves da
   tabela acima (no mínimo `EULER_API_KEY` para a live e uma chave de IA;
   voz Fish do streamer para o resultado final).
2. **Teste visual em tela de verdade** (proporções estimadas sem ver a
   tela): layout vertical, engordar do GLB, cabelo, acessórios sobre o
   corpo, árvores nas ilhas e tempos das cenas/animações.
3. Persistência do peso entre deploys no Render (ver aviso acima).
4. Teste em live real (presentes, streak, reconexão, eco de tela).
