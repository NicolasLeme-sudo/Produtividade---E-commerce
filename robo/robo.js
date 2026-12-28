/* =========================================================================
   ROBÔ DE ENVIO — Produtividade E-commerce · Vulcabras
   -------------------------------------------------------------------------
   Vigia a pasta de downloads. Quando chega um relatório do WMS
   (Exportacao_....tsv), reconhece qual é pelas COLUNAS do cabeçalho e envia
   direto ao banco do Produtividade.

   O cálculo NÃO é reescrito aqui: este programa carrega o próprio ingest.js
   do site e chama a mesma função do botão "Enviar" do Abastecimento. Por isso
   os números são idênticos aos do site, e um ajuste de regra no ingest.js vale
   para os dois.

   Uso:
     npm start                     liga o vigia de pasta
     npm run teste -- ARQUIVO      reconhece e calcula, SEM gravar nada no banco
   ========================================================================= */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const BL = require("./banco-local");

const RAIZ = __dirname;
const TESTE = process.argv.includes("--teste");
const ENVIAR = process.argv.includes("--enviar");   // envia de verdade os arquivos passados (preencher dias que faltam)
const ARQ_LOG = path.join(RAIZ, "robo.log");
const ARQ_ESTADO = path.join(RAIZ, "estado.json");
const INTERVALO_MS = 5000;          // a cada 5 s olha a pasta
const EXTENSOES = [".tsv", ".txt", ".xlsx", ".xls", ".xlsb"];

/* ---------------- log ---------------- */
function log(msg) {
  const linha = new Date().toLocaleString("pt-BR") + "  " + msg;
  console.log(linha);
  if (!TESTE) try { fs.appendFileSync(ARQ_LOG, linha + "\n"); } catch (e) {}
}

/* ---------------- configuração (.env simples, sem biblioteca) ---------------- */
function lerEnv() {
  const arq = path.join(RAIZ, ".env"), cfg = {};
  if (!fs.existsSync(arq)) return cfg;
  fs.readFileSync(arq, "utf8").split(/\r?\n/).forEach(function (l) {
    const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);   // com dígito também: CANAL_OUT_T01, CANAL_IN_T02
    if (m) cfg[m[1]] = m[2].replace(/^["']|["']$/g, "");
  });
  return cfg;
}

/* ---------------- quais relatórios o robô reconhece (pelas colunas) ---------------- */
// id = o mesmo id do card do Abastecimento no site. "todas" = colunas que precisam existir.
const RELATORIOS = [
  { id: "up-separacao-analitica",   nome: "Separação Analítica",   todas: ["Usuário", "Região Destino", "Data/Hora Início", "Peças"] },
  { id: "up-conferencia-analitica", nome: "Conferência Analítica", todas: ["Conferênte", "Data/Hora Início", "Peças"] },
  { id: "up-conf-colmeia",          nome: "Conferência Colmeia",   todas: ["Operador", "Qtde Unitária Montada", "Qtde Volumes"] },
  { id: "up-kardex-geral",          nome: "Kardex",                todas: ["Local", "Tipo do Local", "Complementar", "Estoque Antes", "Usuário"] },
  { id: "up-acompanhamento-op",     nome: "Acompanhamento OP",     todas: ["Pedido de Venda", "Status da Nota Fiscal", "Classificação Tipo Pedido", "Cancelado Pelo ERP", "Qtde. Total de Produto"] },
  { id: "up-itens-nf-saida",        nome: "Itens de NF de Saída",  todas: ["Chave Acesso NF-e", "Pedido de Venda", "Produto", "Barra", "Qtde. Faturada"] },
  // Telão da Black (20/11/2026): Corte e Pula. Só alimentam estoque.black, que só as telas da Black leem.
  { id: "up-black-corte-tela",      nome: "Corte Físico (Black)",  todas: ["Nro. Onda", "Título da Onda", "idCorteFisico", "Data"] },
  { id: "up-black-corte-rel",       nome: "Relatório de Corte Físico (Black)", todas: ["Onda", "Pedido", "Qtde Corte", "Status", "Data Corte", "Data Resolução"] },
  { id: "up-black-ondas",           nome: "Ondas da colmeia (Black)", todas: ["idOnda", "Onda", "Configuração da Onda", "Qtde. Total de Produto", "Separado"] },
  { id: "up-black-acomp",           nome: "Acompanhamento da Separação (Black)", todas: ["Situação", "Região de Origem", "Região de Destino", "Onda", "Pedido de Venda"], manual: true },   // exportado à mão (onda > Acompanhamento) e solto em Downloads
  // Base de embalagem salva em Downloads toda semana: envia quando muda e NÃO tira o arquivo de lá.
  { id: "up-embalas",               nome: "Embalas",               todas: ["SKU", "Artigo", "MARCA"], naoMover: true },
];
// Relatórios que o robô conhece mas ainda não envia (nenhum por enquanto).
const IGNORADOS = [];

function normCol(s) { return String(s || "").replace(/^\uFEFF/, "").trim(); }
function cabecalhoDoArquivo(arq) {
  const ext = path.extname(arq).toLowerCase();
  if (ext === ".tsv" || ext === ".txt") {
    const fd = fs.openSync(arq, "r"), buf = Buffer.alloc(16384);
    const n = fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd);
    return buf.slice(0, n).toString("utf8").split(/\r?\n/)[0].split("\t").map(normCol);
  }
  const XLSX = require("xlsx");
  const wb = XLSX.readFile(arq, { sheetRows: 1 });
  const ws = wb.Sheets[wb.SheetNames[0]];
  return (XLSX.utils.sheet_to_json(ws, { header: 1 })[0] || []).map(normCol);
}
function identificar(arq) {
  const cab = cabecalhoDoArquivo(arq);
  const tem = function (lista) { return lista.every(function (c) { return cab.indexOf(c) !== -1; }); };
  const r = RELATORIOS.find(function (x) { return tem(x.todas); });
  if (r) return { rel: r, cab: cab };
  const ig = IGNORADOS.find(function (x) { return tem(x.todas); });
  return { ignorado: ig ? ig.nome : null, cab: cab };
}

