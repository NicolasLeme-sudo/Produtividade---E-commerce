/* =========================================================================
   ENVIO DOS E-MAILS — canais do Teams, pelo Outlook do notebook
   -------------------------------------------------------------------------
   Cada canal do Teams tem um endereço de e-mail (CANAL_* no .env). O robô
   chama verificar() no fim de cada rodada; aqui se decide o que já está na
   hora de mandar e o que já foi mandado (emails-enviados.json).

   Horários (minutos do DIA OPERACIONAL: 00h–01h conta como 1440+):

     Outbound · T01   hora em hora 06h05 → 14h05   · fechamento do turno 14h20
     Outbound · T02   hora em hora 16h05 → 23h05   · fechamento do turno 23h24
     Inbound · ADM    hora em hora 09h05 → 16h05   · fechamento do turno 17h06
     Inbound · T02    hora em hora 16h05 → 23h05   · fechamento do turno 23h24
     Fechamento       só o do dia, 23h45 (Outbound e Inbound, com a coluna Turno)

   O fechamento de turno sai uns 10 min antes do turno acabar, de propósito:
   o líder recebe com o turno ainda em pé.

   Uso à mão:
     node enviar-email.js --teste              (monta tudo e manda só para EMAIL_TESTE)
     node enviar-email.js --teste out-t01      (só um bloco)
     node enviar-email.js --ensaio             (o que iria para os canais AGORA, mas só para EMAIL_TESTE)
     node enviar-email.js --agora              (manda de verdade o que estiver na hora)
   ========================================================================= */
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const E = require("./email");
const D = require("./dados-email");

const ARQ_ESTADO = path.join(__dirname, "emails-enviados.json");
const PS1 = path.join(__dirname, "enviar-outlook.ps1");

// minutos do dia operacional em que cada bloco fala
// O fechamento tem JANELA, não minuto fixo: { de, ate }. Ele sai assim que a rodada daquela
// janela termina (dado o mais fresco possível) e, se a rodada atrasar, sai no "ate" de qualquer
// jeito. O líder recebe antes de bater o ponto mesmo com o WMS lento (17/11).
const AGENDA = {
  // A coleta do fechamento começa o mais tarde possível, para não parar o time cedo demais
  // (pedido de 17/11). Jornadas desde 14/12 (fim da 6x1): T01 05h00–14h24 · Comercial 07h55–17h19 · T02 14h24–23h34.
  "out-t01": { horas: [365, 845], fech: { de: 860, ate: 890 } },     // 06h05→14h05 · coleta 14h20, sai quando as 3 exportações entrarem, limite 14h50
  "out-t02": { horas: [965, 1385], fech: { de: 1404, ate: 1423 } },  // 16h05→23h05 · coleta 23h24, limite 23h43
  "in-adm":  { horas: [545, 965], fech: { de: 1026, ate: 1056 } },   // 09h05→16h05 · coleta 17h06, limite 17h36
  "in-t02":  { horas: [965, 1385], fech: { de: 1404, ate: 1423 } },  // 16h05→23h05 · coleta 23h24, limite 23h43
  "fech-dia-out": { soDia: { de: 1425, ate: 1435 } },                // dia inteiro, entre 23h45 e 23h55
  "fech-dia-in":  { soDia: { de: 1425, ate: 1435 } }
};
const TOLERANCIA = 45;   // minutos: passou disso, não manda atrasado (robô desligado, por exemplo)

// 16/12: o fechamento do turno espera os relatórios da tabela entrarem no banco depois do início da janela (fech.de).
// Antes saía no fim dos downloads, com o Kardex ainda sendo gravado, e ia sem a última hora. No limite (fech.ate) sai como estiver.
const FONTES_FECH = { "out-t01": ["sep", "conf", "exp"], "out-t02": ["sep", "conf", "exp"], "in-adm": ["arm"], "in-t02": ["arm"] };
function fontesProntas(id, fontes, agora) {
  const ag = AGENDA[id], min = minutoOperacional(agora);
  if (!ag || !ag.fech || min >= ag.fech.ate) return true;
  const inicio = new Date(agora); inicio.setSeconds(0, 0);
  const desde = +inicio - (min - ag.fech.de) * 60000;
  return (FONTES_FECH[id] || []).every(function (k) { return (fontes || {})[k] >= desde; });
}

function minutoOperacional(d) {
  d = d || new Date();
  const m = d.getHours() * 60 + d.getMinutes();
  return d.getHours() < 1 ? m + 1440 : m;          // 00h–01h ainda é o dia anterior
}
function hhmm(min) {
  const m = ((min % 1440) + 1440) % 1440;
  return String(Math.floor(m / 60)).padStart(2, "0") + "h" + String(m % 60).padStart(2, "0");
}
function lerEstado() { try { return JSON.parse(fs.readFileSync(ARQ_ESTADO, "utf8")); } catch (e) { return {}; } }
function salvarEstado(e) { try { fs.writeFileSync(ARQ_ESTADO, JSON.stringify(e, null, 1)); } catch (x) {} }

