// Resultados finais da Black (pódio + convocação dos campeões por segmento) -> C:/Entrega de Arquivos/Missao_Black_2026_Resultados.html
// Uso: node docs/black/gerar-resultados.js        (rode de novo para atualizar com os dados mais novos do banco)
// Placar = mesma conta do sistema (regras-black.js: placarDoDia + acumulado), por turno, soma dos dias da Black até hoje.
// Visual/escalação/carrinhos = do arquivo da convocação (Missao_Black_2026_Apresentacao_e_Convocacao.html).
const fs = require('fs'), path = require('path');
const RAIZ = path.join(__dirname, '..', '..');
const ORIGEM = 'C:/Entrega de Arquivos/Missao_Black_2026_Apresentacao_e_Convocacao.html';
const SAIDA = 'C:/Entrega de Arquivos/Missao_Black_2026_Resultados.html';
const { createClient } = require(RAIZ + '/robo/node_modules/@supabase/supabase-js');
const env = {}; fs.readFileSync(RAIZ + '/robo/.env', 'utf8').split(/\r?\n/).forEach(l => { const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim()); if (m) env[m[1]] = m[2].trim(); });
require(RAIZ + '/regras-black.js'); const RB = globalThis.RegrasBlack;
const COR = { 1: 'Vermelho', 2: 'Azul', 3: 'Verde', 4: 'Amarelo', 5: 'Rosa', 6: 'Roxo', 7: 'Laranja', 8: 'Branco' };
const SEG = { checkout: 'Checkout', vestuario: 'Vestuário', colmeia: 'Colmeia' };
const ORDEM_SEG = ['checkout', 'vestuario', 'colmeia'];

