# CLAUDE.md — Produtividade E-commerce · Telão Black Friday · Robô

Regras gerais: `C:\Repositórios\CLAUDE.md` (cópia em `docs/GUIA-NICOLAS.md`).
Resumo: plano + modelo antes de editar, PT-BR, respostas curtas e diretas, aprovado vai direto para `main`.
Documentação detalhada (regras de negócio, histórico de telas, e-mails e Black): ler `@docs/CONTEXTO-COMPLETO.md` ou `@README.md` **somente quando a tarefa exigir**.

## Pastas e Ambiente
- Site: https://vercel.app · Supabase `vehfchdfbukrbcedciiy` (Report: `tawliuofpmfohylqdnix`).
- Entrada de arquivos do Nicolas: `C:\Leitura de Arquivos` · Saídas/entregas geradas: `C:\Entrega de Arquivos`.

## Mapa do Projeto
- `index.html` (~180 KB): Dashboard. **Nunca leia inteiro** (leia por trechos). Só formata; nunca recalcula regra de negócio.
- `ingest.js`: Único lugar com regra de negócio. Lê TSV/XLSX e grava `dashboard_snapshots`.
- `regras-black.js`: Única fonte de metas, turnos, grupos e pontuação da Missão Black (27–29/11).
- `tv.html`: Telão 75" (`?modo=operacao`, `?modo=diretoria`, default = Black com Corrida Maluca).
- `robo/`: `robo.js` + `baixar.js` (6 abas WMS + 3 abas `black` a cada 10 min) + `enviar-email.js` (canais Teams via Outlook).
- `docs/padrao-vulcabras/`: Padrão visual obrigatório para páginas novas.

## Travas Críticas (Nunca Quebrar)
1. **`.bat` do robô:** Manter estritamente em **ASCII (sem acento)** e quebra de linha **CRLF** (acento quebra `chcp 65001`).
2. **Chrome do robô (porta 9222):** Nunca conectar outro Playwright/CDP na porta 9222 (troca a pasta de download). Testes usam `--porta 9333 --trava baixar-teste.lock`.
3. **Privacidade e LGPD:** Nunca exibir nomes de colaboradores no `tv.html` (risco de assédio). Nunca commitar `.env`, `previa-email.js` (saída), `turnos-wms.json` ou `emails-enviados.json`.
4. **Regressão no `tv.html`:** Qualquer alteração no telão exige testar com `jsdom` garantindo que `?modo=operacao` e o telão principal não quebraram.
5. **Privacidade no Modo Diretoria:** Valores em R$ só podem ser renderizados após validar `perfis_acesso.role = 'admin'`.
