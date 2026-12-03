// Vigia do robô do telão (29/11/2026): roda a cada 10 min pelo Agendador (vigia-robo.vbs, sem janela).
// Se o robô não está rodando, ou se os dados do telão (snapshot "operacao") passam de LIMITE_MIN minutos
// sem atualizar, desliga só o robô do telão (nunca o robô do Report, que também é robo.js mas com
// --max-old-space-size) e liga de novo escondido. Também religa se a pasta telao-enviados fica sem arquivo
// novo há 25 min em operação (75 min fora). No máximo 1 religada a cada 25 min, para não entrar em
// ciclo (a 1ª rodada depois de ligar é mais lenta). Se o Supabase não responde, não faz nada: religar não resolve.
// Registro em vigia-robo.log.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { createClient } = require("@supabase/supabase-js");

const LIMITE_MIN = 45;
// 01/12: robô travou às 23h50 com o processo vivo (não baixava mais) e a tela ficou parada até alguém religar.
// Agora também olha a pasta telao-enviados: em operação o robô baixa algo a cada 10 min; sem arquivo novo há
// LIMITE_ARQ_MIN, religa. Fora da operação só roda OP/Itens de NF de hora em hora, então o limite é maior.
const LIMITE_ARQ_MIN = 25, LIMITE_ARQ_FORA_MIN = 75;
const ESPERA_ENTRE_RELIGADAS_MIN = 25;
const PASTA = __dirname;
const ARQ_LOG = path.join(PASTA, "vigia-robo.log");
const ARQ_ESTADO = path.join(PASTA, "vigia-estado.json");

function log(t) {
  const linha = new Date().toLocaleString("pt-BR") + "  " + t + "\n";
  try { fs.appendFileSync(ARQ_LOG, linha); } catch (e) {}
}
function ps(cmd) { return execFileSync("powershell", ["-NoProfile", "-Command", cmd], { encoding: "utf8", timeout: 60000 }); }

// 03/12: o padrão antigo 'robo\.js' também pegava o próprio vigia-robo.js: ele se contava como robô rodando e, ao religar,
// se matava antes de ligar o robô de novo. Agora só "robo.js"/"baixar.js" como nome inteiro, nunca o do Report (max-old-space).
const ACHA_TELAO = "$_.CommandLine -match '(^|\\s)(robo|baixar)\\.js' -and $_.CommandLine -notmatch 'max-old-space|vigia-robo'";
function robosDoTelao() {
  const saida = ps("Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { " + ACHA_TELAO + " } | ForEach-Object { $_.ProcessId }");
  return saida.split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean);
}

function religar(motivo) {
  let estado = {};
  try { estado = JSON.parse(fs.readFileSync(ARQ_ESTADO, "utf8")); } catch (e) {}
  const minDesde = (Date.now() - (estado.ultima || 0)) / 60000;
  if (minDesde < ESPERA_ENTRE_RELIGADAS_MIN) { log("precisaria religar (" + motivo + ") mas religou há " + Math.round(minDesde) + " min; espero"); return; }
  log("RELIGANDO o robô do telão: " + motivo);
  // Grava ANTES de mexer: se um dos passos abaixo estourar o tempo (o powershell deste PC às vezes demora), o estado
  // já vale e o vigia não religa de novo 10 min depois (29/11: religou a cada 10 min e nenhuma rodada terminava).
  fs.writeFileSync(ARQ_ESTADO, JSON.stringify({ ultima: Date.now(), motivo: motivo }));
  // Cada passo à parte: um powershell que estoura o tempo não impede de ligar o robô no fim.
  const passo = function (cmd) { try { ps(cmd); } catch (e) { log("   passo falhou (" + String(e.message || e).split("\n")[0] + "); sigo"); } };
  passo("Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { " + ACHA_TELAO + " } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }");
  passo("Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine -match 'ChromeRobo' } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch {} }");
  // só a janela do telão (a do robô do Report também roda um ligar-robo.bat)
  passo("Get-CimInstance Win32_Process -Filter \"Name='cmd.exe'\" | Where-Object { $_.CommandLine -match 'Produtividade---E-commerce.robo.ligar-robo\\.bat' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }");
  for (const t of ["robo.lock", "baixar.lock"]) { try { fs.unlinkSync(path.join(PASTA, t)); } catch (e) {} }
  // Com a janela preta (CMD) aberta, para o Nicolas acompanhar o robô (pedido de 29/11).
  require("child_process").spawn("cmd.exe", ["/c", "start", "Robo do Telao", "cmd", "/c", path.join(PASTA, "ligar-robo.bat")], { cwd: PASTA, detached: true, stdio: "ignore" }).unref();
}

function lerEnv() {
  const env = {};
  fs.readFileSync(path.join(PASTA, ".env"), "utf8").split(/\r?\n/).forEach(function (l) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim()); if (m) env[m[1]] = m[2].trim();
  });
  return env;
}

(async function () {
  try {
    if (!robosDoTelao().length) { religar("robô do telão não estava rodando"); return; }
    const env = lerEnv();
    try {
      const pasta = path.join(env.PASTA || "", "telao-enviados");
      let ult = 0;
      fs.readdirSync(pasta).forEach(function (n) { const t = fs.statSync(path.join(pasta, n)).mtimeMs; if (t > ult) ult = t; });
      const { emOperacao } = require("./baixar.js");
      const operando = emOperacao() && emOperacao(Date.now() - LIMITE_ARQ_MIN * 60000);
      const lim = operando ? LIMITE_ARQ_MIN : LIMITE_ARQ_FORA_MIN, idadeArq = Math.round((Date.now() - ult) / 60000);
      if (ult && idadeArq > lim) { religar("nenhum arquivo baixado há " + idadeArq + " min (limite " + lim + ")"); return; }
    } catch (e) { log("não consegui ver a pasta telao-enviados (" + String(e.message || e).split("\n")[0] + ")"); }
    const html = fs.readFileSync(path.join(PASTA, "..", "tv.html"), "utf8");
    const chave = /sb_publishable_[A-Za-z0-9_-]+|eyJ[A-Za-z0-9_.-]{80,}/.exec(html)[0];
    const sb = createClient("https://vehfchdfbukrbcedciiy.supabase.co", chave);
    const ent = await Promise.race([
      sb.auth.signInWithPassword({ email: env.PROD_EMAIL, password: env.PROD_SENHA }),
      new Promise(function (_, rej) { setTimeout(function () { rej(new Error("Supabase não respondeu em 40 s")); }, 40000); })
    ]);
    if (ent.error) throw ent.error;
    const r = await sb.from("dashboard_snapshots").select("atualizado_em").eq("pagina", "operacao").single();
    if (r.error) throw r.error;
    const idade = Math.round((Date.now() - new Date(r.data.atualizado_em)) / 60000);
    if (idade > LIMITE_MIN) religar("dados do telão com " + idade + " min (limite " + LIMITE_MIN + ")");
    else log("ok · dados com " + idade + " min");
  } catch (e) {
    log("não consegui conferir (" + String(e.message || e).split("\n")[0] + "); não religo");
  }
  process.exit(0);
})();
