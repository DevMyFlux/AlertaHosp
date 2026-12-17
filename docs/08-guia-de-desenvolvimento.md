# Guia de desenvolvimento

Como rodar, testar, alterar e publicar o projeto.

## Pré-requisitos
Node.js (LTS recente; o projeto não fixa versão em `engines`) e npm. Não é preciso ter PostgreSQL instalado: o modo local usa PGlite (PostgreSQL em WASM).

## Primeiros passos
```bash
npm install
npm run dev:seed    # cria o banco local (PGlite) e carrega os dados reais do snapshot
npm run dev:demo    # painel com o relógio fixado logo após a última leitura -> http://localhost:3000
```
O banco local fica em `%LOCALAPPDATA%/alertas-energia-dev/`, **fora da pasta do projeto** de propósito: o OneDrive trava os arquivos do banco.

Para trabalhar contra um PostgreSQL real, crie `.env.local` (não versionado) a partir de `.env.example`, preencha `DATABASE_URL` e rode `npm run dev`.
`server.ts` carrega `.env.local` e depois `.env`.

## Comandos

| Comando | O que faz |
|---|---|
| `npm run dev` | API + painel com HMR. Sem `DATABASE_URL`, usa o banco local |
| `npm run dev:seed` / `dev:demo` | banco local com dados reais / painel com relógio fixo |
| `npm test` | suíte completa (`node:test`, ~1 min) |
| `npm run lint` | `tsc --noEmit` (strict) |
| `npm run build` | `vite build` + bundle do servidor em `dist/server.cjs` |
| `npm start` | serve o build (API + `dist/`) |
| `npm run db:migrate` | aplica migrations e o seed no banco de `DATABASE_URL` (idempotente) |
| `npm run history:load -- --unit HCN --csv … --legacy …` | importa telemetria e alertas da V1, com reconciliação |
| `npm run replay -- HMB <csv> 14` | backtest: quantas mensagens o motor mandaria nos últimos 14 dias |
| `npm run recall -- HMB <csv>` | o motor ainda enxerga problemas reais? (anomalias injetadas) |
| `npm run sensitivity -- HMB <csv> [faixa]` | quanto acima do esperado vira cada nível, por setor (faixa padrão: `tarde`) |

## Mapa do código

```
core/
  time.ts                 fuso, dia útil/fim de semana, minutos
  stats.ts                mediana, MAD, percentis
  units.ts, unitMeta.ts   registro de unidades e setores (fonte de verdade)
  telemetry/parse.ts      linhas da planilha -> amostras
  telemetry/normalize.ts  contador acumulado -> kWh, quality gate, reinício da fonte
  alerts/
    windows.ts            faixas operacionais
    baseline.ts           esperado por setor x faixa x tipo de dia
    detector.ts           limites por nível e avaliação de cada leitura
    lifecycle.ts          abrir, escalar, recuperar, reabrir
    policy.ts             o que vira mensagem (cooldown, resumo, teto)
    messages.ts           variáveis do WhatsApp e texto do SMS
    causes.ts, explain.ts causa provável e explicação da decisão
    rules.ts, types.ts    regras padrão e tipos
  report/model.ts         modelo dos relatórios (valida unidade por seção)
backend/
  app.ts, bootstrap.ts, context.ts   montagem e injeção de dependências
  http/                   erros, validação, segurança (sessão, bearer, limites)
  routes/                 system, cycle, dashboard, reports, admin (+ webhooks)
  services/               cycle (orquestra o ciclo), queries (painel), reportRender (PDF/XLSX)
  infra/                  db, env, logger, ports, sheetSource, vonage, repos/*
db/                       migrations/*.sql, migrate.ts, seed.ts
src/                      pages/ (Visão geral, Setores, Alertas, Configurações), components/, charts/, lib/
```

Regra de dependência: `core/` não importa nada de `backend/` nem de `src/`. O painel importa de `core/` apenas `unitMeta` e tipos
(para a unidade e a cor serem as mesmas no painel, no PDF e no Excel).

