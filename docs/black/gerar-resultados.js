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
  const pres = presenca();
  // 30/11: assiduidade = regra apresentada na abertura da Black (P.assiduidadeMax = 500 × presentes ÷ escalados), calculada POR DIA e somada nos 3 dias
  // (até 1.500 por time). Escalados = escalação da convocação; presença = relatórios do RH. Não estava no placar: entra aqui.
  const MAXA = (RB.P && RB.P.assiduidadeMax) || 500;
  const assid = (f, tu, cor) => { const d = pres.dias[f + '|' + tu + '|' + cor]; if (!d) return 0; const n = Object.keys(d).length;
    return Math.round([0, 1, 2].reduce((s, i) => s + MAXA * Object.values(d).filter(x => x[i]).length / n, 0)); };
  const ASSID = {};
  // 30/11: todos os times do segmento são convocados (brinde por produtividade), do pior ao melhor colocado; o campeão fecha com o prêmio master
  const ordemConv = r => r.map((x, i) => i).reverse();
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
    const rank = Object.keys(ac).map(n => { const a = assid('E', num, COR[n]); (ASSID['E' + num] = ASSID['E' + num] || {})[COR[n]] = a;
      return { n: +n, cor: COR[n], seg: SEG[RB.grupoDoTime ? RB.grupoDoTime(+n) : 'checkout'], total: ac[n].total + a, assid: a, pecas: Math.round(pecas[n] || 0) }; }).sort((x, y) => y.total - x.total);
    // 30/11: um pódio por segmento (posição dentro do segmento) e convocação do campeão de cada um
    const segs = ORDEM_SEG.map(g => { const r = rank.filter(x => x.seg === SEG[g]).map((x, i) => ({ cor: x.cor, total: x.total, pos: i + 1 })); return { seg: SEG[g], rank: r, conv: ordemConv(r) }; }).filter(s => s.rank.length);
    // Expedição e Gestão de Estoque não competem por pontos: cada time sozinho no 1º lugar (Gestão = turno ADM, entra nos 2 turnos)
    // meta = regra vigente (regras-black.js); a convocação tem texto antigo do FIFO (2%)
    const META = { 'Expedição': `Embarcar ${RB.META_EXPEDICAO_PCT}% do que foi conferido`, Corte: `Resolver ${RB.META_CORTE_PCT}% do que foi sinalizado como corte`,
      Pula: `No máximo ${RB.TETO_PULA_PCT}% dos itens em tela nas colmeias`, FIFO: `No máximo ${RB.TETO_FIFO_PCT}% dos itens com 2+ dias úteis` };
    segs.push({ seg: 'Expedição', apoio: true, rank: [{ cor: 'Expedição', total: null, pos: 1, meta: META['Expedição'] }], conv: [0] });
    if (num === 1) segs.push({ seg: 'Gestão de Estoque', apoio: true, rank: ['Corte', 'Pula', 'FIFO'].map(cor => ({ cor, total: null, pos: 1, tt: 3, meta: META[cor] })), conv: [0, 1, 2] });
    turnos[num] = { E: { segs, pecas: rank.reduce((s, r) => s + r.pecas, 0) } };
  });
  // ---- Distribuidora. Turno com dados reais em C:/Leitura de Arquivos/distr_pontos_black.json (nomes ficam fora do repositório):
  //   1 ponto por peça = coleta + conferência de 27/11 repetida nos dias em que a pessoa veio + ressuprimento real por dia + assiduidade + vistorias (banco da DISTR).
  // Turno sem dados reais: pontos genéricos de docs/black/distr-resultados.json (chaves = cor; T2 com sufixo 2).
  const dj = JSON.parse(fs.readFileSync(path.join(__dirname, 'distr-resultados.json'), 'utf8'));
  const ARQ_D = 'C:/Leitura de Arquivos/distr_pontos_black.json', dr = fs.existsSync(ARQ_D) ? JSON.parse(fs.readFileSync(ARQ_D, 'utf8')) : {};
  const distrProv = { 1: !dr[1], 2: !dr[2] }, DET = {};
  [1, 2].forEach(num => {
    let pts = dj[num];
    if (dr[num]) {
      pts = {};
      Object.keys(dr[num]).filter(cor => cor !== 'obs').forEach(cor => {
        const x = dr[num][cor], d = pres.dias['D|' + num + '|' + cor] || {};
        // comum = produção da turma dividida igual entre os times (T02: folha de 2 dias projetada para 3)
        let cc = x.comum || 0;
        // coleta2d = produção de 2 dias da pessoa: vale metade por dia em que ela veio (proporcional aos 3 dias); só para o time de quem fez
        Object.keys(x.coleta2d || {}).forEach(n => { const p = d[n]; if (!p) throw new Error('DISTR: ' + n + ' não está na escalação de ' + cor); cc += x.coleta2d[n] / 2 * p.filter(Boolean).length; });
        Object.keys(x.coletaConf27 || {}).forEach(n => { const p = d[n]; if (!p) throw new Error('DISTR: ' + n + ' não está na escalação de ' + cor); cc += x.coletaConf27[n] * p.filter(Boolean).length; });
        const rs = Object.values(x.ressup || {}).reduce((s, v) => s + v.reduce((a, b) => a + b, 0), 0), a = assid('D', num, cor), vi = x.vistoria || 0;
        pts[cor] = Math.round(cc + rs + a + vi); DET[num + ' ' + cor] = { coletaConf: cc, ressup: rs, assid: a, vistoria: vi, total: pts[cor] };
      });
    }
    if (!pts) return;
    const rank = Object.keys(pts).map(cor => ({ cor, total: pts[cor] })).sort((x, y) => y.total - x.total);
    rank.forEach((r, i) => { r.pos = i + 1; });
    (turnos[num] = turnos[num] || {}).D = { segs: [{ seg: 'Ressuprimento', rank, conv: ordemConv(rank) }], prov: distrProv[num] };
  });
  const parcial = agora < new Date(2026, 10, 30, 0, 30);
  const p2 = n => String(n).padStart(2, '0');
  const RES = { parcial, distrProv: false, atualizado: p2(agora.getDate()) + '/' + p2(agora.getMonth() + 1) + ' ' + p2(agora.getHours()) + 'h' + p2(agora.getMinutes()), turnos, pres: pres.res };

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
  Object.keys(turnos).forEach(t => { console.log(t + 'º turno · ' + turnos[t].E.pecas + ' peças'); ['E', 'D'].forEach(f => (turnos[t][f] ? turnos[t][f].segs : []).forEach(s => console.log('  ', f, s.seg + ':', s.rank.map(r => r.pos + 'º ' + r.cor + (r.total != null ? ' ' + r.total : '')).join(' · ')))); });
  const bz = baseBrindes(turnos, pres);
  console.log('Brindes:', JSON.stringify(bz.tot), '·', bz.arq);
  console.log('Pontos de assiduidade E-comm:', JSON.stringify(ASSID));
  Object.keys(DET).forEach(k => console.log('DISTR', k, JSON.stringify(DET[k])));
  console.log('Assiduidade (3 dias):', pres.ok, 'de', pres.tot, '· retirados dos times (mais de 1 falta):', pres.nFora, '· conferência:', pres.csv);
  Object.keys(pres.res.fora).forEach(k => console.log('   fora', k, '·', pres.res.fora[k].join(', ')));
})().catch(e => { console.error('ERRO', e.message || e); process.exit(1); });

