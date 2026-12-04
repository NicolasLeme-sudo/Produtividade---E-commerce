/* Dados do telão na Cloudflare (04/12/2026): o Supabase do telão ficou restrito (cota de tráfego).
   O robô grava aqui as partes dos snapshots que o telão lê; o telão lê com o token do login.
   Não faz conta nem lê o JSON (limite de CPU do plano grátis): só guarda e devolve.

   GET  /k/<chave>      Authorization: Bearer <token>   -> JSON guardado
   PUT  /k/<chave>      X-Robo: <ROBO_CHAVE>             -> grava
   POST /login          {login, senha}                   -> {token, login, role, exp}
   POST /renovar        Authorization: Bearer <token>    -> token novo

   Segredos (wrangler secret put): ROBO_CHAVE, SEGREDO, USUARIOS = {"login@x": {"sal":"..","hash":"..","role":"admin"}} */

const CHAVES = /^(meta|snap:outbound|snap:inbound|snap:operacao:resumo|snap:estoque:black|t:competicao_times|t:competicao_pontos|t:competicao_hora_ouro)$/;
const ORIGENS = /^https:\/\/produtividadee-commerce(-[a-z0-9-]+)?\.vercel\.app$|^http:\/\/localhost(:\d+)?$/;
const VALIDADE = 90 * 24 * 3600;   // 90 dias; o telão renova sozinho

const enc = new TextEncoder();
function b64(buf) { return btoa(String.fromCharCode.apply(null, new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
async function hmac(segredo, texto) {
  const k = await crypto.subtle.importKey("raw", enc.encode(segredo), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64(await crypto.subtle.sign("HMAC", k, enc.encode(texto)));
}
async function sha(texto) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(texto)))).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
}
function igual(a, b) {   // comparação em tempo constante
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function emitir(env, login, role) {
  const exp = Math.floor(Date.now() / 1000) + VALIDADE;
  const corpo = b64(enc.encode(JSON.stringify({ login: login, role: role, exp: exp })));
  return { token: corpo + "." + await hmac(env.SEGREDO, corpo), login: login, role: role, exp: exp };
}
async function conferir(env, req) {
  const m = /^Bearer (.+)\.(.+)$/.exec(req.headers.get("Authorization") || "");
  if (!m || !igual(await hmac(env.SEGREDO, m[1]), m[2])) return null;
  const p = JSON.parse(atob(m[1].replace(/-/g, "+").replace(/_/g, "/")));
  if (p.exp < Date.now() / 1000) return null;
  const u = JSON.parse(env.USUARIOS || "{}")[p.login];
  return u && u.role === p.role ? p : null;   // usuário tirado da lista perde o acesso na hora
}

export default {
  async fetch(req, env) {
    const origem = req.headers.get("Origin") || "";
    const cors = {
      "Access-Control-Allow-Origin": ORIGENS.test(origem) ? origem : "https://produtividadee-commerce.vercel.app",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Vary": "Origin",
    };
    const json = function (o, st) { return new Response(JSON.stringify(o), { status: st || 200, headers: Object.assign({ "Content-Type": "application/json" }, cors) }); };
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const url = new URL(req.url), caminho = decodeURIComponent(url.pathname);

    try {
      if (req.method === "POST" && caminho === "/login") {
        const b = await req.json(), login = String(b.login || "").trim().toLowerCase();
        const u = JSON.parse(env.USUARIOS || "{}")[login];
        if (!u || !igual(await sha(u.sal + String(b.senha || "")), u.hash)) return json({ erro: "Usuário ou senha inválidos" }, 401);
        return json(await emitir(env, login, u.role));
      }
      if (req.method === "POST" && caminho === "/renovar") {
        const p = await conferir(env, req);
        return p ? json(await emitir(env, p.login, p.role)) : json({ erro: "sessão inválida" }, 401);
      }
      const m = /^\/k\/(.+)$/.exec(caminho);
      if (!m || !CHAVES.test(m[1])) return json({ erro: "não encontrado" }, 404);
      if (req.method === "PUT") {
        if (!env.ROBO_CHAVE || !igual(req.headers.get("X-Robo") || "", env.ROBO_CHAVE)) return json({ erro: "sem permissão" }, 401);
        await env.TELAO.put(m[1], req.body);
        return json({ ok: true });
      }
      if (req.method === "GET") {
        if (!await conferir(env, req)) return json({ erro: "sessão inválida" }, 401);
        const v = await env.TELAO.get(m[1], "stream");
        if (!v) return json({ erro: "sem dado" }, 404);
        return new Response(v, { headers: Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, cors) });
      }
      return json({ erro: "método" }, 405);
    } catch (e) {
      return json({ erro: String(e && e.message || e) }, 500);
    }
  },
};
