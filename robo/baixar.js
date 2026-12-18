/* =========================================================================
   BAIXAR — exporta os relatórios do WMS sozinho (Google Chrome + Playwright)
   -------------------------------------------------------------------------
   Deixa 6 abas do WMS abertas, uma por relatório, cada uma com seu login e
   com os filtros preenchidos uma vez. A cada ciclo só aperta o botão de
   atualizar da tela e exporta o .tsv para a pasta PASTA. Quem envia ao banco
   é o vigia do robo.js (igual a quando a pessoa baixa na mão).

     Grupo rápido (a cada 5 min):  Separação · Packing Analítico · Colmeia
     Grupo lento  (a cada 10 min): Acompanhamento OP · Itens de NF · Kardex

   Ligado 24 h. Fora do horário de operação (emOperacao: seg–sáb a partir das 04h55,
   seg–sex até a rodada das 00h30, sábado até a das 22h30) só atualiza
   Acompanhamento OP e Itens de NF: a tela "Operação agora" do telão fica
   sempre em dia, inclusive no domingo.

   Refaz a aba (login + tela + filtros) quando: a data dos filtros muda
   (virada do dia; entre 00h e 01h a data inicial é ontem, por causa do T02),
   o pedido mais antigo do OP muda (Itens de NF) ou dá qualquer erro.

   Uso sozinho (teste):  npm run baixar -- --uma-vez
   Dias passados (preencher buracos, sem enviar):
     npm run baixar -- --uma-vez --de 27/10/2026 --ate 30/10/2026 --so separacao,packing --pasta C:\pasta
   Depois envie com:  node robo.js --enviar C:\pasta\*.tsv
   ========================================================================= */
"use strict";
const fs = require("fs");
const path = require("path");

const URL_WMS = "https://vulcaprd.seniorcloud.com.br/siltwms/";
const MIN = 60 * 1000;
const INTERVALO = { rapido: 5 * MIN, lento: 10 * MIN };
// Tempos folgados para o WMS cheio (12/11: Packing passou de 60 s carregando; atualizar do OP e Itens de NF passou de 30 s)
const ESPERA_ATUALIZAR_MS = 150000;  // atualização: Kardex levou 12 s em dia calmo, Colmeia passou de 18 s
const PAUSA_MS = 800;              // pausa entre cada ação: o WMS se perde com cliques rápidos
const ESPERA_ABRIR_MS = 180000;      // 1ª carga da aba (consulta do zero é mais lenta)
const ESPERA_EXPORTAR_MS = 180000;
const ESPERA_CLIQUE_MS = 90000;     // cliques e esperas sem tempo próprio (o padrão do Playwright é 30 s)
const PAUSA_LOGIN_FALHOU = 30 * MIN; // não insiste na senha errada (evita bloquear o usuário)
const PASTA_ERROS = path.join(__dirname, "erros");

