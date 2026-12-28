/* Banco no notebook (04/12): usado enquanto o Supabase do telão está restrito (cota de tráfego).
   Imita só a parte do cliente do Supabase que o ingest.js e os e-mails usam; cada tabela é um arquivo JSON.
   Os arquivos têm nomes de colaboradores: ficam FORA do repositório.

   .env: SEM_BANCO=1  -> tenta o banco; se estiver restrito, guarda no notebook; quando voltar, grava no banco o que mudou.
   node banco-local.js preparar   -> monta o banco local (backup + últimos relatórios guardados). Não toca no banco. */
"use strict";
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

const PADRAO_DIR = "C:\\Repositórios\\Robos\\banco-local-telao";
const BACKUPS = "C:\\Repositórios\\backup-supabase\\dumps";
const CHAVES = { dashboard_snapshots: "pagina", config_geral: "chave", base_ativos: "usuario_wms" };
const USUARIO = { id: null, email: "robo@notebook" };

function modo(cfg) { const v = String(process.env.SEM_BANCO || (cfg || {}).SEM_BANCO || ""); return v === "1" || v === "forcar" ? v : ""; }
function restrito(msg) { return /restricted|exceed_egress|quota/i.test(String(msg || "")); }
function pasta(cfg) { return process.env.BANCO_LOCAL_DIR || (cfg || {}).BANCO_LOCAL_DIR || PADRAO_DIR; }
function arqPendente(cfg) { return path.join(pasta(cfg), "pendente.json"); }
function pendente(cfg) { return fs.existsSync(arqPendente(cfg)); }
function ler(arq, padrao) { try { return JSON.parse(fs.readFileSync(arq, "utf8")); } catch (e) { if (e.code === "ENOENT") return padrao; throw e; } }
function gravar(arq, valor) {
  fs.mkdirSync(path.dirname(arq), { recursive: true });
  fs.writeFileSync(arq + ".tmp", JSON.stringify(valor));
  fs.renameSync(arq + ".tmp", arq);
}
function marcarPendente(cfg, pagina) {
  const p = ler(arqPendente(cfg), { desde: new Date().toISOString(), paginas: {} });
  p.paginas[pagina] = new Date().toISOString();
  gravar(arqPendente(cfg), p);
}

// Cria o banco local a partir do backup mais novo do telão (só se ainda não existir).
function semear(cfg, log) {
  const dir = pasta(cfg);
  if (fs.existsSync(path.join(dir, "dashboard_snapshots.json"))) return;
  const ult = fs.readdirSync(BACKUPS).filter(function (n) { return /^Telao-Produtividade_\d{4}-\d{2}-\d{2}$/.test(n); }).sort().pop();
  if (!ult) throw new Error("sem backup do telão em " + BACKUPS);
  const origem = path.join(BACKUPS, ult);
  fs.readdirSync(origem).filter(function (n) { return n.endsWith(".jsonl.gz"); }).forEach(function (n) {
    const linhas = zlib.gunzipSync(fs.readFileSync(path.join(origem, n))).toString("utf8").split("\n").filter(Boolean).map(function (l) { return JSON.parse(l); });
    const tabela = n.replace(".jsonl.gz", "");
    gravar(path.join(dir, tabela + ".json"), linhas);
    if (tabela === "dashboard_snapshots") gravar(path.join(dir, "semente.json"), linhas);
  });
  if (log) log("Banco no notebook criado a partir do backup " + ult + " em " + dir);
}