## Receitas

### Adicionar ou alterar um setor
1. Edite o setor em `core/units.ts` (`code`, `sourceColumn` = nome da coluna na planilha, `name`, `kind`, `monitored`, `relatedHvac` opcional).
2. Rode `npm run db:migrate` para o seed gravar o setor no banco.
3. Para setor **do HMB**, a coluna precisa existir também no `alerta_hmb.py` e na aba `Telemetria`.

### Adicionar uma nova unidade (hospital)
1. Inclua o código em `core/unitMeta.ts` (`UNIT_CODES`, `UNIT_META` com a cor) e a `UnitDef` em `core/units.ts` (intervalo, planilha, setores).
2. Em `backend/infra/env.ts`: template e política de SMS em `UNIT_TEMPLATES`. As variáveis seguem o padrão `NOME_<CODIGO>`.
3. Faixas operacionais e regras da unidade: seed em `db/seed.ts` (ou linhas em `operational_windows` / `alert_rules`).
4. Crie o gatilho do Apps Script e o remetente/template de WhatsApp aprovado. Ajuste os testes que enumeram as unidades.

### Mudar uma regra de alerta
Não edite o fluxo do código: as regras são dados.
1. Teste com evidência: `RULES_JSON='{"levels":{"alto":{"z":4}}}' npm run replay -- HCN <csv>` e depois `npm run recall`.
2. Grave uma **nova linha** em `alert_rules` com `version` nova (a anterior fica desativada); o próximo ciclo já usa a nova.

### Criar uma migration
Novo arquivo `db/migrations/000N_nome.sql`. **Nunca edite uma migration já aplicada**: o executor guarda o checksum e recusa continuar.

### Mudar o template do WhatsApp
A ordem das 9 variáveis em `core/alerts/messages.ts` (`buildWhatsAppParams`) precisa bater com o template aprovado na Meta. Mudou a ordem ou
a quantidade = novo template aprovado primeiro, código depois.

## Testes

Suíte única (`npm test`), com PostgreSQL real em memória (PGlite). Principais arquivos:

| Arquivo | Cobre |
|---|---|
| `normalize.test.ts` | quality gate, reset de contador, lacunas, reinício da fonte |
| `detector.test.ts`, `lifecycle.test.ts`, `policy.test.ts` | níveis, abrir/escalar/recuperar, cooldown e resumo |
| `cycle.test.ts` | ciclo ponta a ponta, falha de envio, várias unidades, fonte parada |
| `db.test.ts` | integridade (FK composta, alerta aberto único) |
| `api.test.ts`, `infra.test.ts` | rotas, autenticação, planilha, Vonage |
| `report.test.ts` | PDF/Excel e separação HCN × HMB |
| `real-data.test.ts` | telemetria real do HCN com o reinício de 24/09 (`tests/fixtures`) |

`tests/sim.ts` e `tests/helpers.ts` geram telemetria sintética e montam o ambiente de teste. Toda correção de bug deve começar por um teste que falha.

## Publicar
1. `npm run lint` e `npm test` verdes.
2. Commit na branch; push na `main` dispara o Cloud Build, que publica no Cloud Run.
3. **Antes de publicar** uma mudança de schema: `npm run db:migrate` contra o banco de produção.
4. Variáveis novas: cadastre no Cloud Run (Variáveis e segredos) e publique uma nova revisão (ver [07-operacao-e-runbook.md](07-operacao-e-runbook.md)).

Atenção ao identidade do Git: os commits deste projeto devem usar o e-mail do dev da MyFlux, não o do GitHub pessoal, para o deploy não ser bloqueado.

## Convenções
- Textos de interface, mensagens e documentação em português do Brasil; código e nomes em inglês.
- Importes relativos com extensão `.js` no `backend/` e `core/` (necessário para o bundle serverless).
- Datas: sempre `timestamptz` no banco e conversão explícita para `America/Sao_Paulo` na exibição.
- Logs estruturados (`log.info('evento.nome', {...})`), sem segredo e sem telefone completo.