/* ---------------- carrega o ingest.js do site num "navegador" mínimo ---------------- */
function arquivoComoFile(arq) {
  // Imita o File do navegador, que é o que o ingest.js recebe do <input type=file>.
  return {
    name: path.basename(arq),
    size: fs.statSync(arq).size,
    text: async function () { return fs.readFileSync(arq, "utf8"); },
    arrayBuffer: async function () { const b = fs.readFileSync(arq); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); },
  };
}
function carregarIngest(modoTeste, bancoLib) {
  const supabaseLib = bancoLib || require("@supabase/supabase-js");
  const inputs = {}, status = {};
  const elementoFalso = function (id) {
    return { id: id, hidden: false, textContent: "", className: "", value: "", innerHTML: "", style: {}, files: inputs[id] ? [inputs[id]] : [],
             set textContent2(v) {}, addEventListener: function () {}, querySelector: function () { return null; }, querySelectorAll: function () { return []; },
             classList: { add: function () {}, remove: function () {}, toggle: function () {} } };
  };
  const documento = {
    getElementById: function (id) {
      if (inputs[id]) return elementoFalso(id);
      if (/-status$/.test(id)) { const el = elementoFalso(id); status[id] = el; return el; }
      return null;
    },
    querySelector: function () { return null; },
    querySelectorAll: function () { return []; },
    createElement: function () { return elementoFalso("x"); },
    addEventListener: function () {},
  };
  const janela = { supabase: supabaseLib };
  const ctx = vm.createContext({
    window: janela, document: documento, XLSX: require("xlsx"), console: console,
    localStorage: { getItem: function () { return null; }, setItem: function () {}, removeItem: function () {} },
    setTimeout: setTimeout, clearTimeout: clearTimeout, setInterval: setInterval, clearInterval: clearInterval,
    fetch: fetch, Headers: Headers, Request: Request, Response: Response, URL: URL, URLSearchParams: URLSearchParams,
    TextEncoder: TextEncoder, TextDecoder: TextDecoder, Blob: Blob, FormData: FormData, AbortController: AbortController,
    CompressionStream: typeof CompressionStream !== "undefined" ? CompressionStream : undefined,
    DecompressionStream: typeof DecompressionStream !== "undefined" ? DecompressionStream : undefined,
    alert: function (m) { log("aviso do ingest: " + m); }, confirm: function () { return true; },
    navigator: { userAgent: "robo-envio" }, location: { href: "robo://", reload: function () {} },
    CACHE_SNAPSHOTS: !modoTeste,   // 03/12: não baixa de novo o snapshot que não mudou (cota de tráfego); no modo teste nada é gravado, então não guarda
  });
  ctx.globalThis = ctx; ctx.self = ctx;
  const codigo = fs.readFileSync(path.join(RAIZ, "..", "ingest.js"), "utf8");
  vm.runInContext(codigo, ctx, { filename: "ingest.js" });
  const cliente = vm.runInContext("supabaseClient", ctx);
  if (modoTeste) bloquearEscrita(cliente);
  return { ctx: ctx, cliente: cliente, api: janela.ProdutividadeIngest, inputs: inputs, status: status };
}
// Modo teste: lê do banco normalmente, mas nenhuma gravação sai do computador.
function bloquearEscrita(cliente) {
  const fromOriginal = cliente.from.bind(cliente);
  cliente.from = function (tabela) {
    const q = fromOriginal(tabela);
    ["insert", "upsert", "update", "delete"].forEach(function (m) {
      q[m] = function (dados) {
        const resumo = Array.isArray(dados) ? dados.length + " linha(s)" : (dados && dados.pagina ? "página " + dados.pagina + " · " + Object.keys(dados.dados || {}).join(", ") : "1 linha");
        log("   [teste] NÃO gravado: " + m + " em " + tabela + " (" + resumo + ")");
        const vazio = { data: null, error: null, select: function () { return vazio; }, single: function () { return Promise.resolve({ data: null, error: null }); }, then: function (ok) { return Promise.resolve({ data: null, error: null }).then(ok); } };
        return vazio;
      };
    });
    return q;
  };
  if (cliente.storage) cliente.storage.from = function () { return { upload: async function () { log("   [teste] NÃO enviado ao Storage"); return { data: null, error: null }; } }; };
}