/* ---------------- cliente que imita o Supabase ---------------- */
function Consulta(cfg, tabela) {
  const arq = path.join(pasta(cfg), tabela + ".json");
  const q = { op: "select", cols: "*", filtros: [], ordem: [], faixa: null, unico: "", dados: null, opcoes: {}, retorna: null };
  const api = {
    select: function (c) { if (q.op === "select") q.cols = c || "*"; else q.retorna = c || "*"; return api; },
    insert: function (d) { q.op = "insert"; q.dados = d; return api; },
    upsert: function (d, o) { q.op = "upsert"; q.dados = d; q.opcoes = o || {}; return api; },
    update: function (d) { q.op = "update"; q.dados = d; return api; },
    delete: function () { q.op = "delete"; return api; },
    order: function (c, o) { q.ordem.push([c, !o || o.ascending !== false]); return api; },
    limit: function (n) { q.faixa = [0, n - 1]; return api; },
    range: function (a, b) { q.faixa = [a, b]; return api; },
    single: function () { q.unico = "single"; return api; },
    maybeSingle: function () { q.unico = "maybe"; return api; },
    then: function (ok, falha) { return Promise.resolve().then(executar).then(ok, falha); },
  };
  const filtro = function (teste) { return function (c, v) { q.filtros.push(function (l) { return teste(l[c], v); }); return api; }; };
  api.eq = filtro(function (a, v) { return String(a) === String(v); });
  api.neq = filtro(function (a, v) { return String(a) !== String(v); });
  api.in = filtro(function (a, v) { return v.map(String).indexOf(String(a)) !== -1; });
  api.gte = filtro(function (a, v) { return a >= v; });
  api.lte = filtro(function (a, v) { return a <= v; });
  api.gt = filtro(function (a, v) { return a > v; });
  api.lt = filtro(function (a, v) { return a < v; });

  function projetar(linha, cols) {
    if (cols === "*") return linha;
    const o = {};
    cols.split(",").forEach(function (p) {
      const m = /^\s*(?:(\w+):)?(\w+)(?:->(\w+))?\s*$/.exec(p);
      if (!m) throw new Error("banco local: coluna não suportada: " + p);
      const v = m[3] ? (linha[m[2]] || {})[m[3]] : linha[m[2]];
      o[m[1] || m[3] || m[2]] = v === undefined ? null : v;
    });
    return o;
  }
  function executar() {
    try {
      const linhas = ler(arq, []);
      const casa = function (l) { return q.filtros.every(function (f) { return f(l); }); };
      let saida;
      if (q.op === "select") saida = linhas.filter(casa);
      else {
        const novos = q.dados == null ? [] : JSON.parse(JSON.stringify([].concat(q.dados)));
        if (q.op === "delete") {
          saida = linhas.filter(casa);
          gravar(arq, linhas.filter(function (l) { return !casa(l); }));
        } else if (q.op === "update") {
          saida = linhas.filter(casa);
          saida.forEach(function (l) { Object.assign(l, novos[0]); });
          gravar(arq, linhas);
        } else {
          const chave = String(q.opcoes.onConflict || CHAVES[tabela] || "id").split(",");
          saida = novos.map(function (n) {
            const atual = q.op === "upsert" ? linhas.find(function (l) { return chave.every(function (k) { return n[k] !== undefined && String(l[k]) === String(n[k]); }); }) : null;
            if (atual) return Object.assign(atual, n);
            if (!CHAVES[tabela] && n.id === undefined) n.id = crypto.randomUUID();
            linhas.push(n);
            return n;
          });
          gravar(arq, linhas);
        }
        if (tabela === "dashboard_snapshots") saida.forEach(function (l) { marcarPendente(cfg, l.pagina); });
        if (!q.retorna && !q.unico) return { data: null, error: null };
      }
      q.ordem.slice().reverse().forEach(function (o) {
        saida = saida.slice().sort(function (a, b) { const x = a[o[0]], y = b[o[0]]; return (x > y ? 1 : x < y ? -1 : 0) * (o[1] ? 1 : -1); });
      });
      if (q.faixa) saida = saida.slice(q.faixa[0], q.faixa[1] + 1);
      const cols = q.op === "select" ? q.cols : q.retorna || "*";
      saida = saida.map(function (l) { return projetar(l, cols); });
      if (!q.unico) return { data: saida, error: null };
      if (saida.length > 1 || (q.unico === "single" && !saida.length)) return { data: null, error: { message: "banco local: " + saida.length + " linhas em " + tabela } };
      return { data: saida[0] || null, error: null };
    } catch (e) { return { data: null, error: { message: e.message } }; }
  }
  return api;
}
function criarCliente(cfg) {
  const sessao = function () { return { user: USUARIO, expires_at: Math.floor(Date.now() / 1000) + 3600 * 24 * 365 }; };
  const ok = async function () { return { data: { session: sessao(), user: USUARIO }, error: null }; };
  return {
    from: function (tabela) { return Consulta(cfg, tabela); },
    auth: { signInWithPassword: ok, getSession: ok, refreshSession: ok },
  };
}
function lib(cfg) { return { createClient: function () { return criarCliente(cfg); } }; }