// O que está na hora de mandar agora: [{ bloco, chave, fech, horaTexto }]
// fimDeRodada = a chamada veio logo depois de uma rodada completa do robô (dado novo no banco).
function pendentes(blocos, minAgora, feitos, fimDeRodada) {
  const saida = [];
  // dentro da janela: manda no fim da rodada; no limite da janela, manda de qualquer jeito
  const naHora = function (j) { return minAgora >= j.de && minAgora < j.ate + TOLERANCIA && (fimDeRodada || minAgora >= j.ate); };
  blocos.forEach(function (b) {
    const ag = AGENDA[b.id];
    if (!ag) return;
    if (ag.soDia != null) {
      if (naHora(ag.soDia) && !feitos[b.id + "|dia"]) {
        saida.push({ bloco: b, chave: b.id + "|dia", fech: 1, horaTexto: "dia encerrado" });
      }
      return;
    }
    // fechamento do turno tem prioridade sobre a hora cheia
    // o fechamento é conferido de minuto em minuto na janela; quem segura o envio é o fontesProntas (verificar)
    if (minAgora >= ag.fech.de && minAgora < ag.fech.ate + TOLERANCIA && !feitos[b.id + "|fech"]) {
      saida.push({ bloco: b, chave: b.id + "|fech", fech: 1, horaTexto: "fechamento do turno" });
      return;
    }
    if (minAgora >= ag.fech.de) return;   // janela do fechamento aberta: não manda mais a hora cheia
    // hora em hora: só o slot vigente (se o robô ficou fora, não dispara os atrasados de uma vez)
    const ini = ag.horas[0], fim = ag.horas[1];
    if (minAgora < ini || minAgora > fim + TOLERANCIA) return;
    const slot = Math.min(fim, ini + Math.floor((minAgora - ini) / 60) * 60);
    if (minAgora - slot >= TOLERANCIA) return;
    const chave = b.id + "|h" + slot;
    // Título = a última hora 100% fechada (18/11): o e-mail das 10h05 leva "09h00", não "10h00",
    // porque a coluna das 10h ainda está correndo.
    if (!feitos[chave]) saida.push({ bloco: b, chave: chave, horaTexto: "até " + hhmm(slot - 65) });
  });
  return saida;
}

function totalDoBloco(b) {
  return b.tabelas.reduce(function (s, x) {
    return s + Object.keys(x[1] || {}).reduce(function (a, u) {
      return a + (x[1][u] || []).reduce(function (c, v) { return c + (v || 0); }, 0);
    }, 0);
  }, 0);
}

// Manda pelo Outlook (sem janela). Devolve true/false.
function mandar(para, assunto, html, log) {
  const arq = path.join(require("os").tmpdir(), "email-robo-" + Date.now() + ".json");
  fs.writeFileSync(arq, JSON.stringify({ para: para, assunto: assunto, html: html }), "utf8");
  try {
    const r = execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", PS1, "-Arquivo", arq],
      { encoding: "utf8", timeout: 120000, windowsHide: true });
    if (!/OK/.test(r)) throw new Error(String(r).trim().split("\n")[0]);
    return true;
  } catch (e) {
    log("   ERRO ao enviar \"" + assunto.slice(0, 50) + "\": " + String(e.message).split("\n")[0]);
    return false;
  } finally { try { fs.unlinkSync(arq); } catch (x) {} }
}

/* ---------------- antes de abrir o banco (03/12: cota de tráfego do Supabase) ---------------- */
// Baixar os snapshots custa tráfego: só vale quando a agenda tem envio pendente. O que ficou pendente por falta de
// produção ou de endereço é tentado de novo no fim de uma rodada (dado novo) ou depois de 10 min.
const ESPERA_SEM_DADO = 10 * 60 * 1000;
const semDado = {};   // "dia|chave" -> quando foi tentado sem nada para mandar
function precisaDoBanco(dia, minAgora, feitos, fimDeRodada, agoraMs) {
  const soIds = Object.keys(AGENDA).map(function (id) { return { id: id }; });
  return pendentes(soIds, minAgora, feitos, fimDeRodada).some(function (d) {
    return fimDeRodada || agoraMs - (semDado[dia + "|" + d.chave] || 0) >= ESPERA_SEM_DADO;
  });
}