/* ---------------- datas ---------------- */
function ddmmaaaa(d) {
  return String(d.getDate()).padStart(2, "0") + "/" + String(d.getMonth() + 1).padStart(2, "0") + "/" + d.getFullYear();
}
// --de/--ate (dd/mm/aaaa): baixa um período passado em vez de hoje.
function argumento(nome) { const i = process.argv.indexOf(nome); return i > 0 ? process.argv[i + 1] : null; }
function dataBR(s) { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s || ""); return m ? new Date(+m[3], +m[2] - 1, +m[1]) : null; }
const PERIODO = { de: dataBR(argumento("--de")), ate: dataBR(argumento("--ate")) };
const SO = argumento("--so") ? argumento("--so").split(",") : null;   // só estes relatórios (ids de TELAS)
// Demonstração: --rodadas N (levas seguidas no modo --uma-vez), --mostrar (traz para frente a aba que atualiza),
// --manter-abas (não fecha as abas no fim: o robô reaproveita quando ligar).
const RODADAS = Math.max(1, +argumento("--rodadas") || 1), MOSTRAR = process.argv.includes("--mostrar"), MANTER_ABAS = process.argv.includes("--manter-abas");
function hoje() { return PERIODO.ate || new Date(); }
// Entre 00h e 01h ainda pega o dia anterior (T02 vai até 00h16).
// incluirOntem: na 1ª rodada depois de ligar (modo contínuo), a data inicial volta até o dia da última rodada
// feita (ultima-rodada.txt) — completa o que rodou com o robô desligado (2º turno de ontem; numa segunda,
// desde sexta). Nunca menos que ontem nem mais que 10 dias. Da 2ª rodada em diante, só hoje.
let incluirOntem = false, inicioPrimeira = null;
const ARQ_ULTIMA = path.join(__dirname, "ultima-rodada.txt");
function diaOperacional(d) { d = new Date(d); if (d.getHours() < 1) d.setDate(d.getDate() - 1); d.setHours(0, 0, 0, 0); return d; }
function calcularInicioPrimeira() {
  const ontem = diaOperacional(new Date()); ontem.setDate(ontem.getDate() - 1);
  const limite = diaOperacional(new Date()); limite.setDate(limite.getDate() - 10);
  let d = ontem;
  try {
    const bruto = new Date(fs.readFileSync(ARQ_ULTIMA, "utf8").trim());
    const u = diaOperacional(bruto);
    if (!isNaN(u) && u < d) d = u;
    // 29/11: se já rodou hoje (a partir das 05h), o dia de ontem está fechado: religar não precisa voltar a ontem
    // (exportar 2 dias deixava a rodada lenta e estourava o tempo do WMS, atrasando o telão em 2 h).
    else if (!isNaN(u) && +u === +diaOperacional(new Date()) && bruto.getHours() >= 5) d = u;
  } catch (e) {}
  return d < limite ? limite : d;
}
// Horário de operação: seg–sáb a partir das 04h55; seg–sex até 00h30 da madrugada seguinte (T02 vai até 00h16);
// sábado até 22h30 (HE de sábado: 05h–22h, uma rodada depois das 22h pega o fim). Domingo: só a madrugada de sábado não conta.
// Black (27–29/11/2026): opera todos os dias, inclusive sábado e domingo, e a madrugada seguinte fecha o 2º turno (acaba 00h16).
const DIAS_BLACK = ["2026-11-27", "2026-11-28", "2026-11-29"];
function isoDia(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
function emOperacao(agora) {
  const d = new Date(agora || Date.now()), dia = d.getDay(), m = d.getHours() * 60 + d.getMinutes();
  const ontem = new Date(d); ontem.setDate(ontem.getDate() - 1);
  // As rodadas caem em :00 e :30; os limites passam um pouco disso para a rodada da virada ainda ser completa.
  if (m < 35) return (dia >= 2 && dia <= 6) || DIAS_BLACK.indexOf(isoDia(ontem)) !== -1;   // rodadas 00h00 e 00h30: fecham o 2º turno de seg–sex (acaba 00h16) e dos dias da Black
  if (m < 4 * 60 + 55) return false;
  if (DIAS_BLACK.indexOf(isoDia(d)) !== -1) return true;
  if (dia === 0) return false;
  if (dia === 6) return m < 22 * 60 + 35;                  // sábado: rodadas até 22h30 (HE vai até 22h)
  return true;
}
const SO_FORA_OPERACAO = ["op", "itensnf"];               // os dois relatórios da tela "Operação agora"

/* ---------------- guardas de frescor ----------------
   O robô pode rodar sem nenhum erro e mesmo assim exportar uma tela CONGELADA: em 18/11 a aba do OP
   estava presa no período que terminava em 16/11 e o arquivo chegava novinho a cada 30 min, com dados
   de dois dias antes. Não havia erro no log e o selo do telão ficava verde, porque ele mede a hora da
   ENTREGA e não a idade do CONTEÚDO. Estas duas guardas olham o conteúdo. ---------------- */
const DIAS_OP_PARADO = 2;      // OP sem nenhuma importação há 2+ dias corridos = aba presa num período velho
const RODADAS_IGUAIS = 3;      // mesmo arquivo 3 rodadas seguidas EM OPERAÇÃO = tela que não atualiza mais
function diasCorridos(ms) {
  const a = new Date(ms); a.setHours(0, 0, 0, 0);
  const b = new Date(); b.setHours(0, 0, 0, 0);
  return Math.round((b - a) / 86400000);
}
function marcarRodada() { try { fs.writeFileSync(ARQ_ULTIMA, new Date().toISOString()); } catch (e) {} }
// 11/12: o notebook dormiu em 10/12 às 19h14 com o robô vivo. Na volta a rodada foi só de hoje e o 2º turno de ontem ficou sem
// Kardex (expedição de 10/12: 6.262 pedidos no telão para 7.860 no Report). A recuperação só existia ao religar o robô.
// Dia anterior "aberto" = a última rodada completa foi num dia operacional anterior e antes do fim do 2º turno.
function diaAnteriorAberto() {
  let u; try { u = new Date(fs.readFileSync(ARQ_ULTIMA, "utf8").trim()); } catch (e) { return false; }
  if (isNaN(u) || +diaOperacional(u) >= +diaOperacional(new Date())) return false;
  if (u.getHours() < 1) return false;                          // rodou depois da meia-noite: o 2º turno (até 00h16) fechou
  if (u.getDay() === 6 && u.getHours() >= 22) return false;    // sábado: a HE vai até 22h
  return true;
}
function inicioDoDia() {
  if (PERIODO.de) return PERIODO.de;
  if (incluirOntem && inicioPrimeira) return new Date(inicioPrimeira);
  return diaOperacional(new Date());
}
function hora() {
  const d = new Date();
  return String(d.getHours()).padStart(2, "0") + String(d.getMinutes()).padStart(2, "0") + String(d.getSeconds()).padStart(2, "0");
}

/* ---------------- telas do WMS ---------------- */
// busca = o que digitar na busca do menu; item = texto do relatório no menu;
// refresh = botão redondo de 2 setas na barra do grid; filtros(page, estado) preenche a tela.
const ATUALIZAR_GRID = "#DynamicGrid_refresh";
const ATUALIZAR_NAVEGACAO = "#AdvancedNavegationBar_refresh";

async function datasParametros(page, idIni, idFim, ini, fim, rotIni, rotFim) {
  await preencher(page, idIni, ddmmaaaa(ini), rotIni);
  await preencher(page, idFim, ddmmaaaa(fim), rotFim);
  await page.getByRole("button", { name: "Executar" }).click();
}

const TELAS = [
  { id: "separacao", nome: "Separação", grupo: "rapido", busca: "anali", item: "Produtividade de Separação", refresh: ATUALIZAR_GRID,
    chave: function () { return ddmmaaaa(inicioDoDia()) + "-" + ddmmaaaa(hoje()); },
    filtros: function (p) { return datasParametros(p, "#ParametersDialog_data_inicio", "#ParametersDialog_data_fim", inicioDoDia(), hoje(), "DataInicial", "DataFinal"); } },
  { id: "packing", nome: "Packing Analítico", grupo: "rapido", busca: "anali", item: "Produtividade de Packing Anal", refresh: ATUALIZAR_GRID,
    chave: function () { return ddmmaaaa(inicioDoDia()) + "-" + ddmmaaaa(hoje()); },
    filtros: function (p) { return datasParametros(p, "#ParametersDialog_Data_Inicio", "#ParametersDialog_Data_Fim", inicioDoDia(), hoje()); } },
  { id: "colmeia", nome: "Colmeia", grupo: "rapido", busca: "colmeia", item: "Produtividade Montagem de", refresh: ATUALIZAR_GRID,
    chave: function () { return ddmmaaaa(inicioDoDia()) + "-" + ddmmaaaa(hoje()); },
    filtros: function (p) { return datasParametros(p, "#ParametersDialog_dataInicio", "#ParametersDialog_dataFim", inicioDoDia(), hoje()); } },
  // O Itens de NF vem ANTES do OP: assim, quando o OP chega, a marca dos pedidos novos já está gravada
  // (sem a fatia "Sem marca"). A data inicial do Itens de NF sai do OP anterior.
  { id: "itensnf", nome: "Itens de NF", grupo: "lento", busca: "itens de nf", item: "Itens de NF de Saida", refresh: ATUALIZAR_GRID,
    chave: function (st) { return ddmmaaaa(inicioItensNf(st)) + "-" + ddmmaaaa(hoje()); },
    filtros: function (p, st) { return datasParametros(p, "#ParametersDialog_dataInicio", "#ParametersDialog_dataFim", inicioItensNf(st), hoje()); } },
  { id: "op", nome: "Acompanhamento OP", grupo: "lento", busca: "acompanhamento", item: "Acompanhamento Saida por",
    itemSeletor: '[id$="NavigationView_tree-ItemAcompanhamentoSaidaporNotaFiscal"]', refresh: ATUALIZAR_NAVEGACAO,
    // A chave leva o DIA de propósito. O "30 dias" do WMS é resolvido no momento em que o filtro é
    // aplicado e vira um intervalo fixo na tela: a aba montada no dia X fica presa em [X-30, X] e o
    // botão atualizar só recarrega esse mesmo intervalo. Com a chave fixa "30dias" a aba nunca era
    // refeita, então pedido processado sumia mas nenhum pedido novo entrava — em 18/11 o OP ainda
    // mostrava a importação de 16/11 e o telão exibia 662 itens, todos "há 2+ dias úteis". Com o dia
    // na chave, a aba é refeita uma vez por dia e o período volta a terminar em hoje.
    chave: function () { return "30dias-" + ddmmaaaa(hoje()); },
    filtros: async function (p) {
      // A tela já carrega pedidos ao abrir: mexer antes disso dá erro no WMS ("reading 'refresh'").
      for (let t = 1; ; t++) {
        try {
          await esperarCarregar(p, ESPERA_ABRIR_MS);
          await p.getByRole("button", { name: "Período" }).click();
          await p.getByRole("link", { name: "30 dias" }).click();
          await esperarCarregar(p, ESPERA_ABRIR_MS);
          await p.getByRole("button", { name: "Exibir" }).click();
          await p.getByRole("link", { name: "Todas" }).click();
          await esperarCarregar(p, ESPERA_ABRIR_MS);
          if (await fecharAvisoErro(p)) throw new Error("WMS mostrou erro no filtro do OP");
          return;
        } catch (e) {
          await fecharAvisoErro(p);
          await p.keyboard.press("Escape").catch(function () {});
          if (t >= 2) throw e;
          await p.waitForTimeout(3000);
        }
      }
    } },
  { id: "kardex", nome: "Kardex", grupo: "lento", busca: "kardex", item: "Kardex de Endereço", refresh: ATUALIZAR_NAVEGACAO,
    chave: function () { return ddmmaaaa(inicioDoDia()) + "-" + ddmmaaaa(hoje()); },
    filtros: async function (p) {
      // Ao abrir, o WMS mostra sozinho a janela "Seleção de produto": fecha antes do depositante.
      const produto = p.locator('.x-window:visible:has-text("Seleção de produto")');
      try { await produto.first().waitFor({ timeout: 8000 }); } catch (e) {}
      if (await produto.count()) {
        await produto.first().getByRole("button", { name: "Cancelar" }).click();
        await produto.first().waitFor({ state: "hidden", timeout: 10000 }).catch(function () {});
      }
      // Depositante VULCABRAS AZALEIA - SP
      await p.getByRole("button", { name: "Filtrar Depositante" }).click();
      const busca = p.locator("#SearchTriggerWindowRemote_searchTextField:visible");
      await busca.waitFor({ timeout: 15000 });
      // A lista às vezes não carrega no 1º Enter ("Dados não carregados inicialmente"): tenta até 3 vezes.
      const azaleia = p.getByText("VULCABRAS AZALEIA - SP", { exact: false }).first();
      for (let t = 1; ; t++) {
        await p.waitForTimeout(1000);
        await busca.click();
        await busca.press("Enter");
        try { await azaleia.waitFor({ timeout: 15000 }); break; }
        catch (e) { if (t >= 3) throw new Error("Lista de depositantes não carregou (3 tentativas)"); }
      }
      await azaleia.click();
      await p.getByRole("button", { name: "Selecionar" }).click();
      // Espera a tela carregar com o depositante; antes disso o filtro de data não é aplicado.
      await p.waitForTimeout(2000);
      await esperarCarregar(p, ESPERA_ABRIR_MS);
      // Período = hoje
      await p.getByRole("button", { name: "Período" }).click();
      await p.getByRole("link", { name: "Período" }).click();
      await preencher(p, "#A_dataInicial", ddmmaaaa(inicioDoDia()));
      await preencher(p, "#A_dataFinal", ddmmaaaa(hoje()));
      await p.getByRole("button", { name: "Salvar" }).click();
      await p.waitForTimeout(2000);
      await esperarCarregar(p, ESPERA_ABRIR_MS);
    } },
  // ---- Telão da Black (20/11/2026): Corte e Pula. Grupo "black": roda DEPOIS do "lento" (os e-mails das :05 não esperam por ele)
  // e só no horário de operação. Os arquivos só alimentam estoque.black, que só as telas da Black leem.
  { id: "cortetela", nome: "Corte Físico", grupo: "black", busca: "corte", itemPapel: { role: "treeitem", name: "Corte Físico", exact: true }, refresh: ATUALIZAR_GRID,
    semGuardaIgual: true,
    chave: function () { return ddmmaaaa(hoje()); },
    filtros: async function (p) { await esperarCarregar(p, ESPERA_ABRIR_MS); } },
  { id: "corterel", nome: "Relatório de Corte Físico", grupo: "black", busca: "corte", itemPapel: { role: "treeitem", name: "Relatório de Corte Físico" }, refresh: ATUALIZAR_GRID,
    semGuardaIgual: true,
    // 26/11: a data inicial é sempre a do corte mais antigo que está na tela Corte Físico (robô lê o arquivo dela logo antes, na mesma rodada);
    // sem corte pendente, só hoje. Se o corte mais antigo mudar, a chave muda e o robô refaz o filtro.
    chave: function (st) { return ddmmaaaa(inicioRelCorte(st)) + "|" + ddmmaaaa(hoje()); },
    filtros: function (p, st) { return datasParametros(p, "#ParametersDialog_Data_Inicio", "#ParametersDialog_Data_Termino", inicioRelCorte(st), hoje()); } },
  { id: "ondas", nome: "Gerenciador de Expedição", grupo: "black", busca: "gerenciador", item: "Gerenciador de Expedição", refresh: ATUALIZAR_NAVEGACAO,
    semGuardaIgual: true,
    chave: function () { return ddmmaaaa(hoje()); },
    // A grade fica num iframe (nome muda a cada abertura): acha o que tem o filtro da onda. Ondas da COLMEIA ainda não separadas.
    filtros: async function (p) {
      let fr = null;
      for (let t = 0; t < 40 && !fr; t++) {   // 28/11: o gerenciador passou a demorar mais de 36 s para carregar; espera até 2 min
        for (const f of p.frames()) { if (await f.locator("#filter-CONFIGURACAOONDA").count()) { fr = f; break; } }
        if (!fr) await p.waitForTimeout(3000);
      }
      if (!fr) throw new Error("Gerenciador de Expedição: filtro da onda não apareceu");
      const onda = fr.locator("#filter-CONFIGURACAOONDA");
      await onda.click(); await onda.fill("COLMEIA"); await onda.press("Enter");
      const sep = fr.locator("#filter-SEPARADO");
      await sep.selectOption("N"); await sep.press("Enter");
      await p.waitForTimeout(2500);
      await p.locator(ATUALIZAR_NAVEGACAO + ":visible").first().click();
      await esperarCarregar(p, ESPERA_ABRIR_MS);
    } },
];

// Data inicial do Relatório de Corte Físico: dia do corte mais antigo ainda em tela (st.maisAntigoCorte, lido do arquivo do Corte Físico).
function inicioRelCorte(st) {
  const d = st && st.maisAntigoCorte ? new Date(st.maisAntigoCorte) : null, ini = inicioDoDia();
  if (!d || isNaN(d)) return ini;
  d.setHours(0, 0, 0, 0);
  return d < ini ? d : ini;
}
// Menor "Data" (dd/mm/aaaa hh:mm) do arquivo exportado da tela Corte Físico; null se não houver linhas.
function maisAntigoCorteDoArquivo(arq) {
  const linhas = fs.readFileSync(arq, "utf8").replace(/^﻿/, "").split(/\r?\n/).filter(Boolean);
  if (linhas.length < 2) return null;
  const i = linhas[0].split("\t").map(function (x) { return x.trim(); }).indexOf("Data");
  if (i < 0) return null;
  let min = null;
  linhas.slice(1).forEach(function (l) {
    const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec((l.split("\t")[i] || "").trim());
    if (!m) return;
    const d = new Date(+m[3], +m[2] - 1, +m[1]);
    if (!min || d < min) min = d;
  });
  return min ? min.getTime() : null;
}

// Itens de NF começa no dia do pedido mais antigo em tela no último OP baixado.
function inicioItensNf(st) {
  const d = st.maisAntigoOp ? new Date(st.maisAntigoOp) : new Date(Date.now() - 7 * 24 * 3600 * 1000);
  const ini = inicioDoDia();
  return d < ini ? d : ini;
}

/* ---------------- ações na página ---------------- */
async function preencher(page, seletor, valor, rotulo) {
  let campo = page.locator(seletor + ":visible").first();
  try { await campo.waitFor({ timeout: rotulo ? 10000 : 20000 }); }
  catch (e) {
    // 29/11: o WMS mudou os ids do formulário de parâmetros da Separação (rótulos DataInicial/DataFinal) e o robô
    // ficou sem baixar. Reserva: acha o campo pelo rótulo da linha; se também falhar, registra os ids que existem.
    if (!rotulo) throw e;
    campo = page.locator('xpath=//label[contains(normalize-space(.),"' + rotulo + '")]/following::input[not(@type="hidden")][1]').first();
    try { await campo.waitFor({ timeout: 10000 }); }
    catch (e2) {
      const ids = await page.locator("input:visible").evaluateAll(function (l) { return l.map(function (x) { return x.id; }).join(","); }).catch(function () { return "?"; });
      throw new Error("campo " + seletor + " / rótulo " + rotulo + " não achado; inputs visíveis: " + ids);
    }
  }
  await campo.fill(valor);
  if ((await campo.inputValue()) !== valor) {      // reserva: seleciona tudo e digita
    await campo.click({ clickCount: 3 });
    await campo.pressSequentially(valor);
  }
  await campo.press("Tab");
}

class ErroLogin extends Error {}

async function login(page, cfg) {
  const usuario = page.locator("#LoginDialog_loginText");
  const senha = page.locator("#LoginDialog_passwordText");
  // A tela do WMS às vezes não carrega na 1ª vez: tenta até 3 vezes.
  for (let t = 1; ; t++) {
    try {
      if (t === 1) await page.goto(URL_WMS, { waitUntil: "load", timeout: 60000 });
      else await page.reload({ waitUntil: "load", timeout: 60000 });
      await usuario.waitFor({ timeout: 40000 });
      break;
    } catch (e) {
      if (t >= 3) throw new Error("Tela de login do WMS não abriu (3 tentativas): " + e.message.split("\n")[0]);
    }
  }
  await page.bringToFront();                       // aba em segundo plano não aceita o Enter
  // Digita tecla por tecla (o WMS só libera o "Entrar" com digitação de verdade).
  async function digitar(campo, texto) {
    await campo.click();
    await campo.press("Control+A");
    await campo.press("Delete");
    await campo.pressSequentially(texto, { delay: 40 });
  }
  const entrar = page.getByRole("button", { name: "Entrar" }).first();
  for (let t = 1; t <= 3; t++) {
    await digitar(usuario, cfg.WMS_USUARIO);
    await digitar(senha, cfg.WMS_SENHA);
    await page.waitForTimeout(500);
    if ((await usuario.inputValue()) === cfg.WMS_USUARIO && await entrar.isEnabled().catch(function () { return false; })) break;
  }
  await entrar.click({ timeout: 10000 });
  // Pode aparecer um aviso com "OK" (ex.: sessão anterior aberta): confirma e entra de novo.
  const ok = page.getByRole("button", { name: "OK", exact: true });
  try {
    await ok.or(page.getByRole("button", { name: "Sim", exact: true })).first().waitFor({ timeout: 5000 });
    await ok.or(page.getByRole("button", { name: "Sim", exact: true })).first().click();
    await senha.fill(cfg.WMS_SENHA);
    await page.getByRole("button", { name: "Entrar" }).click();
  } catch (e) { /* sem aviso */ }
  // Logado = a caixa de login some.
  try {
    await usuario.waitFor({ state: "hidden", timeout: 30000 });
  } catch (e) {
    // Guarda print e a mensagem que o WMS mostrou, para saber o motivo real.
    let msg = "";
    try { msg = (await page.locator(".x-window-body:visible, .ext-mb-text:visible, .x-window-mc:visible").allInnerTexts()).join(" | ").replace(/\s+/g, " ").slice(0, 200); } catch (x) {}
    try { fs.mkdirSync(PASTA_ERROS, { recursive: true }); await page.screenshot({ path: path.join(PASTA_ERROS, hora() + "_login.png") }); } catch (x) {}
    throw new ErroLogin("Login no WMS não passou" + (msg ? " · WMS disse: " + msg : " (usuário/senha do .env?)"));
  }
}

// Caixa de busca do menu: o id muda a cada sessão (x-auto-NNN-input).
async function buscaDoMenu(page) {
  const candidatos = page.locator('input[id^="x-auto-"][id$="-input"]:visible');
  await candidatos.first().waitFor({ timeout: 30000 });
  return candidatos.first();
}

async function abrirTela(page, tela) {
  await page.bringToFront();
  const busca = await buscaDoMenu(page);
  const item = tela.itemSeletor
    ? page.locator(tela.itemSeletor + ":visible").first()
    : tela.itemPapel
      ? page.getByRole(tela.itemPapel.role, { name: tela.itemPapel.name, exact: !!tela.itemPapel.exact }).first()
      : page.getByText(tela.item).first();
  // Digita devagar e confirma com Enter: sem o Enter o WMS não carrega as sugestões.
  for (let t = 1; ; t++) {
    await busca.click();
    await busca.fill("");
    await busca.pressSequentially(tela.busca, { delay: 60 });
    await busca.press("Enter");
    try { await item.waitFor({ timeout: 20000 }); break; }
    catch (e) { if (t >= 2) throw new Error("Tela \"" + (tela.item || tela.busca) + "\" não apareceu no menu"); }
  }
  await item.click();
  await page.waitForTimeout(4000);                 // deixa a tela montar antes dos filtros
}

// Fecha o aviso "Problema ao executar operação" do WMS, se estiver na tela. Devolve true se fechou.
async function fecharAvisoErro(page) {
  const aviso = page.locator('.x-window:visible:has-text("Problema ao executar")');
  if (!(await aviso.count())) return false;
  await aviso.first().getByRole("button", { name: "OK" }).click().catch(function () {});
  return true;
}

// Espera a máscara de "carregando" do grid sumir (até 2,5 min; 1ª carga da aba até 3 min).
async function esperarCarregar(page, limite) {
  const mascara = page.locator(".x-mask-loading:visible, .ext-el-mask-msg:visible, .x-mask-msg:visible");
  try { await mascara.first().waitFor({ timeout: 2500 }); } catch (e) { await page.waitForTimeout(1500); return; }
  await mascara.first().waitFor({ state: "hidden", timeout: limite || ESPERA_ATUALIZAR_MS });
}

async function exportar(page, tela, pasta) {
  await page.locator("#ExportGridPlugin_exportButton:visible").first().click();
  const download = page.waitForEvent("download", { timeout: ESPERA_EXPORTAR_MS });
  await page.getByRole("link", { name: "Separado por Tabulações .tsv" }).click();
  const d = await download;                        // só espera o download COMEÇAR
  const final = path.join(pasta, "Exportacao_" + tela.id + "_" + hora() + ".tsv");
  const temp = final + ".parcial";                 // o vigia só olha .tsv: não pega pela metade
  // O arquivo termina de baixar em 2º plano enquanto o robô já vai para a próxima aba.
  // Embrulhado num objeto: se voltasse a promessa direto, o await de quem chama esperaria o download inteiro.
  return { salvo: d.saveAs(temp).then(function () { fs.renameSync(temp, final); return final; }) };
}

// Gerenciador de Expedição (grade num iframe slick): para cada onda sinalizada seleciona a linha, aperta "Acompanhamento", exporta a aba nova
// (Exportacao_acomp_<hora>.tsv, que o vigia envia como up-black-acomp) e fecha só essa aba, deixando o gerenciador como estava (14 ondas, filtros).
// Qualquer erro aqui só é registrado: o resto da rodada não pode parar por causa do Pula.
const SINAL_PULA = /TRATAR|PULA|PENDENCIA|PENDÊNCIA/i;
async function acompanharPula(page, pasta, log) {
  const t0 = Date.now();
  const gridFrame = function () { return page.frames().find(function (f) { return /simpleGrid/.test(f.url()); }); };
  try {
    const fr = gridFrame(); if (!fr) return;
    const ondas = await fr.evaluate(function (re) {
      return Array.from(document.querySelectorAll(".slick-row")).map(function (r) { const c = r.querySelectorAll(".slick-cell"); return { onda: c[1] && c[1].textContent.trim(), titulo: c[3] && c[3].textContent.trim() }; })
        .filter(function (x) { return x.onda && new RegExp(re, "i").test(x.titulo || ""); });
    }, SINAL_PULA.source);
    // 29/11: as 36 ondas levavam ~10 min e o black rodava sem parar, segurando a rodada de 30 min (rápido e lento) por até 10 min.
    // Agora cada passada mede no máx. MAX_ONDAS_POR_PASSADA ondas, continuando de onde parou (rodízio): todas são medidas a cada ~30 min.
    const MAX_ONDAS_POR_PASSADA = 12;
    let lote = ondas;
    if (ondas.length > MAX_ONDAS_POR_PASSADA) {
      const ini = (acompanharPula.cursor || 0) % ondas.length;
      lote = ondas.slice(ini, ini + MAX_ONDAS_POR_PASSADA);
      if (lote.length < MAX_ONDAS_POR_PASSADA) lote = lote.concat(ondas.slice(0, MAX_ONDAS_POR_PASSADA - lote.length));
      acompanharPula.cursor = (ini + MAX_ONDAS_POR_PASSADA) % ondas.length;
    }
    for (const o of lote) {
      try {
        for (let tent = 1; ; tent++) {   // a grade acabou de recarregar: o iframe pode ter trocado, então refaz a busca até 3 vezes
          try {
            await gridFrame().locator(".slick-row", { hasText: o.titulo }).first().locator(".slick-cell.l3").click({ timeout: 15000 });
            await page.waitForTimeout(600);
            await page.locator("#tb-Separacao-Acompanhamento:visible").first().click({ timeout: 15000 });
            break;
          } catch (e) { if (tent >= 3) throw e; await page.waitForTimeout(3000); }
        }
        const aba = page.locator('.x-tab-strip li:has-text("Acompanhamento da Separação")').first();
        await aba.waitFor({ timeout: 30000 });
        for (let t = 0; t < 20; t++) {   // espera a grade da aba nova ter linhas
          const fs2 = page.frames().filter(function (f) { return /simpleGrid/.test(f.url()); });
          let n = 0; for (const f of fs2) n = Math.max(n, await f.locator(".slick-row").count().catch(function () { return 0; }));
          if (fs2.length >= 2 && n > 0) break;
          await page.waitForTimeout(1500);
        }
        await esperarCarregar(page, 20000).catch(function () {});
        const salvo = (await exportar(page, { id: "acomp" }, pasta)).salvo; await salvo;
        log("   Acompanhamento da onda " + o.onda + " exportado");
      } catch (e) { log("   Acompanhamento da onda " + o.onda + ": " + e.message.split("\n")[0]); }
      // fecha só a aba do Acompanhamento (mesmo em erro), voltando ao gerenciador
      try {
        const x = page.locator('.x-tab-strip li:has-text("Acompanhamento da Separação") a.x-tab-strip-close');
        while (await x.count()) { await x.first().click({ force: true }); await page.waitForTimeout(1200); }
      } catch (e) {}
    }
    if (ondas.length) log("   Pula: " + lote.length + " de " + ondas.length + " onda(s) sinalizada(s) acompanhada(s) em " + Math.round((Date.now() - t0) / 1000) + " s");
  } catch (e) { log("   Pula (acompanhamento): " + e.message.split("\n")[0]); }
}

async function printErro(page, tela) {
  try {
    fs.mkdirSync(PASTA_ERROS, { recursive: true });
    await page.screenshot({ path: path.join(PASTA_ERROS, hora() + "_" + tela.id + ".png"), timeout: 15000 });
  } catch (e) {}
}

/* ---------------- robô ---------------- */
async function iniciar(cfg, log, opcoes) {
  opcoes = opcoes || {};
  if (!cfg.WMS_USUARIO || !cfg.WMS_SENHA) throw new Error("Preencha WMS_USUARIO e WMS_SENHA no arquivo .env");
  if (!cfg.PASTA || !fs.existsSync(cfg.PASTA)) throw new Error("Pasta não encontrada: " + cfg.PASTA + " (confira PASTA no .env)");
  const { chromium } = require("playwright");
  // MOSTRAR_NAVEGADOR=nao no .env (ou --escondido): o Chrome do robô abre sem janela nenhuma (headless).
  const visivel = String(cfg.MOSTRAR_NAVEGADOR || "sim").toLowerCase() !== "nao" && !process.argv.includes("--escondido");
  // INTERVALO_MIN no .env: todos os relatórios a cada N minutos (sem ele: rápidos a cada 5, lentos a cada 10).
  const nMin = Number(cfg.INTERVALO_MIN) || 0;
  const intervalo = Object.assign({}, nMin > 0 ? { rapido: nMin * MIN, lento: nMin * MIN } : INTERVALO);
  intervalo.black = Math.min(intervalo.lento, (Number(cfg.INTERVALO_BLACK_MIN) || 10) * MIN);   // Corte e Pula da Black: a cada 10 min (INTERVALO_BLACK_MIN no .env), depois do rápido e do lento
  // Usa SÓ o Chrome aberto pelo atalho "abrir-chrome-robo.bat" (porta 9222). Nunca abre outro Chrome.
  // Só um baixador por vez (dois disputam o Chrome e os downloads).
  const trava = path.join(__dirname, argumento("--trava") || "baixar.lock");   // --trava só em teste, com outro Chrome (--porta)
  try {
    const pid = Number(fs.readFileSync(trava, "utf8"));
    if (pid && pid !== process.pid) { process.kill(pid, 0); throw new Error("Já tem um baixador rodando (processo " + pid + ")"); }
  } catch (e) { if (/Já tem/.test(e.message)) throw e; }
  fs.writeFileSync(trava, String(process.pid));
  process.on("exit", function () { try { if (fs.readFileSync(trava, "utf8") === String(process.pid)) fs.unlinkSync(trava); } catch (e) {} });
  const porta = argumento("--porta") || cfg.CHROME_PORTA || "9222";
  // Uma "alça" (page) por relatório: é por ela que o robô volta em cada aba.
  const abas = {};          // id -> { page, chave }
  let browser, contexto, caiu = false;

  // Liga no Chrome do atalho. Se a janela estiver fechada, o próprio robô roda o atalho e espera.
  async function conectar() {
    let tentouAbrir = false;
    for (;;) {
      try {
        browser = await chromium.connectOverCDP("http://127.0.0.1:" + porta, { timeout: 15000, slowMo: PAUSA_MS });
        contexto = browser.contexts()[0] || await browser.newContext();
        contexto.setDefaultTimeout(ESPERA_CLIQUE_MS);
        break;
      } catch (e) {
        if (!tentouAbrir) {
          tentouAbrir = true;
          log("Abrindo o Chrome do robô (atalho abrir-chrome-robo.bat" + (visivel ? ")" : ", escondido: sem janela)"));
          require("child_process").spawn("cmd.exe", ["/c", path.join(__dirname, "abrir-chrome-robo.bat")].concat(visivel ? [] : ["escondido"]), { detached: true, stdio: "ignore", windowsHide: true }).unref();
          await new Promise(function (r) { setTimeout(r, 6000); });
          continue;
        }
        log("Chrome do robô não abriu (tento de novo em 1 min)");
        if (opcoes.umaVez) throw new Error("Chrome do robô não abriu");
        tentouAbrir = false;
        await new Promise(function (r) { setTimeout(r, 60000); });
      }
    }
    caiu = false;
    browser.on("disconnected", function () { caiu = true; });
    // Reaproveita as abas do robô que já estão abertas (cada uma guarda em window.name o relatório
    // e o filtro): ao religar, o robô só volta a recarregar com o botão, sem fechar nem logar de novo.
    // Fecha só abas do WMS sem marca ou repetidas (deixa 1 aba aberta).
    for (const id in abas) delete abas[id];
    const sobras = [];
    for (const pg of contexto.pages()) {
      if (!/siltwms/.test(pg.url())) continue;
      let nome = ""; try { nome = await pg.evaluate(function () { return window.name; }); } catch (e) {}
      const m = /^robo\|([^|]+)\|(.*)$/.exec(nome || "");
      if (m && TELAS.some(function (t) { return t.id === m[1]; }) && !abas[m[1]]) abas[m[1]] = { page: pg, chave: m[2] || null };
      else sobras.push(pg);
    }
    if (sobras.length && sobras.length === contexto.pages().length) await contexto.newPage();
    for (const pg of sobras) { try { await pg.close(); } catch (e) {} }
    const reaproveitadas = Object.keys(abas);
    log("Baixador ligado no Chrome do atalho, WMS como " + cfg.WMS_USUARIO + (reaproveitadas.length ? " · reaproveitando " + reaproveitadas.length + " aba(s) abertas" : "") +
      (nMin > 0 ? " · atualiza a cada " + nMin + " min" : "") + (visivel ? "" : " · Chrome escondido"));
  }
  await conectar();
  const doUsuario = true;
  // No Chrome do usuário só fecha as abas do robô; nunca o navegador.
  async function fechar() {
    if (!doUsuario) return browser.close();
    for (const id in abas) try { await abas[id].page.close(); } catch (e) {}
  }

  // Nível 2 da auto-cura: refazer só a aba não resolveu, então o problema está no Chrome ou na sessão.
  // Mata o Chrome do robô (perfil ChromeRobo, que é exclusivo dele) e deixa o conectar() abrir de novo
  // pelo atalho e remontar as abas. Existe porque de madrugada não há ninguém para religar na mão.
  async function reiniciarChrome() {
    log("   auto-cura: reiniciando o Chrome do robô");
    for (const id in abas) { try { await abas[id].page.close({ runBeforeUnload: false }); } catch (e) {} delete abas[id]; }
    try { await browser.close(); } catch (e) {}
    try {
      require("child_process").execFileSync("powershell", ["-NoProfile", "-Command",
        "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine -match 'ChromeRobo' } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch {} }"],
        { stdio: "ignore", timeout: 30000 });
    } catch (e) { log("   auto-cura: não consegui encerrar o Chrome (" + e.message.split(String.fromCharCode(10))[0] + ")"); }
    await new Promise(function (r) { setTimeout(r, 3000); });
    await conectar();
  }

  const st = { maisAntigoOp: null, pausaAte: 0, curaOp: 0 };
  const repetido = {};   // id da tela -> { tam, n } para a guarda de "arquivo igual N rodadas seguidas"
  // Itens de NF reaproveitado: a data inicial do filtro dele vira o "pedido mais antigo" até o próximo OP.
  if (abas.itensnf && abas.itensnf.chave) { const d = dataBR(abas.itensnf.chave.split("-")[0]); if (d) st.maisAntigoOp = d.getTime(); }

  async function prepararAba(tela) {
    let aba = abas[tela.id];
    if (!aba || aba.page.isClosed()) aba = abas[tela.id] = { page: await contexto.newPage(), chave: null };
    aba.chave = null;
    st.passo = "login"; await login(aba.page, cfg);
    st.passo = "abrir a tela pelo menu"; await abrirTela(aba.page, tela);
    st.passo = "preencher os filtros"; await tela.filtros(aba.page, st);
    st.passo = "esperar carregar"; await esperarCarregar(aba.page, ESPERA_ABRIR_MS);
    st.passo = "exportar";
    aba.chave = tela.chave(st);
    // marca a aba (sobrevive ao recarregar): é por ela que o robô reaproveita a aba quando religa
    await aba.page.evaluate(function (n) { window.name = n; }, "robo|" + tela.id + "|" + aba.chave).catch(function () {});
    log("   aba " + tela.nome + " pronta (filtro " + aba.chave + ")");
  }

  const pendentes = new Set();   // downloads terminando em 2º plano
  // 18/12: relatório que falhou na rodada (ex.: Colmeia das 13h00 não veio) é tentado de novo no fim da MESMA
  // rodada; antes só voltava 30 min depois e o telão ficava preso no horário da fonte que faltou.
  const falhouNaRodada = new Set();
  async function rodar(tela, refazendo) {
    if (Date.now() < st.pausaAte) return;
    const t0 = Date.now();
    let aba = abas[tela.id];
    try {
      const caiu = aba && !aba.page.isClosed() && (await aba.page.locator("#LoginDialog_loginText:visible").count()) > 0;
      if (!aba || aba.page.isClosed() || caiu || aba.chave !== tela.chave(st)) {
        if (caiu) log("   aba " + tela.nome + ": sessão do WMS caiu, entrando de novo");
        await prepararAba(tela);
        aba = abas[tela.id];
      } else {
        st.passo = "atualizar";
        if (MOSTRAR) await aba.page.bringToFront();   // só na demonstração (--mostrar)
        // Sem bringToFront: no Windows ele puxa a janela do Chrome para frente e não deixa minimizar.
        // A aba atualiza e exporta em segundo plano (o Chrome do robô abre sem a economia de abas ocultas).
        await aba.page.locator(tela.refresh + ":visible").first().click({ timeout: ESPERA_CLIQUE_MS });
        await esperarCarregar(aba.page);
      }
      const salvo = (await exportar(aba.page, tela, cfg.PASTA)).salvo;
      st.falhasSeguidas = 0;
      const fim = salvo.then(function (arq) {
        pendentes.delete(fim);
        falhouNaRodada.delete(tela.id);
        log("Baixado " + tela.nome + " em " + Math.round((Date.now() - t0) / 1000) + " s · " + path.basename(arq));
        return arq;
      }, function (e) { pendentes.delete(fim); falhouNaRodada.add(tela.id); log("ERRO ao salvar " + tela.nome + ": " + e.message.split("\n")[0]); return null; });
      pendentes.add(fim);
      // Pula (26/11): nas ondas sinalizadas (TRATAR/PULA/PENDENCIA) abre o Acompanhamento da Separação, exporta e fecha, e volta ao mesmo gerenciador.
      if (tela.id === "cortetela") {   // o Relatório de Corte (logo a seguir) começa no corte mais antigo em tela
        const arqC = await fim;
        if (arqC) { try { st.maisAntigoCorte = maisAntigoCorteDoArquivo(arqC); } catch (e) { log("   não li o corte mais antigo: " + e.message); } }
      }
      if (tela.id === "ondas") { await fim; await acompanharPula(aba.page, cfg.PASTA, log); }
      // Só o OP espera o arquivo: a data inicial do Itens de NF sai dele. Os outros seguem em 2º plano.
      if (tela.id === "op" && opcoes.maisAntigoOp) {
        const arq = await fim;
        if (arq) {
          try {
            const ms = await opcoes.maisAntigoOp(arq);
            if (ms) st.maisAntigoOp = ms;
          } catch (e) { log("   não li o pedido mais antigo do OP: " + e.message); }
          // GUARDA 1 (frescor do OP): o arquivo chega novo, mas o conteúdo pode ser de dias atrás se a
          // aba ficou presa num período antigo. Sem isto, ninguém percebe: não há erro e o selo do telão
          // fica verde. Refaz a aba e exporta de novo na MESMA rodada, uma vez só.
          if (opcoes.maisNovoOp && !refazendo) {
            const novoMs = await opcoes.maisNovoOp(arq).catch(function () { return null; });
            const dias = novoMs ? diasCorridos(novoMs) : null;
            if (dias !== null && dias >= DIAS_OP_PARADO) {
              // Escada de auto-cura: cada rodada que continua velha sobe um degrau. Não desiste em
              // nenhum degrau, porque desistir significaria esperar alguém religar na mão.
              st.curaOp = (st.curaOp || 0) + 1;
              log("   ALERTA " + tela.nome + ": importação mais nova no arquivo é de " +
                  ddmmaaaa(new Date(novoMs)) + " (" + dias + " dias) — auto-cura nível " + st.curaOp +
                  (st.curaOp >= 2 ? " (reiniciando o Chrome)" : " (refazendo a aba)"));
              if (st.curaOp >= 2) {
                await reiniciarChrome();
              } else {
                if (aba && !aba.page.isClosed()) { try { await aba.page.close({ runBeforeUnload: false }); } catch (x) {} }
                delete abas[tela.id];
              }
              return rodar(tela, true);
            }
            if (dias !== null && st.curaOp) {
              log("   auto-cura: OP voltou com importação de " + ddmmaaaa(new Date(novoMs)) + " (nível " + st.curaOp + " resolveu)");
              st.curaOp = 0;
            }
          }
        }
      }
      // GUARDA 2 (tela que parou de atualizar): em operação nenhum relatório fica idêntico por 1h30.
      // Pega qualquer aba congelada, não só a do OP. Fora do horário de operação não vale: de madrugada
      // é normal o arquivo não mudar. Aqui só marca para refazer na próxima rodada, sem travar esta.
      if (emOperacao() && !tela.semGuardaIgual) {
        fim.then(function (arq) {
          if (!arq) return;
          let tam = 0;
          try { tam = fs.statSync(arq).size; } catch (e) { return; }
          const r = repetido[tela.id] || (repetido[tela.id] = { tam: 0, n: 0 });
          r.n = tam === r.tam ? r.n + 1 : 0;
          r.tam = tam;
          if (r.n >= RODADAS_IGUAIS - 1) {
            log("   ALERTA " + tela.nome + ": arquivo sem nenhuma mudança há " + (r.n + 1) +
                " rodadas em operação — refazendo a aba na próxima rodada");
            const a = abas[tela.id];
            if (a) a.chave = null;
            r.n = 0;
          }
        }).catch(function () {});
      }
    } catch (e) {
      aba = abas[tela.id];
      if (aba && !aba.page.isClosed()) await printErro(aba.page, tela);
      if (aba) aba.chave = null;     // no próximo ciclo refaz a aba
      // 29/11: o WMS respondeu "Já existe uma atualização em andamento" / "Não foi possível processar" e o aviso
      // ficou preso na aba: todas as rodadas seguintes falharam por 2 h, sem ninguém para religar. Agora fecha o aviso,
      // descarta a aba (a próxima abre uma nova) e, com 3 falhas seguidas, reinicia o Chrome (no máx. 1x a cada 20 min).
      if (!(e instanceof ErroLogin)) {
        if (aba && !aba.page.isClosed()) {
          await fecharAvisoErro(aba.page).catch(function () {});
          try { await aba.page.close({ runBeforeUnload: false }); } catch (x) {}
          delete abas[tela.id];
        }
        st.falhasSeguidas = (st.falhasSeguidas || 0) + 1;
        if (st.falhasSeguidas >= 3 && Date.now() - (st.ultimoReinicio || 0) > 20 * 60000) {
          st.falhasSeguidas = 0; st.ultimoReinicio = Date.now();
          log("   auto-cura: 3 falhas seguidas no WMS, reiniciando o Chrome do robô");
          try { await reiniciarChrome(); } catch (x) { log("   auto-cura falhou: " + x.message.split("\n")[0]); }
        }
      }
      // Aba que não respondeu ao atualizar (travou com o WMS cheio): fecha e abre uma nova na hora, uma vez só.
      if (!(e instanceof ErroLogin) && st.passo === "atualizar" && !refazendo) {
        log("   aba " + tela.nome + " travada no atualizar (" + e.message.split("\n")[0] + "): fechando e abrindo de novo");
        if (aba) { try { await aba.page.close({ runBeforeUnload: false }); } catch (x) {} delete abas[tela.id]; }
        return rodar(tela, true);
      }
      falhouNaRodada.add(tela.id);
      if (e instanceof ErroLogin) {
        st.pausaAte = Date.now() + PAUSA_LOGIN_FALHOU;
        log("ERRO " + e.message + " · tento de novo em 30 min");
      } else {
        log("ERRO ao baixar " + tela.nome + " (passo: " + (st.passo || "?") + "): " + e.message.split("\n")[0]);
      }
    }
  }

  async function grupo(nome, so) {
    if (SO) { for (const tela of TELAS) if (tela.grupo === nome && SO.indexOf(tela.id) !== -1) await rodar(tela); return; }
    // Janela do Chrome do robô fechou no meio: abre de novo e refaz as abas.
    if (caiu || !browser.isConnected()) {
      log("Chrome do robô fechou, abrindo de novo");
      await conectar();
    }
    for (const tela of TELAS) if (tela.grupo === nome && (!so || so.indexOf(tela.id) !== -1)) await rodar(tela);
  }

  // Fim da rodada: espera os downloads em 2º plano e tenta de novo, uma vez, só o que falhou (rápido e lento).
  async function repescagem() {
    await Promise.all(Array.from(pendentes));
    const falhas = TELAS.filter(function (t) { return falhouNaRodada.has(t.id) && (t.grupo === "rapido" || t.grupo === "lento"); });
    if (!falhas.length || Date.now() < st.pausaAte) return;
    if (Math.min(proximo.rapido, proximo.lento) - Date.now() < 3 * MIN) { log("   Repescagem: " + falhas.map(function (t) { return t.nome; }).join(", ") + " fica para a próxima rodada (começa em menos de 3 min)"); return; }
    log("Repescagem: tentando de novo " + falhas.map(function (t) { return t.nome; }).join(", "));
    for (const t of falhas) { falhouNaRodada.delete(t.id); await rodar(t); }
    await Promise.all(Array.from(pendentes));
    falhas.forEach(function (t) { log("   Repescagem " + t.nome + ": " + (falhouNaRodada.has(t.id) ? "falhou de novo (fica para a próxima rodada)" : "ok")); });
  }

  if (opcoes.umaVez) {
    for (let r = 1; r <= RODADAS; r++) {
      if (RODADAS > 1) log("=== " + r + "ª leva" + (r === 1 ? ": abrir as abas e exportar" : ": passar pelas abas, recarregar e exportar") + " ===");
      await grupo("rapido");
      await grupo("lento");
      await grupo("black");
      await Promise.all(Array.from(pendentes));  // espera os downloads em 2º plano
    }
    if (!MANTER_ABAS) await fechar();
    return;
  }
  // Rodadas presas ao relógio (:00 e :30 com INTERVALO_MIN=30), e não contadas a partir da hora em que ligou:
  // os e-mails por hora saem sempre nos primeiros minutos depois da virada (16/11).
  function proximoDoRelogio(ms) {
    const agora = Date.now(), hora = new Date(); hora.setMinutes(0, 0, 0);
    if (ms <= 0 || ms > 3600000) return agora + ms;
    let t = +hora;
    while (t <= agora) t += ms;
    return t;
  }
  const proximo = { rapido: 0, lento: 0, black: 0 };
  incluirOntem = !PERIODO.de;
  if (incluirOntem) { inicioPrimeira = calcularInicioPrimeira(); log("1ª rodada: de " + ddmmaaaa(inicioPrimeira) + " até hoje (completa o que rodou com o robô desligado); as próximas, só hoje"); }
  // HORARIOS_EXTRA no .env (ex.: 07:55,17:20): além do intervalo, uma rodada completa em cada horário.
  // Vale até 30 min depois do horário (ligou mais tarde = não roda a que já passou); a rodada de quando
  // liga já conta para o horário extra que acabou de passar.
  const extras = String(cfg.HORARIOS_EXTRA || "").split(",").map(function (x) { return x.trim(); })
    .filter(function (x) { return /^\d{1,2}:\d{2}$/.test(x); }).map(function (x) { const p = x.split(":"); return +p[0] * 60 + +p[1]; });
  const feitosExtra = {};
  function chaveExtra(m) { return new Date().toDateString() + "|" + m; }
  function minAgora() { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); }
  extras.forEach(function (m) { if (m <= minAgora() && minAgora() - m < 30) feitosExtra[chaveExtra(m)] = 1; });
  if (extras.length) log("Horários extras de atualização: " + extras.map(function (m) { return String(Math.floor(m / 60)).padStart(2, "0") + "h" + String(m % 60).padStart(2, "0"); }).join(", "));
  let modoAnterior = null;
  for (;;) {
    const operando = emOperacao();
    if (operando !== modoAnterior) {
      log(operando ? "Horário de operação: atualizando os 6 relatórios" : "Fora do horário de operação: só Acompanhamento OP e Itens de NF");
      if (modoAnterior !== null) { proximo.rapido = 0; proximo.lento = 0; proximo.black = 0; }   // mudou o modo: roda já
      modoAnterior = operando;
    }
    if (operando && !incluirOntem && !PERIODO.de && diaAnteriorAberto()) {   // voltou de uma parada (notebook dormiu): completa o dia que ficou aberto
      incluirOntem = true; inicioPrimeira = calcularInicioPrimeira();
      proximo.rapido = 0; proximo.lento = 0;
      log("Voltou de uma parada: rodada de " + ddmmaaaa(inicioPrimeira) + " até hoje (completa o dia que ficou aberto)");
    }
    const so = operando ? null : SO_FORA_OPERACAO;
    const ag = minAgora();
    const extra = extras.filter(function (m) { return m <= ag && ag - m < 30 && !feitosExtra[chaveExtra(m)]; })[0];
    if (extra != null) {
      feitosExtra[chaveExtra(extra)] = 1;
      log("Rodada extra das " + String(Math.floor(extra / 60)).padStart(2, "0") + "h" + String(extra % 60).padStart(2, "0"));
      proximo.rapido = 0; proximo.lento = 0; proximo.black = 0;       // roda tudo agora; o intervalo volta a contar daqui
    }
    for (const g of ["rapido", "lento", "black"]) {          // rápido tem prioridade; o black (Corte e Pula) vai por último
      // o black (Corte e Pula) não começa se o rápido/lento vence em menos de 4 min: a rodada de 30 min não pode esperar por ele
      if (g === "black" && operando && Math.min(proximo.rapido, proximo.lento) - Date.now() < 4 * MIN) continue;
      if (Date.now() >= proximo[g]) {
        proximo[g] = proximoDoRelogio(intervalo[g]);
        if (g === "rapido") falhouNaRodada.clear();
        await grupo(g, so);
        if (g === "lento" && operando) await repescagem();
        if (g === "lento" && operando) {
          marcarRodada();                               // dia da última rodada completa: a 1ª depois de religar volta até ele
          if (opcoes.aoFimDaRodada) { try { await opcoes.aoFimDaRodada(); } catch (e) { log("   aviso de fim de rodada falhou: " + e.message); } }
        }
      }
    }
    if (operando) incluirOntem = false;             // as duas levas da 1ª rodada completa já foram
    await new Promise(function (r) { setTimeout(r, 5000); });
  }
}

module.exports = { iniciar: iniciar, emOperacao: emOperacao };

/* ---------------- uso sozinho: npm run baixar -- --uma-vez ---------------- */
if (require.main === module) {
  const robo = require("./robo");
  const cfg = robo.lerEnv();
  if (argumento("--pasta")) { cfg.PASTA = argumento("--pasta"); fs.mkdirSync(cfg.PASTA, { recursive: true }); }
  iniciar(cfg, robo.log, { umaVez: process.argv.includes("--uma-vez"), maisAntigoOp: robo.maisAntigoOp, maisNovoOp: robo.maisNovoOp })
    .then(function () { process.exit(0); })
    .catch(function (e) { robo.log("ERRO: " + e.message); process.exit(1); });
}