/* ---------------- envio de um arquivo ---------------- */
let ingest = null;
// 04/12: banco restrito (cota) -> guarda no notebook (banco-local.js, SEM_BANCO=1) e confere o banco a cada 15 min.
const ESPERA_BANCO = 15 * 60 * 1000;
let tentouBanco = 0;
async function ingestLocal(cfg) {
  BL.semear(cfg, log);
  const ing = carregarIngest(TESTE, BL.lib(cfg));
  ing.local = true;
  log("Banco restrito: guardando no notebook (" + BL.pasta(cfg) + ")");
  return ing;
}
async function prepararIngest(cfg) {
  const modo = TESTE ? "" : BL.modo(cfg);
  // 28/12: com o telão pela Cloudflare, o notebook é o banco principal (a Cloudflare publica dele);
  // o Supabase vira secundário e recebe a cópia do espelho (ver "Espelho no Supabase" abaixo).
  if (modo === "1" && cfg.CF_URL) return (ingest && ingest.local) ? ingest : (ingest = await ingestLocal(cfg));
  if (ingest && !(ingest.local && modo === "1" && Date.now() - tentouBanco >= ESPERA_BANCO)) return ingest;
  if (modo === "forcar") return (ingest = await ingestLocal(cfg));
  const anterior = ingest, novo = carregarIngest(TESTE);
  if (!cfg.PROD_EMAIL || !cfg.PROD_SENHA) throw new Error("Preencha PROD_EMAIL e PROD_SENHA no arquivo .env");
  tentouBanco = Date.now();
  const r = await novo.cliente.auth.signInWithPassword({ email: cfg.PROD_EMAIL, password: cfg.PROD_SENHA });
  if (r.error) {
    if (modo && (BL.restrito(r.error.message) || BL.pendente(cfg))) return (ingest = anterior || await ingestLocal(cfg));
    ingest = null; throw new Error("Login do robô falhou: " + r.error.message);
  }
  if (modo && BL.pendente(cfg)) {
    try { await BL.voltar(cfg, novo.cliente, log); }
    catch (e) { log("ERRO ao voltar para o banco: " + e.message + " · sigo no notebook"); return (ingest = anterior || await ingestLocal(cfg)); }
  }
  ingest = novo;
  log("Conectado ao Produtividade como " + cfg.PROD_EMAIL + (TESTE ? " (modo teste: nada será gravado)" : ""));
  return ingest;
}
// Renova o login quando a sessão está vencida ou perto de vencer (o token dura 1 h; o refresh automático não aguentou ~18 h no ar).
async function garantirSessao(cfg, ing) {
  if (TESTE) return ing;
  try {
    const { data } = await ing.cliente.auth.getSession();
    const exp = data && data.session ? data.session.expires_at * 1000 : 0;
    if (exp - Date.now() > 5 * 60 * 1000) return ing;
    const r = await ing.cliente.auth.refreshSession();
    if (!r.error && r.data && r.data.session) return ing;
  } catch (e) { /* cai no novo login */ }
  log("   renovando o login do robô no banco");
  ingest = null;
  return await prepararIngest(cfg);
}
async function enviar(arq, cfg, repeticao) {
  const id = identificar(arq);
  if (!id.rel) {
    log((id.ignorado ? "Reconhecido, mas ainda não enviado (fase 2): " + id.ignorado : "Não reconhecido") + " · " + path.basename(arq) + (id.ignorado ? "" : " · colunas: " + id.cab.slice(0, 6).join(" | ")));
    return false;
  }
  // 07/12: cópia na central local (só com CENTRAL=1). Sem await de propósito: o banco local nunca segura a rodada.
  if (cfg.CENTRAL === "1" && !TESTE && !repeticao) {
    try { require("./central").guardar(cfg, arq, id.rel, log); } catch (e) { log("   Central: " + e.message); }
  }
  let ing = await prepararIngest(cfg);
  ing = await garantirSessao(cfg, ing);
  log("Enviando " + id.rel.nome + " · " + path.basename(arq) + " (" + Math.round(fs.statSync(arq).size / 1024) + " KB)");
  const t0 = Date.now();
  ing.inputs[id.rel.id] = arquivoComoFile(arq);
  try { await ing.api.processar(id.rel.id); } finally { delete ing.inputs[id.rel.id]; }
  const st = ing.status[id.rel.id + "-status"];
  const msg = st ? st.textContent : "";
  const ok = st && st.className.indexOf("erro") === -1 && /✓/.test(msg);
  // 26/11: depois de ~18 h no ar a sessão do robô no banco deixou de valer e TODA gravação falhou com "row-level security policy"
  // (o telão ficou parado de 08h45 às 10h36). Erro desse tipo = entra de novo e tenta mais uma vez.
  if (!ok && !repeticao && /row-level security|JWT|not authenticated|permission denied|401|restricted|exceed_egress/i.test(msg)) {
    log("   sessão do robô no banco inválida (" + msg.slice(0, 80) + ") · entrando de novo e reenviando");
    ingest = null;
    return enviar(arq, cfg, true);
  }
  log((ok ? "OK " : "ERRO ") + id.rel.nome + " em " + Math.round((Date.now() - t0) / 1000) + " s · " + msg);
  return ok;
}

