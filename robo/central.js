/* Central de relatórios (07/12): guarda uma cópia de cada relatório reconhecido em C:\Central e registra na tabela
   downloads do PostgreSQL local, para a equipe reaproveitar. Só roda com CENTRAL=1 no .env.
   Nunca trava a rodada: o registro no banco corre à parte, com tempo limite, e todo erro vira só uma linha no log.
   Senha do banco: %APPDATA%\postgresql\pgpass.conf (nunca no .env).
   node central.js ARQUIVO   -> guarda um arquivo na mão. */
"use strict";
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

// Os valores vão pela entrada do psql, em UTF-8: na linha de comando do Windows os acentos chegariam corrompidos.
function texto(v) { return "'" + String(v).replace(/'/g, "''") + "'"; }
function sql(d) {
  return "insert into downloads (sistema, relatorio, periodo, arquivo) values ('WMS', " + [d.relatorio, d.periodo, d.arquivo].map(texto).join(", ") + ")\n" +
    "on conflict (sistema, relatorio, periodo) do update set arquivo = excluded.arquivo, baixado_em = now();\n";
}

function carimbo(d) {
  const n = function (v) { return String(v).padStart(2, "0"); };
  return d.getFullYear() + "-" + n(d.getMonth() + 1) + "-" + n(d.getDate()) + "_" + n(d.getHours()) + n(d.getMinutes()) + n(d.getSeconds());
}

function registrar(cfg, dados, log) {
  return new Promise(function (fim) {
    const falhou = function (m) { log("   Central: cópia guardada, mas o registro no banco falhou: " + m); fim(false); };
    try {
      const psql = cfg.CENTRAL_PSQL || path.join(process.env.LOCALAPPDATA || "", "pgsql", "bin", "psql.exe");
      const args = ["-X", "-q", "-w", "-h", "localhost", "-p", cfg.CENTRAL_PORTA || "5432", "-U", cfg.CENTRAL_USUARIO || "nicolas", "-d", "central",
        "-v", "ON_ERROR_STOP=1"];
      const env = Object.assign({}, process.env, { PGCONNECT_TIMEOUT: "5", PGCLIENTENCODING: "UTF8" });
      const p = execFile(psql, args, { env: env, timeout: 15000, windowsHide: true }, function (erro, saida, stderr) {
        if (!erro) return fim(true);
        falhou(erro.killed ? "o banco não respondeu em 15 s" : String(stderr || erro.message).trim().split(/\r?\n/)[0]);
      });
      p.stdin.on("error", function () {});   // psql fechou antes de ler: o erro já chega no callback acima
      p.stdin.end(sql(dados), "utf8");
    } catch (e) { falhou(e.message); }
  });
}

// A cópia é feita na hora (o robô move o arquivo logo depois); o banco não é esperado por quem chama.
function guardar(cfg, arq, rel, log) {
  if (cfg.CENTRAL !== "1") return Promise.resolve(false);
  try {
    const mod = fs.statSync(arq).mtime;
    const dir = path.join(cfg.CENTRAL_DIR || "C:\\Central", "wms", rel.id.replace(/^up-/, ""));
    const destino = path.join(dir, carimbo(mod) + "_" + path.basename(arq));
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(arq, destino);
    return registrar(cfg, { relatorio: rel.nome, periodo: carimbo(mod), arquivo: destino }, log);
  } catch (e) {
    log("   Central: não guardou " + path.basename(arq) + ": " + e.message);
    return Promise.resolve(false);
  }
}

module.exports = { guardar: guardar };

if (require.main === module) {
  const robo = require("./robo"), cfg = robo.lerEnv(), arq = process.argv[2];
  const id = arq && fs.existsSync(arq) ? robo.identificar(arq) : null;
  if (cfg.CENTRAL !== "1") console.log("Central desligada: falta CENTRAL=1 no .env");
  else if (!id || !id.rel) console.log("Uso: node central.js ARQUIVO (relatório reconhecido pelo robô)");
  else guardar(cfg, path.resolve(arq), id.rel, robo.log).then(function (ok) { console.log(ok ? "Guardado e registrado." : "Falhou: veja a mensagem acima."); process.exit(ok ? 0 : 1); });
}
