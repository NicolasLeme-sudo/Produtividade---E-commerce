/* Logins do telão na Cloudflare. Rode no terminal (pede a senha; ela não fica salva, só o hash):
     node cloudflare\usuarios.js            -> adiciona ou troca um login e envia a lista ao Worker
     node cloudflare\usuarios.js listar     -> mostra logins e perfis
     node cloudflare\usuarios.js remover <login>
   Perfis: admin (vê o modo diretoria, com R$) ou gestao (telão da operação).
   A lista (só hashes) fica fora do git: C:\Repositórios\Robos\cf-usuarios.json */
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const readline = require("readline");
const { execSync } = require("child_process");

const ARQ = "C:\\Repositórios\\Robos\\cf-usuarios.json";
const DOMINIO = "@vulcabras.com";
const lista = fs.existsSync(ARQ) ? JSON.parse(fs.readFileSync(ARQ, "utf8")) : {};

function perguntar(texto, oculto) {
  return new Promise(function (ok) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (oculto) rl._writeToOutput = function (s) { rl.output.write(/\r?\n/.test(s) ? "\n" : s.startsWith(texto) ? texto : "*"); };
    rl.question(texto, function (r) { rl.close(); ok(r.trim()); });
  });
}
function enviar() {
  fs.writeFileSync(ARQ, JSON.stringify(lista, null, 1));
  execSync("npx wrangler secret put USUARIOS", { cwd: __dirname, input: JSON.stringify(lista), stdio: ["pipe", "inherit", "inherit"] });
  console.log("Lista enviada ao Worker: " + Object.keys(lista).length + " login(s).");
}

(async function () {
  const cmd = process.argv[2];
  if (cmd === "listar") { Object.keys(lista).forEach(function (l) { console.log(l + " · " + lista[l].role); }); return; }
  if (cmd === "remover") {
    let l = String(process.argv[3] || "").toLowerCase(); if (l && l.indexOf("@") === -1) l += DOMINIO;
    if (!lista[l]) { console.log("Não achei " + l); return; }
    delete lista[l]; enviar(); return;
  }
  let login = (await perguntar("Login (ex.: telao ou nome@vulcabras.com): ")).toLowerCase();
  if (!login) return;
  if (login.indexOf("@") === -1) login += DOMINIO;
  const role = (await perguntar("Perfil (admin ou gestao): ")).toLowerCase();
  if (role !== "admin" && role !== "gestao") { console.log("Perfil inválido."); return; }
  const senha = await perguntar("Senha: ", true), conf = await perguntar("Repita a senha: ", true);
  if (!senha || senha !== conf) { console.log("Senhas diferentes."); return; }
  if (senha.length < 8) { console.log("Use ao menos 8 caracteres."); return; }
  const sal = crypto.randomBytes(16).toString("hex");
  lista[login] = { sal: sal, hash: crypto.createHash("sha256").update(sal + senha).digest("hex"), role: role };
  enviar();
})().catch(function (e) { console.error("FALHOU: " + e.message); process.exit(1); });
