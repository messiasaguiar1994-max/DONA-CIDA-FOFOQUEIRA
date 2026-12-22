// Empacota os modelos .glb (binários) como texto base64 em public/modelos/,
// porque a ferramenta de push do GitHub só aceita arquivos de texto UTF-8.
// O jogo carrega SÓ os .b64 (ver carregaGLB64 em src/jogo.js); os .glb em
// public/models/ ficam apenas no PC de quem edita e estão no .gitignore.
//
// Uso:
//   node tools/empacota-modelos.mjs             gera os .b64 + indice.json
//   node tools/empacota-modelos.mjs --verificar confere os .b64 gerados
//                                               (decodificam p/ GLB válido?)
//
// Ao trocar/adicionar um modelo: coloque o .glb em public/models/, ajuste a
// lista INCLUIR abaixo se preciso, rode o script e commite os .b64 novos.
import { readFile, writeFile, mkdir, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const origem = path.join(raiz, 'public', 'models');
const destino = path.join(raiz, 'public', 'modelos');

// Só o que o jogo usa de verdade. Fora de propósito (tamanho):
// arvore_2/pinheiro_1 (arvore_1 varia escala/rotação/tom nas ilhas), as
// animações entediado/empolgado/vitoria/parado (fallback p/ clipes
// parecidos) e o menino/cabelo antigos com seus clipes de outro
// esqueleto (correndo/andando_feliz/tropecando) — o personagem agora
// é o Ortiz (Mixamo), com corrida_bebada/pulo_mutante/pulo_escudo.
const INCLUIR = [
  'ortiz', 'arvore_1',
  'anim/corrida_bebada', 'anim/pulo_mutante', 'anim/pulo_escudo',
  'anim/parado_feliz', 'anim/comemorando', 'anim/rindo', 'anim/palmas',
  'anim/susto', 'anim/equilibrando', 'anim/bravo',
  'anim/danca_galinha', 'anim/danca_samba', 'anim/danca_gangnam',
  'anim/caindo_no_ar', 'anim/aterrissando', 'anim/aterrissando_pesado',
  'anim/escorregando', 'anim/levantando',
];

const quebraLinhas = (b64) => b64.replace(/(.{100})/g, '$1\n').trimEnd() + '\n';

async function empacota() {
  // limpa o destino para não sobrar .b64 de modelo removido da lista
  if (existsSync(destino)) await rm(destino, { recursive: true });
  const indice = {};
  let totalGlb = 0, totalB64 = 0;
  for (const nome of INCLUIR) {
    const glb = await readFile(path.join(origem, `${nome}.glb`));
    if (glb.subarray(0, 4).toString('latin1') !== 'glTF') {
      throw new Error(`${nome}.glb não parece um GLB válido (magic bytes)`);
    }
    const texto = quebraLinhas(glb.toString('base64'));
    const alvo = path.join(destino, `${nome}.b64`);
    await mkdir(path.dirname(alvo), { recursive: true });
    await writeFile(alvo, texto, 'utf8');
    indice[nome] = {
      bytes: glb.length,
      sha256: createHash('sha256').update(glb).digest('hex').slice(0, 16),
    };
    totalGlb += glb.length;
    totalB64 += Buffer.byteLength(texto);
    console.log(`${nome}.b64  ${(glb.length / 1024).toFixed(0)} KB -> ${(Buffer.byteLength(texto) / 1024).toFixed(0)} KB`);
  }
  await writeFile(path.join(destino, 'indice.json'),
    JSON.stringify(indice, null, 1) + '\n', 'utf8');
  console.log(`\n${INCLUIR.length} modelos: ${(totalGlb / 1048576).toFixed(2)} MB de GLB -> ` +
    `${(totalB64 / 1048576).toFixed(2)} MB de base64 em public/modelos/`);
}

async function verifica() {
  const indice = JSON.parse(await readFile(path.join(destino, 'indice.json'), 'utf8'));
  let ok = 0;
  for (const [nome, info] of Object.entries(indice)) {
    const texto = await readFile(path.join(destino, `${nome}.b64`), 'utf8');
    const glb = Buffer.from(texto.replace(/\s+/g, ''), 'base64');
    const magic = glb.subarray(0, 4).toString('latin1');
    const hash = createHash('sha256').update(glb).digest('hex').slice(0, 16);
    if (magic !== 'glTF' || glb.length !== info.bytes || hash !== info.sha256) {
      throw new Error(`${nome}.b64 FALHOU: magic=${magic} bytes=${glb.length}/${info.bytes} hash=${hash}/${info.sha256}`);
    }
    ok++;
  }
  // nenhum .b64 órfão fora do índice
  const achados = [];
  const varre = async (dir, prefixo = '') => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (e.isDirectory()) await varre(path.join(dir, e.name), `${prefixo}${e.name}/`);
      else if (e.name.endsWith('.b64')) achados.push(prefixo + e.name.slice(0, -4));
    }
  };
  await varre(destino);
  const orfaos = achados.filter((n) => !(n in indice));
  if (orfaos.length) throw new Error(`.b64 fora do índice: ${orfaos.join(', ')}`);
  console.log(`OK: ${ok} arquivos .b64 decodificam para GLB válido (magic glTF, tamanho e hash conferem).`);
}

if (process.argv.includes('--verificar')) await verifica();
else await empacota();