/* ---------------- volta para o banco ---------------- */
// Grava no banco só os pedaços (chaves) dos snapshots que mudaram no notebook; o resto do banco fica como está.
// Antes de gravar, salva a cópia do que estava no banco. Só os snapshots voltam (cadastros continuam os do banco).
async function voltar(cfg, banco, log) {
  const dir = pasta(cfg), p = ler(arqPendente(cfg), null);
  if (!p) return 0;
  const selo = new Date().toISOString().replace(/[:.]/g, "-");
  const locais = ler(path.join(dir, "dashboard_snapshots.json"), []), semente = ler(path.join(dir, "semente.json"), []);
  const sessao = await banco.auth.getSession();
  const userId = sessao.data && sessao.data.session ? sessao.data.session.user.id : null;
  let n = 0;
  for (const pagina of Object.keys(p.paginas)) {
    const local = ((locais.find(function (l) { return l.pagina === pagina; }) || {}).dados) || {};
    const antes = ((semente.find(function (l) { return l.pagina === pagina; }) || {}).dados) || {};
    const mudou = Object.keys(local).filter(function (k) { return JSON.stringify(local[k]) !== JSON.stringify(antes[k]); });
    if (!mudou.length) continue;
    const r = await banco.from("dashboard_snapshots").select("dados").eq("pagina", pagina).maybeSingle();
    if (r.error) throw new Error("ler " + pagina + ": " + r.error.message);
    const dados = Object.assign({}, (r.data && r.data.dados) || {});
    gravar(path.join(dir + "-antes-da-volta", selo + "-" + pagina + ".json"), dados);
    mudou.forEach(function (k) { dados[k] = local[k]; });
    const g = await banco.from("dashboard_snapshots").upsert({ pagina: pagina, dados: dados, atualizado_em: new Date().toISOString(), atualizado_por: userId }, { onConflict: "pagina" });
    if (g.error) throw new Error("gravar " + pagina + ": " + g.error.message);
    log("Voltou para o banco: " + pagina + " · " + mudou.join(", "));
    n++;
  }
  fs.renameSync(dir, dir + "-enviado-" + selo);   // na próxima queda começa de um backup novo
  return n;
}

// Espelho (28/12): o notebook é o banco principal; copia para o Supabase as páginas que mudaram desde a última cópia.
// Os hashes ficam só na memória: ao religar o robô, a 1ª cópia manda todas as páginas.
const espelhados = {};
async function espelhar(cfg, banco, log) {
  const linhas = ler(path.join(pasta(cfg), "dashboard_snapshots.json"), []);
  const mudou = linhas.map(function (l) {
    return { l: l, h: crypto.createHash("sha1").update(JSON.stringify([l.dados, l.atualizado_em])).digest("hex") };
  }).filter(function (x) { return x.l.pagina && espelhados[x.l.pagina] !== x.h; });
  if (!mudou.length) return 0;
  const sessao = await banco.auth.getSession();
  const userId = sessao.data && sessao.data.session ? sessao.data.session.user.id : null;
  for (const x of mudou) {
    const g = await banco.from("dashboard_snapshots").upsert({ pagina: x.l.pagina, dados: x.l.dados, atualizado_em: x.l.atualizado_em || new Date().toISOString(), atualizado_por: userId }, { onConflict: "pagina" });
    if (g.error) throw new Error("gravar " + x.l.pagina + ": " + g.error.message);
    espelhados[x.l.pagina] = x.h;
  }
  if (log) log("Espelho no Supabase: " + mudou.map(function (x) { return x.l.pagina; }).join(", "));
  return mudou.length;
}

module.exports = { modo: modo, restrito: restrito, pasta: pasta, pendente: pendente, semear: semear, criarCliente: criarCliente, lib: lib, voltar: voltar, espelhar: espelhar };

/* ---------------- preparar o banco local ---------------- */
if (require.main === module) (async function () {
  if (process.argv[2] !== "preparar") { console.log("Uso: node banco-local.js preparar"); return; }
  process.env.SEM_BANCO = "forcar";   // nunca toca no banco de verdade
  const robo = require("./robo"), cfg = robo.lerEnv();
  semear(cfg, robo.log);
  const guardados = path.join(cfg.PASTA, "telao-enviados");
  const arqs = fs.readdirSync(guardados).map(function (n) {
    const m = /^Exportacao_(separacao|packing|colmeia|itensnf|op|kardex)_\d{6}\.tsv$/.exec(n);
    return m ? { arq: path.join(guardados, n), tipo: m[1], em: fs.statSync(path.join(guardados, n)).mtimeMs } : null;
  }).filter(Boolean).sort(function (a, b) { return a.em - b.em; });
  // o último de cada tipo antes das 04h de hoje (fecha o dia anterior) e o último de cada tipo (hoje)
  const corte = new Date(); corte.setHours(4, 0, 0, 0);
  const escolhidos = new Set();
  [arqs.filter(function (a) { return a.em < corte; }), arqs].forEach(function (lista) {
    const ult = {}; lista.forEach(function (a) { ult[a.tipo] = a; });
    Object.values(ult).forEach(function (a) { escolhidos.add(a); });
  });
  let falhas = 0;
  for (const a of Array.from(escolhidos).sort(function (x, y) { return x.em - y.em; })) {
    try { if (!(await robo.enviar(a.arq, cfg))) falhas++; } catch (e) { falhas++; robo.log("ERRO " + path.basename(a.arq) + ": " + e.message); }
  }
  console.log("Preparado: " + escolhidos.size + " arquivo(s), " + falhas + " com erro.");
  process.exit(0);
})().catch(function (e) { console.error("FALHOU: " + e.message); process.exit(1); });