// ---- Base de brindes (30/11) -> C:/Entrega de Arquivos/Missao_Black_2026_Brindes.xlsx
// Assiduidade = presente nos 3 dias (+ líder do time). Premiação geral: campeão do segmento = prêmio master; demais colocados = brinde por produtividade.
// Cada pessoa recebe no máximo 1 brinde de cada tipo; líder de mais de um time conta 1 vez (vale o melhor: master > produtividade).
function baseBrindes(turnos, pres) {
  const XLSX = require(RAIZ + '/robo/node_modules/xlsx');
  const L = fs.readFileSync(ORIGEM, 'utf8').split('\n');
  const pega = t => JSON.parse(L.find(x => x.startsWith(t)).slice(t.length).replace(/;\s*$/, ''));
  const lider = {}; [['E', pega('var DATA=')], ['D', pega('var DATA_DISTR=')]].forEach(([f, a]) => a.forEach(T => { lider[f + '|' + T.turno + '|' + T.cor] = T.lider; }));
  const pos = {};   // f|turno|cor -> { seg, pos }
  Object.keys(turnos).forEach(num => ['E', 'D'].forEach(f => (turnos[num][f] ? turnos[num][f].segs : []).forEach(s => s.rank.forEach(r => { pos[f + '|' + (r.tt || num) + '|' + r.cor] = { seg: s.seg, pos: r.pos }; }))));
  const nomeTurno = t => t === '3' ? 'ADM' : t + 'º Turno', LOC = { E: 'E-comm', D: 'DISTR' };
  const pessoas = {};   // chave pessoa -> linha
  const add = (k, n, funcao, ass, ger) => {
    const [f, t, cor] = k.split('|'), p = pos[k], id = f + '|' + n.toUpperCase();
    const prem = ger && p ? (p.pos === 1 ? 'master' : 'produtividade') : '';
    const o = pessoas[id] || (pessoas[id] = { Local: LOC[f], Turno: nomeTurno(t), Time: cor.replace(/2$/, ''), Segmento: p ? p.seg : '', 'Colocação': p ? p.pos + 'º' : '', Nome: n, 'Função': funcao, Assiduidade: 0, Produtividade: 0, 'Prêmio master': 0 });
    if (ass) o.Assiduidade = 1;
    if (prem === 'master') { o['Prêmio master'] = 1; o.Produtividade = 0; }
    else if (prem === 'produtividade' && !o['Prêmio master']) o.Produtividade = 1;
    // líder de mais de um time: lista todos os times, segmentos e colocações
    const tm = cor.replace(/2$/, ''), jun = (a, v) => String(a).split(' / ').includes(String(v)) ? a : a + ' / ' + v;
    if (o._k && o._k !== k) { o.Time = jun(o.Time, tm); if (p) { o.Segmento = jun(o.Segmento, p.seg); o['Colocação'] = o['Colocação'] + ' / ' + p.pos + 'º'; } if (!o.Turno.includes(nomeTurno(t))) o.Turno += ' / ' + nomeTurno(t); }
    o._k = o._k || k; o._t = o._t || nomeTurno(t);   // resumo conta a pessoa no 1º turno/local em que aparece
  };
  Object.keys(pres.dias).forEach(k => {
    if (!pos[k]) return;   // time fora da apresentação deste turno
    const fora = pres.res.fora[k] || [], ok = pres.res.ok[k] || [];
    Object.keys(pres.dias[k]).forEach(n => add(k, n, 'Colaborador', ok.includes(n), !fora.includes(n)));
    if (lider[k]) add(k, lider[k], 'Líder', true, true);
  });
  const linhas = Object.values(pessoas).map(o => { delete o._k; return o; }).map(o => Object.assign(o, { 'Total de brindes': o.Assiduidade + o.Produtividade + o['Prêmio master'] }))
    .sort((a, b) => (a.Local + a.Turno + a.Segmento + a.Time + (a['Função'] === 'Líder' ? 0 : 1) + a.Nome).localeCompare(b.Local + b.Turno + b.Segmento + b.Time + (b['Função'] === 'Líder' ? 0 : 1) + b.Nome));
  // resumo por turno e local
  const res = {}, tot = { Assiduidade: 0, Produtividade: 0, 'Prêmio master': 0, Total: 0, Pessoas: 0 };
  linhas.forEach(o => { const k = o._t + '|' + o.Local, r = res[k] || (res[k] = { Turno: o._t, Local: o.Local, Assiduidade: 0, Produtividade: 0, 'Prêmio master': 0, Total: 0, Pessoas: 0 });
    ['Assiduidade', 'Produtividade', 'Prêmio master'].forEach(c => { r[c] += o[c]; tot[c] += o[c]; }); r.Total += o['Total de brindes']; tot.Total += o['Total de brindes']; if (o['Total de brindes']) { r.Pessoas++; tot.Pessoas++; } });
  const ordemT = { '1º Turno': 1, 'ADM': 2, '2º Turno': 3 };
  const resumo = Object.values(res).sort((a, b) => ordemT[a.Turno] - ordemT[b.Turno] || a.Local.localeCompare(b.Local));
  resumo.push(Object.assign({ Turno: 'Total', Local: '' }, tot));
  const wb = XLSX.utils.book_new();
  const ws1 = XLSX.utils.json_to_sheet(resumo); ws1['!cols'] = [12, 10, 13, 14, 14, 10, 10].map(w => ({ wch: w }));
  const ws2 = XLSX.utils.json_to_sheet(linhas.map(o => { const c = Object.assign({}, o); delete c._t; return c; })); ws2['!cols'] = [8, 10, 12, 18, 10, 40, 12, 12, 13, 14, 16].map(w => ({ wch: w })); ws2['!autofilter'] = { ref: ws2['!ref'] };
  XLSX.utils.book_append_sheet(wb, ws1, 'Resumo'); XLSX.utils.book_append_sheet(wb, ws2, 'Base');
  let arq = 'C:/Entrega de Arquivos/Missao_Black_2026_Brindes.xlsx';
  try { XLSX.writeFile(wb, arq); } catch (e) { if (e.code !== 'EBUSY' && e.code !== 'EPERM') throw e; const h = new Date(); arq = arq.replace('.xlsx', '_' + String(h.getHours()).padStart(2, '0') + String(h.getMinutes()).padStart(2, '0') + '.xlsx'); XLSX.writeFile(wb, arq); }
  return { tot, resumo, arq };
}