(async () => {
  // ---- banco ----
  const html = fs.readFileSync(path.join(RAIZ, 'tv.html'), 'utf8');
  const key = /sb_publishable_[A-Za-z0-9_-]+|eyJ[A-Za-z0-9_.-]{80,}/.exec(html)[0];
  const sb = createClient('https://vehfchdfbukrbcedciiy.supabase.co', key);
  const a = await sb.auth.signInWithPassword({ email: env.PROD_EMAIL, password: env.PROD_SENHA });
  if (a.error) throw new Error('login: ' + a.error.message);
  const [s, c, l, o] = await Promise.all([
    sb.from('dashboard_snapshots').select('dados').eq('pagina', 'outbound').maybeSingle(),
    sb.from('competicao_times').select('*'), sb.from('competicao_pontos').select('*'), sb.from('competicao_hora_ouro').select('*')]);
  [s, c, l, o].forEach(x => { if (x.error) throw new Error(x.error.message); });
  const snap = (s.data && s.data.dados) || {}, cad = c.data || [], lanc = l.data || [], ouros = o.data || [];
  const agora = new Date(), hoje = RB.turnoAtual(agora).dia;
  const dias = RB.DIAS.map(d => d[0]).filter(d => d <= hoje);

  const turnos = {};
  [[1, '1º Turno'], [2, '2º Turno']].forEach(([num, turno]) => {
    const cadT = cad.filter(x => x.turno === turno); if (!cadT.length) return;
    const pls = dias.map(dia => RB.placarDoDia({ c: RB.calcularCompeticao(snap, cadT, dia, cad), snap, cadastro: cadT, dia, turno, agora,
      lanc: lanc.filter(x => x.dia === dia && x.turno === turno), ouro: ouros.filter(x => x.dia === dia && x.turno === turno) }));
    const ac = RB.acumulado(pls);
    // Peças produzidas (separação + conferência) de cada time na soma dos dias da Black (só até ontem: RB.DIAS vai até 29/11)
    const pecas = {}; pls.forEach(pl => pl.linhas.forEach(x => { pecas[x.n] = (pecas[x.n] || 0) + (x.pecas || 0); }));
    // Produção de login fora da escalação (Diego, Livia…) lançada como ajuste por piso: também é peça produzida pelo time
    lanc.filter(l => l.turno === turno && dias.includes(l.dia) && l.categoria === 'ajuste' && /^Separação de login fora da escalação/.test(l.motivo || ''))
      .forEach(l => { pecas[l.time] = (pecas[l.time] || 0) + (l.pontos || 0); });
    const rank = Object.keys(ac).map(n => ({ n: +n, cor: COR[n], seg: SEG[RB.grupoDoTime ? RB.grupoDoTime(+n) : 'checkout'], total: ac[n].total, pecas: Math.round(pecas[n] || 0) })).sort((x, y) => y.total - x.total);
    rank.forEach((r, i) => { r.pos = i + 1; });
    const campeoes = ORDEM_SEG.map(g => rank.find(r => r.seg === SEG[g])).filter(Boolean);
    turnos[num] = { E: { rank, campeoes, pecas: rank.reduce((s, r) => s + r.pecas, 0) } };
  });
  // ---- Distribuidora: pontos genéricos de docs/black/distr-resultados.json (chaves = cor dos times da DISTR; T2 tem sufixo 2)
  const dj = JSON.parse(fs.readFileSync(path.join(__dirname, 'distr-resultados.json'), 'utf8'));
  [1, 2].forEach(num => {
    const pts = dj[num]; if (!pts) return;
    const rank = Object.keys(pts).map(cor => ({ cor, seg: 'Ressuprimento', total: pts[cor] })).sort((x, y) => y.total - x.total);
    rank.forEach((r, i) => { r.pos = i + 1; });
    (turnos[num] = turnos[num] || {}).D = { rank, campeoes: [rank[0]] };
  });
  const parcial = agora < new Date(2026, 10, 30, 0, 30);
  const p2 = n => String(n).padStart(2, '0');
  const RES = { parcial, distrProv: !!dj.provisorio, atualizado: p2(agora.getDate()) + '/' + p2(agora.getMonth() + 1) + ' ' + p2(agora.getHours()) + 'h' + p2(agora.getMinutes()), turnos };

  // ---- visual/dados do arquivo da convocação ----
  const L = fs.readFileSync(ORIGEM, 'utf8').split('\n');
  const idx = t => L.findIndex(x => x.startsWith(t));
  const bloco = (ini, fim) => L.slice(idx(ini), idx(fim)).join('\n');
  const css = [bloco('/* ===== Convocação ===== */', '/* ===== Tela cheia da apresentação'),
               bloco('/* ===== Convocação: escolha', '/* ===== Ajustes 25/11'),
               L[idx('.pc .pn.dia')], L[idx('.cv-lead .al')]].join('\n');
  const dados = ['var DATA=', 'var HEX=', 'var TURNO=', 'var CAR_IMG=', 'var CAR_DIM=', 'var FUMACA_SVG=', 'var DATA_DISTR=', 'var CAR_IMG_DISTR=', 'var CAR_DIM_DISTR=', 'var CAR_NF_DISTR=', 'var CAR_ESC_DISTR='].map(t => { const i = idx(t); if (i < 0) throw new Error('não achei ' + t); return L[i]; }).join('\n');

  let modelo = fs.readFileSync(path.join(__dirname, 'resultados-modelo.html'), 'utf8');
  modelo = modelo.split('/*@@CSS@@*/').join(css).split('/*@@DADOS@@*/').join(dados).split('/*@@RES@@*/').join(JSON.stringify(RES));
  fs.writeFileSync(SAIDA, modelo);
  console.log('Gerado:', SAIDA, '· parcial:', parcial, '· dias:', dias.join(', '));
  Object.keys(turnos).forEach(t => { const E = turnos[t].E; console.log(t + 'º turno · ' + E.pecas + ' peças'); E.rank.forEach(r => console.log('  ', r.pos + 'º', r.cor, r.seg, r.total, 'pts ·', r.pecas, 'pç')); console.log('  campeões:', E.campeoes.map(x => x.seg + '=' + x.cor).join(' · ')); const D = turnos[t].D; if (D) console.log('  DISTR (provisório):', D.rank.map(r => r.cor + '=' + r.total).join(' · ')); });
})().catch(e => { console.error('ERRO', e.message || e); process.exit(1); });