/* ---------------- o que o robô chama no fim de cada rodada ---------------- */
async function verificar(cfg, log, opcoes) {
  opcoes = opcoes || {};
  const agora = opcoes.agora || new Date();
  const dia = D.diaOperacional(agora), minAgora = minutoOperacional(agora);
  const estado = lerEstado(), feitos = estado[dia] || (estado[dia] = {});
  // nada a mandar neste minuto: nem abre o banco
  const agoraMs = agora.getTime();
  if (!opcoes.forcar && !precisaDoBanco(dia, minAgora, feitos, opcoes.fimDeRodada, agoraMs)) return 0;

  const sb = opcoes.sb || await D.cliente(cfg);
  const t = await D.carregar(sb, dia, cfg.EXCLUIR_USUARIOS);
  const blocos = E.blocos(t);
  const lista = opcoes.forcar ? opcoes.forcar(blocos) : pendentes(blocos, minAgora, feitos, opcoes.fimDeRodada);
  let n = 0;
  for (const item of lista) {
    const b = item.bloco;
    if (!opcoes.forcar && item.chave === b.id + "|fech" && !fontesProntas(b.id, t.fontes, agora)) continue;   // tenta de novo no próximo minuto
    const total = totalDoBloco(b);
    if (!total) { semDado[dia + "|" + item.chave] = agoraMs; continue; }   // sem produção (nem no fechamento: dia sem operação, 21/11 e 22/11): não manda e-mail vazio
    // PAUSAR_CANAIS no .env (26/11): canais de produtividade do Teams pausados (ex.: OUT_T01,OUT_T02,IN_ADM,IN_T02). Só o que vai para o
    // canal Fechamento continua: a cópia do fechamento do turno (T01 e ADM) e o fechamento do dia.
    const pausado = !opcoes.para && String(cfg.PAUSAR_CANAIS || "").split(",").map(function (x) { return x.trim(); }).indexOf(b.canal) !== -1;
    if (pausado && !(item.fech && b.copiaFechamento)) {
      if (!opcoes.semRegistro) { feitos[item.chave] = "pausado"; salvarEstado(estado); }
      continue;
    }
    const para = opcoes.para || cfg["CANAL_" + b.canal];
    if (!para && !pausado) { semDado[dia + "|" + item.chave] = agoraMs; log("   sem endereço de canal para " + b.id + " (CANAL_" + b.canal + " no .env)"); continue; }
    const msgs = E.mensagens(b, dia, item.fech, item.horaTexto);
    let todas = true;
    if (!pausado) for (const m of msgs) {
      if (mandar(para, m.assunto, m.html, log)) n++; else todas = false;
    }
    // Fechamento de turno do T01 e do ADM: a mesma tabela também vai para o canal Fechamento.
    const copia = item.fech && b.copiaFechamento && !opcoes.para ? cfg["CANAL_" + b.copiaFechamento] : null;
    if (copia && todas) {
      for (const m of msgs) {
        if (mandar(copia, "Fechamento do turno · " + m.assunto, m.html, log)) n++;
      }
      log("   cópia do fechamento no canal Fechamento: " + b.tit);
    }
    if (todas) {
      log("   e-mail enviado: " + b.tit + " · " + item.horaTexto + " · " + E.fmt(total) + " peças" +
        (msgs.length > 1 ? " · em " + msgs.length + " mensagens" : "") +
        (item.fech ? " · às " + new Date().toLocaleTimeString("pt-BR") : ""));
      if (!opcoes.para && !opcoes.semRegistro) { feitos[item.chave] = new Date().toISOString(); salvarEstado(estado); }
    }
  }
  // guarda só os 7 dias mais recentes
  Object.keys(estado).sort().slice(0, -7).forEach(function (d) { delete estado[d]; });
  salvarEstado(estado);
  return n;
}

module.exports = { verificar: verificar, AGENDA: AGENDA, minutoOperacional: minutoOperacional, pendentes: pendentes, fontesProntas: fontesProntas, mandar: mandar };

/* ---------------- uso à mão ---------------- */
if (require.main === module) {
  const robo = require("./robo");
  const cfg = robo.lerEnv();
  const teste = process.argv.includes("--teste");
  const ensaio = process.argv.includes("--ensaio");   // agenda de verdade, destino de teste
  const soEste = process.argv[process.argv.indexOf("--teste") + 1];
  const dia = (process.argv.find(function (a) { return /^\d{4}-\d{2}-\d{2}$/.test(a); }) || "");
  const opcoes = {};
  if (dia) opcoes.agora = new Date(dia + "T23:59:00");
  if (ensaio) {
    opcoes.para = cfg.EMAIL_TESTE;
    if (!opcoes.para) { console.error("Preencha EMAIL_TESTE no .env"); process.exit(1); }
  }
  if (teste) {
    // --teste <id> --canal: manda no canal de verdade (CANAL_*), sem registrar como enviado
    const paraCanal = process.argv.includes("--canal");
    opcoes.semRegistro = true;
    if (!paraCanal) {
      opcoes.para = cfg.EMAIL_TESTE;
      if (!opcoes.para) { console.error("Preencha EMAIL_TESTE no .env"); process.exit(1); }
    }
    opcoes.forcar = function (blocos) {
      return blocos.filter(function (b) { return !soEste || soEste === b.id; })
        .map(function (b) { return { bloco: b, chave: b.id, fech: !!AGENDA[b.id].soDia, horaTexto: "teste" }; });
    };
  }
  verificar(cfg, console.log, opcoes)
    .then(function (n) { console.log(n + " e-mail(s) enviado(s)" + (opcoes.para ? " para " + opcoes.para : "")); process.exit(0); })
    .catch(function (e) { console.error("FALHOU: " + e.message); process.exit(1); });
}
