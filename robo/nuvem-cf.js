/* Telão pela Cloudflare (04/12): publica no Worker (cloudflare/worker.js) as partes do banco do notebook que o telão lê.
   Só envia o que mudou (o plano grátis do KV aceita 1.000 gravações por dia; aqui o teto é 900).
   .env: CF_URL=https://telao-dados.<conta>.workers.dev  CF_CHAVE=<ROBO_CHAVE do Worker>
   node nuvem-cf.js   -> publica uma vez e mostra o que enviou. */
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const BL = require("./banco-local");

const TETO_DIA = 900;
const enviados = {};

function ler(arq) { try { return JSON.parse(fs.readFileSync(arq, "utf8")); } catch (e) { return null; } }
function hoje() { const d = new Date(); return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate(); }

// O que o telão lê, já no formato das consultas dele (ver banco-cf.js).
function montar(dir) {
  const snaps = ler(path.join(dir, "dashboard_snapshots.json"));
  if (!snaps) return null;
  const pg = {}; snaps.forEach(function (l) { pg[l.pagina] = l; });
  const linha = function (p) { const l = pg[p]; return l ? [{ pagina: p, dados: l.dados, atualizado_em: l.atualizado_em }] : []; };
  const o = {
    "snap:outbound": linha("outbound"),
    "snap:inbound": linha("inbound"),
    "snap:operacao:resumo": pg.operacao ? { resumo: (pg.operacao.dados || {}).resumo || null, atualizado_em: pg.operacao.atualizado_em } : null,
    "snap:estoque:black": pg.estoque ? { black: (pg.estoque.dados || {}).black || null } : null,
  };
  ["competicao_times", "competicao_pontos", "competicao_hora_ouro"].forEach(function (t) { o["t:" + t] = ler(path.join(dir, t + ".json")) || []; });
  // por último: o telão só baixa de novo quando a meta muda
  o.meta = ["outbound", "inbound", "operacao"].filter(function (p) { return pg[p]; }).map(function (p) { return { pagina: p, atualizado_em: pg[p].atualizado_em }; });
  return o;
}

async function publicar(cfg, log) {
  if (!cfg.CF_URL || !cfg.CF_CHAVE) return 0;
  const dir = BL.pasta(cfg), arqEstado = path.join(path.dirname(dir), "cf-enviados.json");
  const objs = montar(dir);
  if (!objs) return 0;
  // hashes só na memória: ao religar o robô, publica tudo de novo (Worker novo ou apagado não fica sem dado)
  const est = ler(arqEstado) || {};
  // historico (28/12): total de cada dia (10 dias) para o Vigia Supabase avisar perto do limite de 1.000 gravações da Cloudflare
  est.hist = est.hist || {};
  if (est.dia !== hoje()) { if (est.dia) est.hist[est.dia] = est.gravacoes || 0; est.dia = hoje(); est.gravacoes = 0; }
  Object.keys(est.hist).sort().slice(0, -10).forEach(function (d) { delete est.hist[d]; });
  est.hash = enviados[cfg.CF_URL] = enviados[cfg.CF_URL] || {};
  let n = 0;
  for (const chave of Object.keys(objs)) {
    if (objs[chave] == null) continue;
    const corpo = JSON.stringify(objs[chave]);
    const h = crypto.createHash("sha1").update(corpo).digest("hex");
    if (est.hash[chave] === h) continue;
    if (est.gravacoes >= TETO_DIA) { if (log) log("Cloudflare: teto de " + TETO_DIA + " gravações do dia atingido; telão segue com o último dado"); break; }
    const r = await fetch(cfg.CF_URL.replace(/\/$/, "") + "/k/" + encodeURIComponent(chave), {
      method: "PUT", headers: { "X-Robo": cfg.CF_CHAVE, "Content-Type": "application/json" }, body: corpo,
      signal: AbortSignal.timeout(60000),
    });
    est.gravacoes++;
    if (!r.ok) throw new Error("Cloudflare " + chave + ": HTTP " + r.status + " " + (await r.text()).slice(0, 120));
    est.hash[chave] = h; n++;
  }
  fs.writeFileSync(arqEstado, JSON.stringify({ dia: est.dia, gravacoes: est.gravacoes, hist: est.hist }));
  if (n && log) log("Cloudflare: " + n + " parte(s) do telão publicada(s) · " + est.gravacoes + " gravação(ões) hoje");
  return n;
}

module.exports = { publicar: publicar, montar: montar };

if (require.main === module) {
  const robo = require("./robo"), cfg = robo.lerEnv();
  publicar(cfg, robo.log).then(function (n) { console.log("Publicadas: " + n); process.exit(0); })
    .catch(function (e) { console.error("FALHOU: " + e.message); process.exit(1); });
}
