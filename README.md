# Dona Cida Fofoqueira

Jogo interativo de live do TikTok: a **Dona Cida**, síndica fofoqueira de um
prédio, anda pelo condomínio vigiando tudo. Comentários do chat ela responde
na lata (IA ou frases prontas), presentes disparam **cenas** do prédio
(interfone, elevador quebrado, cachorro no pátio, vazamento, churrasco do
vizinho, festa no salão, encomenda na portaria) e somam pontos na **meta
coletiva da reforma**. No canto da tela, um **streamer de máscara na facecam**
reage às cenas reais com inteligência e voz próprias — não é pré-gravado: ele
recebe o contexto (cena, quem mandou, fala da Cida, meta) e comenta na hora.

Regra de ouro dos dois personagens: **nunca pedem presente, nunca prometem
nada e nunca falam nome de presente**. Os presentes só viram cenas e pontos.

## Como rodar

```sh
npm install
npm run build   # gera public/jogo.bundle.js (Three.js via esbuild)
npm start       # http://localhost:3000  (PORT muda a porta)
```

- **Teste sem live:** abra `http://localhost:3000/?teste=1`. Os botões de
  teste disparam cenas (`testeCena`), comentários (`testeComentario`), pontos
  na meta (`testeMeta`) e zeram a meta (`testeResetMeta`). Os testes só
  funcionam na tela de teste e **sem live ativa**, para nada vazar pra live.
- **Live:** abra `http://localhost:3000/?user=@animacaobarata&auto=1`
  (troque pelo @ da conta) ou cadastre `TIKTOK_USERNAME` no ambiente — com a
  variável, o servidor conecta sozinho quando a primeira tela abre.
- Só **uma tela fala em voz alta** (a do OBS/LIVE Studio recebe `papel
  {voz:true}`); as outras ficam mudas para não dar eco. A tela de verdade
  ganha da tela de teste.
- Diagnóstico: `GET /saude` (IA, vozes, live, meta) e `GET /estado`
  (fila, meta e logs recentes).

## Presentes → cenas → pontos

O mapa vive em `presentes-mapa.js` (compartilhado servidor + cliente):

| Presente | Cena | Pontos (cada) |
|---|---|---|
| Rosa / Rose | 🔔 interfone (entregador perdido) | 5 |
| Finger Heart | 🛗 elevador quebrado | 25 |
| Tiny Dino | 🐶 cachorro no pátio | 50 |
| Slow Motion / caracol | 💦 vazamento | 150 |
| Capivara | 🍖 churrasco do vizinho | 495 |
| Chapéu e Bigode | 🎉 festa no salão | 1000 |
| qualquer outro | 📦 encomenda na portaria | proporcional às moedas (mín. 5, máx. 2500) |

Sequências (streak) contam uma vez só, com a quantidade somada. Os pontos
entram na meta **na hora**; a cena entra na fila com prioridade (fura
comentários, no máximo 3 cenas seguidas antes de um comentário esperando) e,
depois da animação, a Cida agradece/reclama nomeando quem mandou — e o
streamer reage em ~65% das cenas (no máximo 1 fala a cada 22 s; comentários
ele comenta ~30% das vezes).

## Meta da reforma

Fases em ordem, pontos zerando a cada fase (o excedente carrega pra próxima):

1. reformar a portaria — 1000
2. pintar a fachada — 2500
3. trocar o elevador — 4000
4. fazer a piscina — 6000
5. reformar o salão de festas — 8000

Depois da última fase o ciclo recomeça da primeira com os alvos **50%
maiores** a cada ciclo completo. Ao bater uma fase, o servidor emite `meta
{bateu:true}`, a Cida anuncia a conquista e o streamer comemora junto.

O estado `{faseIdx, pontos, total, ciclo}` fica salvo em arquivo JSON
(`META_FILE` ou `./meta-estado.json` ao lado do `server.js`), carregado ao
subir e salvo a cada mudança.

> ⚠️ **Persistência no Render free:** o disco é efêmero — a cada deploy ou
> reinício do serviço, o `meta-estado.json` volta ao que estava no
> repositório (ou some, se nunca foi commitado). Para a meta sobreviver entre
> lives no plano gratuito, as opções são: commitar o arquivo de tempos em
> tempos, usar um disco persistente pago do Render apontando `META_FILE` para
> ele, ou guardar o estado num serviço externo. Sem isso, a meta recomeça do
> zero a cada deploy.

