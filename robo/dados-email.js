/* Lê os snapshots do telão e devolve as peças por usuário e hora de cada atividade,
   já separadas por turno. Usado pela prévia (previa-email.js) e pelo envio (enviar-email.js). */
"use strict";
const fs = require("fs");
const path = require("path");
const E = require("./email");
const T = require("./turnos");

const RAIZ = path.join(__dirname, "..");

function diaOperacional(d) {
  d = new Date(d || Date.now());
  if (d.getHours() < 1) d.setDate(d.getDate() - 1);   // 00h–01h ainda é o dia anterior (T02 vai até 00h16)
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

// Cliente do Supabase com o mesmo login do robô (só leitura aqui).
async function cliente(cfg) {
  const BL = require("./banco-local"), modo = BL.modo(cfg);
  if (modo === "forcar" || (modo && BL.pendente(cfg))) return BL.criarCliente(cfg);   // banco no notebook (04/12)
  const ing = fs.readFileSync(path.join(RAIZ, "ingest.js"), "utf8");
  const url = /SUPABASE_URL\s*=\s*"([^"]+)"/.exec(ing)[1], key = /SUPABASE_ANON_KEY\s*=\s*"([^"]+)"/.exec(ing)[1];
  const sb = require("@supabase/supabase-js").createClient(url, key);
  const { error } = await sb.auth.signInWithPassword({ email: cfg.PROD_EMAIL, password: cfg.PROD_SENHA });
  if (error && modo && BL.restrito(error.message)) { BL.semear(cfg); return BL.criarCliente(cfg); }
  if (error) throw new Error("login no Produtividade: " + error.message);
  return sb;
}

// Usuários que não entram nas tabelas (apoio da liderança, por exemplo): EXCLUIR_USUARIOS no .env.
function semExcluidos(mapa, fora) {
  if (!fora || !fora.length) return mapa;
  const out = {};
  // a chave da armazenagem pode trazer a marca da reversa: compara só o usuário
  Object.keys(mapa || {}).forEach(function (u) { if (fora.indexOf(E.usuarioDaChave(u).trim().toUpperCase()) === -1) out[u] = mapa[u]; });
  return out;
}

// Cadastro de turnos do RH, lido da Base de Ativos (base_ativos) que o Admin do Produtividade atualiza: lista nova processada lá
// vale no próximo e-mail, sem gerar arquivo nem religar o robô. Se a leitura falhar, fica o cadastro que já estava na memória
// (turnos-wms.json ou a leitura anterior) e tenta de novo em 1 min.
let cadastroEm = 0;
async function atualizarCadastro(sb) {
  if (Date.now() - cadastroEm < 10 * 60 * 1000) return;
  try {
    const m = T.montarDeLinhas(await T.linhasDoBanco(sb));
    if (Object.keys(m.mapa).length) { E.definirCadastro(m.mapa, m.lista); cadastroEm = Date.now(); return; }
  } catch (e) { /* segue com o cadastro que já está na memória */ }
  cadastroEm = Date.now() - 9 * 60 * 1000;
}

// -> { sep:{T01,T02}, conf:{T01,T02}, exp:{T01,T02}, arm:{ADM,T02}, vazio }
async function carregar(sb, dia, excluir) {
  await atualizarCadastro(sb);
  const fora = String(excluir || "").split(",").map(function (x) { return x.trim().toUpperCase(); }).filter(Boolean);
  const q = await sb.from("dashboard_snapshots").select("pagina, dados").in("pagina", ["outbound", "inbound", "operacao"]);
  if (q.error) throw q.error;
  const pg = {}; (q.data || []).forEach(function (l) { pg[l.pagina] = l.dados || {}; });
  const out = pg.outbound || {}, inb = pg.inbound || {}, op = pg.operacao || {};
  const sep = semExcluidos(E.analiticoPorUsuario((out.separacao || {}).analitico, dia, ["checkout", "colmeia"]), fora);
  const conf = semExcluidos(E.somarEm(E.analiticoPorUsuario((out.conferencia || {}).analitico, dia, ["checkout"]), E.colmeiaPorUsuario(out.conferencia, dia)), fora);
  const exp = semExcluidos(E.expedicaoPorUsuario(op, dia), fora);
  const arm = semExcluidos(E.armazenagemPorUsuario(inb, dia), fora);
  // Hora da última exportação do WMS de cada relatório (dados.fontesEm, gravado pelo ingest.js):
  // vai no rodapé da tabela, para o líder saber até quando a última coluna está completa.
  const fe = function (pagina, cards) {
    const f = (pg[pagina] || {}).fontesEm || {};
    const hs = cards.map(function (c) { return f[c]; }).filter(Boolean);
    return hs.length ? Math.min.apply(null, hs) : null;      // o mais atrasado manda
  };
  const t = {
    sep: E.porTurno(sep, null, "T01"), conf: E.porTurno(conf, null, "T01"),
    exp: E.porTurno(exp, null, "T01"), arm: E.porTurno(arm, null, "ADM"),
    fontes: {
      sep: fe("outbound", ["up-separacao-analitica"]),
      conf: fe("outbound", ["up-conferencia-analitica", "up-conf-colmeia"]),
      exp: fe("operacao", ["up-kardex-geral"]),
      arm: fe("inbound", ["up-kardex-geral"])
    }
  };
  t.vazio = !Object.keys(sep).length && !Object.keys(conf).length && !Object.keys(exp).length && !Object.keys(arm).length;
  return t;
}

module.exports = { cliente: cliente, carregar: carregar, atualizarCadastro: atualizarCadastro, diaOperacional: diaOperacional, RAIZ: RAIZ };
