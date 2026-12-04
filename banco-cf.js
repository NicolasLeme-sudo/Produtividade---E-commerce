/* Telão pela Cloudflare (04/12/2026): o Supabase do telão ficou restrito (cota de tráfego).
   Imita só a parte do cliente do Supabase que o tv.html usa, lendo do Worker (cloudflare/worker.js),
   que o robô abastece (robo/nuvem-cf.js). Filtros e colunas são aplicados aqui, no navegador. */
(function () {
  "use strict";
  var GUARDA = "telao-cf", RENOVA_ANTES = 30 * 24 * 3600;

  function criarCliente(url) {
    url = url.replace(/\/$/, "");
    function lerSessao() {
      try { var s = JSON.parse(localStorage.getItem(GUARDA) || "null"); return s && s.exp > Date.now() / 1000 ? s : null; } catch (e) { return null; }
    }
    function guardar(s) { try { if (s) localStorage.setItem(GUARDA, JSON.stringify(s)); else localStorage.removeItem(GUARDA); } catch (e) {} }
    function comoSessao(s) { return s ? { access_token: s.token, expires_at: s.exp, user: { id: s.login, email: s.login }, role: s.role } : null; }
    function pedir(caminho, opcoes) {
      var c = typeof AbortController !== "undefined" ? new AbortController() : null, t = c && setTimeout(function () { c.abort(); }, 30000);
      if (c) opcoes.signal = c.signal;
      return fetch(url + caminho, opcoes).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (corpo) { if (t) clearTimeout(t); return { st: r.status, ok: r.ok, corpo: corpo }; });
      });
    }
    function ler(chave) {
      var s = lerSessao();
      if (!s) return Promise.reject(new Error("sem sessão"));
      return pedir("/k/" + encodeURIComponent(chave), { headers: { Authorization: "Bearer " + s.token }, cache: "no-store" }).then(function (r) {
        if (r.st === 401) { guardar(null); throw new Error("sessão inválida"); }
        if (r.st === 404) return null;
        if (!r.ok) throw new Error((r.corpo && r.corpo.erro) || "HTTP " + r.st);
        return r.corpo;
      });
    }

    function projetar(linha, cols) {
      if (cols === "*") return linha;
      var o = {};
      cols.split(",").forEach(function (p) {
        var m = /^\s*(?:(\w+):)?(\w+)(?:->(\w+))?\s*$/.exec(p);
        if (!m) throw new Error("coluna não suportada: " + p);
        var v = m[3] ? (linha[m[2]] || {})[m[3]] : linha[m[2]];
        o[m[1] || m[3] || m[2]] = v === undefined ? null : v;
      });
      return o;
    }
    // Quais partes guardadas no Worker respondem à consulta.
    function buscar(tabela, cols, paginas) {
      if (tabela === "perfis_acesso") {
        var s = lerSessao();
        return Promise.resolve(s ? [{ user_id: s.login, role: s.role }] : []);
      }
      if (/^competicao_(times|pontos|hora_ouro)$/.test(tabela)) return ler("t:" + tabela).then(function (v) { return v || []; });
      if (tabela !== "dashboard_snapshots") return Promise.reject(new Error("tabela fora do telão: " + tabela));
      if (/dados->resumo/.test(cols)) return ler("snap:operacao:resumo").then(function (v) { return v ? [{ pagina: "operacao", dados: { resumo: v.resumo }, atualizado_em: v.atualizado_em }] : []; });
      if (/dados->black/.test(cols)) return ler("snap:estoque:black").then(function (v) { return v ? [{ pagina: "estoque", dados: { black: v.black } }] : []; });
      if (!/\bdados\b/.test(cols)) return ler("meta").then(function (v) { return v || []; });
      return Promise.all((paginas || ["outbound", "inbound"]).filter(function (p) { return p === "outbound" || p === "inbound"; })
        .map(function (p) { return ler("snap:" + p); })).then(function (l) { return [].concat.apply([], l.map(function (v) { return v || []; })); });
    }
    function Consulta(tabela) {
      var q = { cols: "*", filtros: [], paginas: null, unico: "" };
      var api = {
        select: function (c) { q.cols = c || "*"; return api; },
        maybeSingle: function () { q.unico = "maybe"; return api; },
        single: function () { q.unico = "single"; return api; },
        then: function (ok, falha) { return executar().then(ok, falha); }
      };
      function filtro(teste) {
        return function (c, v) {
          if (c === "pagina") q.paginas = [].concat(v).map(String);
          q.filtros.push(function (l) { return teste(l[c], v); }); return api;
        };
      }
      api.eq = filtro(function (a, v) { return String(a) === String(v); });
      api.in = filtro(function (a, v) { return v.map(String).indexOf(String(a)) !== -1; });
      api.gte = filtro(function (a, v) { return a != null && a >= v; });
      api.lte = filtro(function (a, v) { return a != null && a <= v; });
      function executar() {
        return buscar(tabela, q.cols, q.paginas).then(function (linhas) {
          var saida = linhas.filter(function (l) { return q.filtros.every(function (f) { return f(l); }); }).map(function (l) { return projetar(l, q.cols); });
          if (!q.unico) return { data: saida, error: null };
          if (saida.length > 1 || (q.unico === "single" && !saida.length)) return { data: null, error: { message: saida.length + " linhas em " + tabela } };
          return { data: saida[0] || null, error: null };
        }).catch(function (e) { return { data: null, error: { message: e.message } }; });
      }
      return api;
    }

    function renovar() {
      var s = lerSessao();
      if (!s) return Promise.resolve({ data: { session: null }, error: { message: "sem sessão" } });
      return pedir("/renovar", { method: "POST", headers: { Authorization: "Bearer " + s.token } }).then(function (r) {
        if (r.st === 401) guardar(null);
        if (!r.ok) return { data: { session: comoSessao(lerSessao()) }, error: { message: (r.corpo && r.corpo.erro) || "HTTP " + r.st } };
        guardar(r.corpo); return { data: { session: comoSessao(r.corpo) }, error: null };
      }).catch(function (e) { return { data: { session: comoSessao(lerSessao()) }, error: { message: e.message } }; });
    }
    return {
      cloudflare: true,
      from: Consulta,
      auth: {
        getSession: function () {
          var s = lerSessao();
          if (s && s.exp - Date.now() / 1000 < RENOVA_ANTES) renovar();   // renova em segundo plano
          return Promise.resolve({ data: { session: comoSessao(s) }, error: null });
        },
        refreshSession: renovar,
        signInWithPassword: function (cred) {
          return pedir("/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ login: cred.email, senha: cred.password }) })
            .then(function (r) {
              if (!r.ok) return { data: { session: null }, error: { message: (r.corpo && r.corpo.erro) || "HTTP " + r.st } };
              guardar(r.corpo); return { data: { session: comoSessao(r.corpo), user: comoSessao(r.corpo).user }, error: null };
            }).catch(function (e) { return { data: { session: null }, error: { message: e.message } }; });
        },
        signOut: function () { guardar(null); return Promise.resolve({ error: null }); }
      }
    };
  }
  window.BancoCF = { criarCliente: criarCliente };
})();