// ---- Assiduidade (3 dias) e permanência nos times (2+ dias; mais de 1 falta sai): escalação da convocação (E-commerce + DISTR) x relatórios do RH em C:/Leitura de Arquivos
// 27/11 = só a lista de faltas (faltas2711.csv); 28 e 29/11 = presentes (presencas_DDMM.csv): vale ter ENTRADA (sem saída = esqueceu de bater).
// Nome casado por grafia aproximada (1–2 letras, abreviação, partícula), exigindo 1º e último nome iguais. Sem nome no RH = faltou 28 e 29 (fica fora).
// Gestão de Estoque (turno ADM) entra só na apresentação do 1º turno.
function presenca() {
  const LEIT = 'C:/Leitura de Arquivos/';
  const L = fs.readFileSync(ORIGEM, 'utf8').split('\n');
  const pega = t => JSON.parse(L.find(x => x.startsWith(t)).slice(t.length).replace(/;\s*$/, ''));
  const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f\uFFFD]/g, '').toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim();
  const lat = p => fs.readFileSync(LEIT + p, 'latin1');
  const pres = {};
  ['2811', '2911'].forEach(d => {
    pres[d] = new Map();
    lat('presencas_' + d + '.csv').split(/\r?\n/).forEach(l => {
      const c = l.split(';').map(x => x.replace(/^"|"$/g, '').trim()); const m = /^\d+-(.+)$/.exec(c[3] || ''); if (!m) return;
      const k = norm(m[1]); pres[d].set(k, pres[d].get(k) || !!(c[4] || c[6] || c[8] || c[10]));
    });
  });
  const faltas = new Set();
  lat('faltas2711.csv').split(/\r?\n/).forEach(l => { const c = l.split(';'); if (/^\d+$/.test((c[0] || '').trim())) faltas.add(norm(c[1])); });
  const UNIV = new Set([...pres['2811'].keys(), ...pres['2911'].keys(), ...faltas]);
  const PART = ['DE', 'DA', 'DO', 'DOS', 'DAS', 'E'];
  const lev = (a, b) => { const d = Array.from({ length: a.length + 1 }, (_, i) => [i]); for (let j = 1; j <= b.length; j++) d[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; };
  const tk = s => s.split(' ').filter(x => !PART.includes(x));
  const igual = (a, b) => a === b || (a.length === 1 && b[0] === a) || (b.length === 1 && a[0] === b) || (Math.min(a.length, b.length) >= 4 && lev(a, b) <= (Math.min(a.length, b.length) >= 7 ? 2 : 1));
  const FIXO = { 'JOYCEANE JACINTO': 'JOYCEANE JACINTO DA SILVA', 'MARIA DO ROSARIO': 'MARIA DO ROSARIO PEREIRA AZEVEDO SANTOS' };
  function canon(n) {
    const k = norm(n); if (FIXO[k]) return FIXO[k]; if (UNIV.has(k)) return k;
    const w = tk(k); let best = [];
    UNIV.forEach(x => { const y = tk(x); if (!igual(w[0], y[0]) || !igual(w[w.length - 1], y[y.length - 1])) return; const s = w.filter(p => y.some(q => igual(p, q))).length; if (s >= 2 && s >= w.length - 1 && s >= Math.ceil(y.length * 0.5)) best.push({ x, s }); });
    best.sort((a, b) => b.s - a.s); best = best.filter(b => b.s === best[0].s);
    return best.length === 1 ? best[0].x : null;
  }
  const nomes = T => { const s = new Set(); (function c(o) { if (Array.isArray(o)) o.forEach(c); else if (o && typeof o === 'object') { if (typeof o.n === 'string' && o.n) s.add(o.n); Object.values(o).forEach(v => typeof v === 'object' && c(v)); } })(T); return [...s]; };
  const res = {}, linhas = [['Fonte', 'Turno', 'Time', 'Nome na escalação', 'Nome no RH', 'Presença 100%', 'Motivo']], semRH = [];
  // 30/11 (regra final): brinde por assiduidade = presente nos 3 dias. Times campeões = quem veio 2 ou mais dias;
  // mais de 1 falta sai dos times na apresentação (inclusive da convocação dos campeões).
  let tot = 0, ok = 0; const fora = {}, assid = {}, dias = {};
  linhas[0] = ['Fonte', 'Turno', 'Time', 'Nome na escalação', 'Nome no RH', 'Dias presentes (de 3)', 'Brinde por assiduidade (3 dias)', 'Fica no time (2+ dias)', 'Faltas'];
  [['E', pega('var DATA=')], ['D', pega('var DATA_DISTR=')]].forEach(([f, arr]) => arr.forEach(T => nomes(T).forEach(n => {
    const k = canon(n), mot = [];
    // não consta em nenhum arquivo = veio na sexta e faltou sábado e domingo (confirmado pelo Nicolas 30/11)
    const pd = [true, true, true];   // presença por dia: 27, 28, 29
    if (!k) { mot.push('não consta 28/11', 'não consta 29/11'); semRH.push(n); pd[1] = pd[2] = false; }
    else {
      if (faltas.has(k)) { mot.push('falta 27/11'); pd[0] = false; }
      ['2811', '2911'].forEach((d, i) => { const dd = d.slice(0, 2) + '/11'; if (!pres[d].has(k)) { mot.push('não consta ' + dd); pd[i + 1] = false; } else if (!pres[d].get(k)) { mot.push('sem entrada ' + dd); pd[i + 1] = false; } });
    }
    const key = f + '|' + T.turno + '|' + T.cor, ganha = mot.length <= 1;
    (dias[key] = dias[key] || {})[n] = pd;
    tot++; if (!ganha) (fora[key] = fora[key] || []).push(n);
    if (!mot.length) { ok++; (assid[key] = assid[key] || []).push(n); }
    linhas.push([f === 'D' ? 'Distribuidora' : 'E-commerce', T.turno === 3 ? 'ADM' : T.turno + 'º', T.cor, n, k || '', String(3 - mot.length), mot.length ? 'Não' : 'Sim', ganha ? 'Sim' : 'Não', mot.join(', ')]);
  })));
  let csv = 'C:/Entrega de Arquivos/Missao_Black_2026_Presenca.csv';
  const txt = '\uFEFF' + linhas.map(l => l.map(v => /[;"\n]/.test(v) ? '"' + String(v).replace(/"/g, '""') + '"' : v).join(';')).join('\r\n');
  // aberta no Excel (EBUSY): grava ao lado com a hora, sem parar a geração da apresentação
  try { fs.writeFileSync(csv, txt); } catch (e) { if (e.code !== 'EBUSY' && e.code !== 'EPERM') throw e; const h = new Date(); csv = csv.replace('.csv', '_' + String(h.getHours()).padStart(2, '0') + String(h.getMinutes()).padStart(2, '0') + '.csv'); fs.writeFileSync(csv, txt); }
  const nFora = Object.values(fora).reduce((s, l) => s + l.length, 0);
  return { res: { ok: assid, fora }, dias, tot, ok, semRH, csv, nFora };
}