## Variáveis de ambiente (Render)

Nunca colocar valor de chave em código ou neste README.

| Variável | Para quê |
|---|---|
| `GEMINI_API_KEY` | IA principal da Cida e do streamer (aceita várias chaves separadas por vírgula; chave que estoura o limite descansa) |
| `GEMINI_MODEL` | modelo Gemini (padrão `gemini-2.0-flash`) |
| `OPENAI_API_KEY` / `OPENAI_API_KEY_2` / `OPENAI_API_KEY_3` | IA reserva, em rodízio (chave sem crédito pausa 10 min) |
| `OPENAI_MODEL` | modelo OpenAI (padrão `gpt-4o-mini`) |
| `FISH_API_KEY` | voz Fish Audio (principal) |
| `FISH_VOICE_ID` | id da voz da Dona Cida na Fish |
| `FISH_VOICE_STREAMER` | id da voz jovem do streamer na Fish |
| `FISH_MODEL` | modelo Fish (padrão `s2.1-pro-free`) |
| `ELEVEN_API_KEY` | voz ElevenLabs (reserva da Fish) |
| `ELEVEN_VOICE_ID` / `ELEVEN_VOICE_STREAMER` | ids das vozes da Cida / do streamer na ElevenLabs |
| `ELEVEN_MODEL` | modelo ElevenLabs (padrão `eleven_flash_v2_5`) |
| `EULER_API_KEY` | assinatura da conexão com a live do TikTok (Euler) |
| `TIKTOK_USERNAME` | @ da live para conectar sozinho quando a tela abrir |
| `META_FILE` | caminho do arquivo da meta (padrão `./meta-estado.json`) |
| `MONOLOGO_SEG` | segundos de silêncio até a Cida resmungar sozinha (padrão 35; `0` desliga) |
| `PORT` | porta HTTP (o Render define sozinho) |

Sem nenhuma chave de IA, os dois usam frases prontas contextualizadas e o
jogo não trava. Sem Fish/Eleven, a voz cai para a Microsoft (Edge, grátis:
`pt-BR-FranciscaNeural` para a Cida, `pt-BR-AntonioNeural` mais rápido e
agudo para o streamer) e, se nem isso responder, para a voz do navegador.

## Protocolo socket.io (resumo)

- Cliente → servidor: `iniciar {usuario, teste, voz}`, `tocou {id}`,
  `cenaFim {id}`, testes `testeCena {cena}`, `testeComentario {texto}`,
  `testeMeta {pontos}`, `testeResetMeta {}`.
- Servidor → cliente: `status {texto, ok}`, `papel {voz}`, `estado {meta,
  live}`, `cena {id, cena, nome, arroba, foto, presenteImg, qtd, pontos,
  meta}`, `fala {id, quem:'cida'|'streamer', texto, audio, nome, arroba,
  foto, pergunta, presenteImg, qtd, rindo}`, `meta {meta, bateu, faseNova}`,
  `social {tipo:'like'|'share'|'follow', nome, arroba, foto, qtd}`.
- HTTP: `POST /streamer/reage {tipo, cena, quem, comentario, falaCida, meta}`
  → `{texto, fonte, rindo}`; `POST /streamer/voz {texto}` → `audio/mpeg`
  (ou 501 se nenhuma voz sintetizar); `GET /foto?u=...` (proxy só de hosts
  do TikTok), `GET /audio/:id`, `GET /presentes-mapa.js`.

## O que falta

1. **Modelos .glb da biblioteca** em `public/models/` (prédio, Cida,
   streamer, vizinhos, cachorro etc.) — o cliente espera os arquivos lá.
2. **Chaves cadastradas no Render** (tabela acima): no mínimo `EULER_API_KEY`
   para a live e uma chave de IA; vozes Fish da Cida e do streamer para o
   resultado final.
3. **Teste em live real** (presentes, streak, reconexão, eco de tela) e
   ajuste fino de tempos/cooldowns com o chat de verdade.
4. Persistência da meta entre deploys no Render (ver aviso acima).
