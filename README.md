# Dona Cida, a síndica do prédio — protótipo

Jogo interativo de live: a Dona Cida anda sozinha pelo condomínio, presentes
acionam cenas, meta coletiva no topo e um **streamer de máscara na facecam**
(canto inferior esquerdo) que reconhece a cena real e reage com voz e
inteligência próprias. Ela nunca pede presente, nunca promete nada e nunca
fala nome de presente.

## Como rodar

```sh
npm install
npm run build   # gera public/jogo.bundle.js (Three.js via esbuild)
npm start       # http://localhost:3000  (PORT muda a porta)
```

Teclas/botões **1–5** disparam as cenas de teste (interfone, elevador, gato
no telhado, vazamento, churrasco do vizinho). A caixinha de chat simula um
comentário. O botão **Voz** liga/desliga a voz no navegador (padrão desligado).

## O streamer mascarado (IA + voz própria)

Ele **não é pré-gravado**: a cada cena, o cliente manda o contexto real
(tipo de cena, quem mandou, fala da Cida, meta) para `POST /streamer/reage`
e o servidor gera **uma fala curta e natural** dele reagindo àquilo.

- **IA**: usa a chave do ambiente, nesta ordem: `GEMINI_API_KEY` (modelo
  `GEMINI_MODEL`, padrão `gemini-2.0-flash`) → `OPENAI_API_KEY` /
  `OPENAI_API_KEY_2` (modelo `OPENAI_MODEL`, padrão `gpt-4o-mini`).
  `max_tokens` pequeno (~60) e timeout curto. Sem chave ou com erro, cai para
  frases prontas contextualizadas (com o nome de quem mandou) — nunca trava.
- **Economia de crédito**: ele comenta ~65% das cenas, no máximo 1 fala a
  cada 22s, e comentários de chat só ~30% das vezes. Constantes `STREAMER`
  no topo de `src/jogo.js`.
- **Voz própria**: no protótipo, `speechSynthesis` com pitch/rate diferentes
  dos da Cida. Para a versão de verdade, cadastrar no Render uma voz separada:
  `FISH_API_KEY` + `FISH_VOICE_STREAMER` (id da voz jovem do streamer) ou
  `ELEVEN_API_KEY` + `ELEVEN_VOICE_STREAMER`. O endpoint `POST /streamer/voz`
  já existe como caminho pronto (responde 501 até ser ligado).
- **Corpo**: respiração/balanço, cabeça virando para os lados, aceno de
  cabeça, mãozinha acenando e tremidinha de risada acompanhando a fala.

## Variáveis para cadastrar no Render (versão de verdade)

| Variável | Para quê |
|---|---|
| `GEMINI_API_KEY` | IA do streamer (e depois, da Cida) |
| `OPENAI_API_KEY` / `OPENAI_API_KEY_2` | reserva de IA |
| `FISH_API_KEY` + `FISH_VOICE_STREAMER` | voz própria do streamer |
| `FISH_VOICE_ID` | voz da Dona Cida |
| `EULER_API_KEY` | conexão com a live do TikTok |

Nunca colocar valor de chave em código ou neste README.

## O que falta para virar jogo de verdade

1. Conexão com a live (Euler/TikTok): presentes e comentários reais no lugar
   dos botões/chat simulado, com foto e @ de quem mandou.
2. IA de comentários da Cida (mesma arquitetura do streamer) e voz Fish dela.
3. Ligar o TTS do streamer em `POST /streamer/voz`.
4. Mais cenas, fases da reforma do prédio e moradores com rotina.
5. Repositório no GitHub + serviço no Render (build do bundle no deploy).