/* ---------------- pedido mais antigo do OP (para o baixador) ---------------- */
// A regra (só pedidos em aberto) fica no ingest.js.
let ingestLeitura = null;
async function maisAntigoOp(arq) {
  const ing = ingest || ingestLeitura || (ingestLeitura = carregarIngest(true));
  return ing.api.maisAntigoOp(arquivoComoFile(arq));
}
// Guarda de frescor do baixador: a importação mais nova que veio no arquivo.
async function maisNovoOp(arq) {
  const ing = ingest || ingestLeitura || (ingestLeitura = carregarIngest(true));
  return ing.api.maisNovoOp(arquivoComoFile(arq));
}

/* ---------------- vigia de pasta ---------------- */
function lerEstado() { try { return JSON.parse(fs.readFileSync(ARQ_ESTADO, "utf8")); } catch (e) { return {}; } }
function salvarEstado(e) { try { fs.writeFileSync(ARQ_ESTADO, JSON.stringify(e, null, 1)); } catch (x) {} }

/* ---------------- limpeza automática (libera espaço no computador) ---------------- */
// Os dados já estão no banco: os arquivos enviados são só cópia. Apaga SÓ dentro de telao-enviados e robo\erros.
// telao-enviados: fica hoje + os 2 últimos dias trabalhados (dia trabalhado = dia com relatório na pasta).
const DIAS_TRABALHADOS = 2, DIAS_ERROS = 2, LOG_MAX = 5 * 1024 * 1024, LOG_MANTER = 1024 * 1024;
function diaLocal(ms) { const d = new Date(ms); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
function apagaForaDosDiasTrabalhados(pasta, qtd) {
  let n = 0, bytes = 0;
  if (!fs.existsSync(pasta)) return { n: 0, bytes: 0, inicio: null };
  const arqs = [];
  fs.readdirSync(pasta).forEach(function (nome) {
    const arq = path.join(pasta, nome);
    try { const st = fs.statSync(arq); if (st.isFile()) arqs.push({ arq: arq, st: st, dia: diaLocal(st.mtimeMs) }); } catch (e) {}
  });
  const hoje = diaLocal(Date.now());
  const anteriores = Array.from(new Set(arqs.map(function (a) { return a.dia; }))).filter(function (d) { return d < hoje; }).sort().reverse().slice(0, qtd);
  const manter = new Set([hoje].concat(anteriores));
  arqs.forEach(function (a) {
    if (manter.has(a.dia)) return;
    try { fs.unlinkSync(a.arq); n++; bytes += a.st.size; } catch (e) {}
  });
  return { n: n, bytes: bytes, inicio: anteriores.length ? anteriores[anteriores.length - 1] : hoje };
}
function apagaAntigos(pasta, dias) {
  const limite = Date.now() - dias * 24 * 3600 * 1000; let n = 0, bytes = 0;
  if (!fs.existsSync(pasta)) return { n: 0, bytes: 0 };
  fs.readdirSync(pasta).forEach(function (nome) {
    const arq = path.join(pasta, nome);
    try { const st = fs.statSync(arq); if (st.isFile() && st.mtimeMs < limite) { fs.unlinkSync(arq); n++; bytes += st.size; } } catch (e) {}
  });
  return { n: n, bytes: bytes };
}
function limpeza(cfg) {
  try {
    const a = cfg.PASTA ? apagaForaDosDiasTrabalhados(path.join(cfg.PASTA, "telao-enviados"), DIAS_TRABALHADOS) : { n: 0, bytes: 0, inicio: null };
    const b = apagaAntigos(path.join(RAIZ, "erros"), DIAS_ERROS);
    let logCortado = false;
    try {   // log grande: guarda só o final
      const st = fs.statSync(ARQ_LOG);
      if (st.size > LOG_MAX) { const buf = fs.readFileSync(ARQ_LOG); fs.writeFileSync(ARQ_LOG, buf.subarray(buf.length - LOG_MANTER)); logCortado = true; }
    } catch (e) {}
    // estado.json: esquece arquivos de antes dos dias guardados (ele só serve para não reenviar o mesmo arquivo)
    const est = lerEstado(), limite = new Date((a.inicio || diaLocal(Date.now() - 3 * 24 * 3600 * 1000)) + "T00:00:00").getTime(); let tirou = 0;
    Object.keys(est).forEach(function (k) { if (Date.parse(est[k]) < limite) { delete est[k]; tirou++; } });
    if (tirou) salvarEstado(est);
    const mb = (a.bytes + b.bytes) / 1048576;
    if (a.n || b.n || logCortado) log("Limpeza: " + a.n + " relatório(s) de antes dos " + DIAS_TRABALHADOS + " últimos dias trabalhados e " + b.n + " print(s) de erro com mais de " + DIAS_ERROS + " dias apagados" + (logCortado ? ", log encurtado" : "") + " · " + mb.toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + " MB liberados");
  } catch (e) { log("Limpeza não rodou: " + e.message); }
}

async function vigiar(cfg) {
  const pasta = cfg.PASTA;
  if (!pasta || !fs.existsSync(pasta)) throw new Error("Pasta não encontrada: " + pasta + " (confira PASTA no .env)");
  const destino = path.join(pasta, "telao-enviados");
  const mover = String(cfg.MOVER_ENVIADOS || "sim").toLowerCase() !== "nao";
  const inicio = Date.now(), tamanhos = {}, estado = lerEstado();
  const soDoRobo = !!cfg.WMS_USUARIO, DO_ROBO = /^Exportacao_[a-z]+_\d{6}\.tsv$/i;
  let ocupado = false;
  limpeza(cfg); setInterval(function () { limpeza(cfg); }, 6 * 3600 * 1000);   // ao ligar e a cada 6 h
  // Nome da aba: as chamadas ao PowerShell trocam o título da janela; reaplica a cada 30 s.
  const nomeAba = function () { process.title = "Robo do Telao"; };
  nomeAba(); setInterval(nomeAba, 30 * 1000);
  log("Vigiando " + pasta + " · baixe os relatórios do WMS normalmente. Ctrl+C para parar.");
  await prepararIngest(cfg);
  // Com usuário do WMS no .env, o robô também baixa os relatórios sozinho.
  // E-mails por hora para os canais do Teams: logo depois de cada rodada (dado fresco)
  // e de 5 em 5 min, que é quando saem os fechamentos de turno (14h20, 17h06, 23h24, 23h45).
  const emails = require("./enviar-email");
  let emailOcupado = false;
  const verEmails = async function (fimDeRodada) {
    if (emailOcupado || !cfg.CANAL_OUT_T01) return;
    emailOcupado = true;
    try { await emails.verificar(cfg, log, { fimDeRodada: fimDeRodada === true }); }
    catch (e) { log("ERRO nos e-mails: " + e.message); }
    // Produtividade por time, hora a hora, para cada líder (26/11, Black). Desligado em 02/12: só volta com EMAIL_TIMES=1 no .env.
    try { if (cfg.EMAIL_TIMES === "1") await require("./email-lideres").verificar(cfg, log, { fimDeRodada: fimDeRodada === true }); }
    catch (e) { log("ERRO nos e-mails: " + e.message); }
    finally { emailOcupado = false; }
  };
  setInterval(verEmails, 60 * 1000);   // de minuto em minuto: o fechamento não pode sair atrasado
  // Espelho no Supabase (28/12): o telão lê da Cloudflare; o site e o backup leem do Supabase. A cada 10 min manda
  // para o Supabase só as páginas que mudaram no notebook (gravação não conta na cota de tráfego). Falha nunca para o robô.
  if (!TESTE && BL.modo(cfg) === "1" && cfg.CF_URL) {
    let espelho = null, espOcupado = false;
    const espelhar = async function () {
      if (espOcupado) return; espOcupado = true;
      try {
        if (!espelho) {
          const cli = carregarIngest(false).cliente;
          const r = await cli.auth.signInWithPassword({ email: cfg.PROD_EMAIL, password: cfg.PROD_SENHA });
          if (r.error) throw new Error("login: " + r.error.message);
          espelho = cli;
        }
        await BL.espelhar(cfg, espelho, log);
      } catch (e) { espelho = null; log("Espelho no Supabase: " + e.message + " · telão segue pela Cloudflare"); }
      espOcupado = false;
    };
    setTimeout(espelhar, 60 * 1000); setInterval(espelhar, 10 * 60 * 1000);
  }
  // Telão pela Cloudflare (04/12, Supabase restrito): publica o que mudou no banco do notebook a cada 2 min (CF_URL no .env).
  if (cfg.CF_URL) {
    let cfOcupado = false;
    const cf = async function () {
      if (cfOcupado) return; cfOcupado = true;
      try { await require("./nuvem-cf").publicar(cfg, log); } catch (e) { log("ERRO na Cloudflare: " + e.message); }
      cfOcupado = false;
    };
    cf(); setInterval(cf, 2 * 60 * 1000);
  }
  if (cfg.WMS_USUARIO) {
    // Erro no baixador: tenta de novo em 1 min aqui mesmo (o robô só para quando você desliga).
    const ligarBaixador = function () {
      require("./baixar").iniciar(cfg, log, { maisAntigoOp: maisAntigoOp, maisNovoOp: maisNovoOp, aoFimDaRodada: function () {
        // alerta de produção fora dos times (26/11): um e-mail ao Nicolas; erro nunca atrapalha a rodada nem os e-mails dos canais
        if (cfg.EMAIL_TIMES === "1") require("./alerta-fora-time").verificar(cfg, log).catch(function (e) { log("   alerta fora dos times: " + e.message); });
        return verEmails(true);
      } })
        .catch(function (e) { log("ERRO no baixador: " + e.message + " · tento de novo em 1 min"); setTimeout(ligarBaixador, 60000); });
    };
    ligarBaixador();
  }
  setInterval(async function () {
    if (ocupado) return; ocupado = true;
    try {
      const nomes = fs.readdirSync(pasta).filter(function (n) { return EXTENSOES.indexOf(path.extname(n).toLowerCase()) !== -1; });
      for (const n of nomes) {
        const arq = path.join(pasta, n); let st;
        try { st = fs.statSync(arq); } catch (e) { continue; }
        const chave = n + "|" + st.size + "|" + st.mtimeMs;
        if (st.mtimeMs < inicio - 2 * 60 * 1000 || estado[chave]) continue;     // só arquivos novos (até 2 min antes de ligar)
        if (tamanhos[n] !== st.size) { tamanhos[n] = st.size; continue; }      // ainda baixando: espera o tamanho parar
        estado[chave] = new Date().toISOString(); salvarEstado(estado);
        // Com o baixador ligado, só envia os arquivos dele (Exportacao_<relatorio>_<hora>.tsv) e a Embalas:
        // relatório baixado à mão (ex.: para o Report) fica em Downloads, sem ir ao banco.
        if (soDoRobo && !DO_ROBO.test(n) && !(identificar(arq).rel || {}).naoMover && !(identificar(arq).rel || {}).manual) {
          log("Deixado em Downloads: " + n + " (baixado à mão; o robô só envia os arquivos que ele mesmo baixa)");
          continue;
        }
        let ok = false;
        try { ok = await enviar(arq, cfg); } catch (e) { log("ERRO ao enviar " + n + ": " + e.message); }
        // Arquivo do robô sai de Downloads mesmo com erro (ex.: vazio no começo do turno); Embalas fica.
        if ((ok || DO_ROBO.test(n)) && mover && !(identificar(arq).rel || {}).naoMover) {
          try { fs.mkdirSync(destino, { recursive: true }); fs.renameSync(arq, path.join(destino, n)); } catch (e) { log("Não consegui mover " + n + ": " + e.message); }
        }
      }
    } catch (e) { log("ERRO no vigia: " + e.message); }
    ocupado = false;
  }, INTERVALO_MS);
}

module.exports = { lerEnv: lerEnv, log: log, identificar: identificar, maisAntigoOp: maisAntigoOp, maisNovoOp: maisNovoOp, prepararIngest: prepararIngest, enviar: enviar };

/* ---------------- início ---------------- */
if (require.main === module) (async function () {
  const cfg = lerEnv();
  try {
    if (TESTE || ENVIAR) {
      const arqs = process.argv.slice(2).filter(function (a) { return a !== "--teste" && a !== "--enviar"; });
      if (!arqs.length) { console.log("Uso: npm run teste -- C:\\caminho\\Exportacao_123.tsv"); return; }
      for (const a of arqs) await enviar(path.resolve(a), cfg);
      process.exit(0);
    }
    // Só um robô por vez: um segundo (tarefa agendada + ligar na mão) duplicaria os envios.
    const trava = path.join(__dirname, "robo.lock");
    try {
      const pid = Number(fs.readFileSync(trava, "utf8"));
      if (pid && pid !== process.pid) { process.kill(pid, 0); log("Já tem um robô rodando (processo " + pid + "): este não liga."); process.exit(3); /* 3 = a janela deste fecha sozinha */ }
    } catch (e) { /* sem trava ou processo antigo já fechado: segue */ }
    fs.writeFileSync(trava, String(process.pid));
    process.on("exit", function () { try { if (fs.readFileSync(trava, "utf8") === String(process.pid)) fs.unlinkSync(trava); } catch (e) {} });
    await vigiar(cfg);
  } catch (e) { log("ERRO: " + e.message); process.exit(1); }
})();
