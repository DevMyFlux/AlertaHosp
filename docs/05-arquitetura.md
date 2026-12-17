# Arquitetura

Visão do sistema de ponta a ponta: de onde vêm os dados, o que cada camada faz e como HCN e HMB ficam separados.
Para o detalhe do algoritmo de alertas, veja [02-motor-de-alertas.md](02-motor-de-alertas.md); para o banco, [03-migracao-postgres.md](03-migracao-postgres.md).

## Fluxo de dados

```
SQL Server do hospital ──► API local (Python, FastAPI) ──► enviar_sheets (Python, a cada 15 min)
                                                                  │
                                                                  ▼
                                                  Planilha Google, aba "Telemetria"
                                                                  │
          Apps Script (Trigger.gs, gatilho de 15 min) ──► GET /api/cron-check?hospital=HCN|HMB
                                                                  │
                                       ┌──────────────────────────┴───────────────────────┐
                                       │ ciclo (backend/services/cycle.ts)                │
                                       │ lê a planilha → normaliza → avalia → alerta →    │
                                       │ política de envio → WhatsApp (Vonage)            │
                                       └──────────────────────────┬───────────────────────┘
                                                                  ▼
                                   PostgreSQL ◄── API Express (Cloud Run) ◄── painel React
```

A cadeia física (Python na máquina do hospital → planilha) **não foi alterada** pela atualização. O que mudou é tudo
depois da planilha: o estado e o histórico dos alertas agora vivem no PostgreSQL, e a detecção é feita pelo backend.
O Apps Script só dispara o ciclo.

## Camadas e pastas

| Camada | Pasta | Regra de dependência |
|---|---|---|
| Domínio puro | `core/` | Sem rede, sem banco, sem relógio global. Recebe dados e devolve decisões. É onde estão as regras testadas. |
| Backend | `backend/` | Express. `routes/` (HTTP fino) → `services/` (regras de negócio, orquestração) → `infra/` (PostgreSQL, planilha, Vonage, logs). Importa `core/`. |
| Banco | `db/` | Migrations SQL imutáveis (com checksum), executor e seed. |
| Painel | `src/` | React 19 + Tailwind 4 + Recharts. Só fala com `/api`; não conhece segredo nem o banco. |
| Entrada em produção | `server.ts` | Servidor Express (`npm start` → `dist/server.cjs`) no Cloud Run: monta `createApp(buildDeps())`, serve `dist/` e escuta em `PORT`. |
| Entrada legada | `api/index.ts` | Função da Vercel. Não é usada no Cloud Run; permanece só como resto do estado anterior. |
| Desenvolvimento | `server.ts` | O mesmo servidor, com Vite e HMR (`npm run dev`). Sem `DATABASE_URL`, usa PostgreSQL local em WASM (PGlite). |
| Ferramentas | `scripts/` | Carga de histórico, migração, backtest (`replay`), recall, sensibilidade, demo. |
| Testes | `tests/` | `node:test`, PostgreSQL real em memória e telemetria real do HCN (`tests/fixtures`). |
| Hospital | `maquina-fisica-hmb/` | Ingestão do HMB (Python). O equivalente do HCN roda em outra máquina e **não está neste repositório**. |
| Agendador | `apps-script/Trigger.gs` | Só chama `/api/cron-check`. Segredo nas Propriedades do script. |

### Por que `backend/` e não `api/`
Herança da hospedagem anterior: a Vercel cria uma função serverless por arquivo dentro de `api/` (o plano Hobby limita a 12). Por isso o código
do servidor fica em `backend/` e `api/` tem só `index.ts`. No Cloud Run isso não importa; a separação continua útil para manter `routes → services → infra` isolados.

### Injeção de dependências
`backend/bootstrap.ts` (`buildDeps`) monta `env`, `db`, `source` (planilha), `notifier` (Vonage), `log` e `now`.
`createApp(deps)` não lê variável de ambiente. Por isso os testes trocam banco, fonte, notificador e relógio por versões falsas
sem tocar em produção. As portas (interfaces) ficam em `backend/infra/ports.ts`.

## Como HCN e HMB ficam separados

| Onde | Mecanismo |
|---|---|
| Código | Registro único em `core/units.ts` (`UnitDef`: setores, intervalo esperado, URL da planilha, fuso). Unidade desconhecida é **HTTP 400**, nunca cai em outro hospital. |
| API | Toda rota do painel tem a unidade na URL (`/api/units/:unit/...`). Não existe endpoint que devolva os dois misturados. O relatório com as duas unidades vira duas seções independentes. |
| Painel | A unidade faz parte do endereço (`#/HCN/alertas`), e trocar de hospital remonta a página inteira. |
| Banco | Toda tabela com setor carrega `unit_id` e usa FK composta `(sector_id, unit_id) → sectors(id, unit_id)`. O PostgreSQL recusa gravar dado de um hospital em setor de outro. |
| Segredos | Variáveis por unidade: HCN sem sufixo, HMB com `_HMB` (cron, ingestão, destinatários, remetente, namespace). |
| WhatsApp | Cada hospital usa seu próprio número remetente e seu próprio template aprovado na Meta. |

| | HCN | HMB |
|---|---|---|
| Intervalo esperado entre leituras | 15 min | 10 min |
| Setores | 21 (13 de consumo + 8 de HVAC) | 19 colunas, 18 monitoradas (`ME_ENEL_hmb` é gravada, nunca alerta) |
| Template WhatsApp | `alerta_consumo_inteligente_v1` | `alerta_consumo_inteligente_hmb_v1` |
| SMS se o WhatsApp falhar | sim | **não** (só WhatsApp) |
| Cor no painel/relatórios | `accent` em `core/unitMeta.ts` | idem |

## Ciclo de alertas (resumo)

Detalhes e justificativas em [02-motor-de-alertas.md](02-motor-de-alertas.md). Em ordem, `runCycle` faz:

1. Trava o ciclo da unidade (advisory lock): dois gatilhos sobrepostos não duplicam alerta. A segunda chamada responde `skipped: locked`.
2. Busca as 300 linhas mais recentes da planilha (endpoint `gviz`; cai para o CSV completo se falhar).
3. Grava as leituras de forma idempotente (`readings`, chave `(setor, instante)`).
4. Normaliza com quality gate (contador acumulado → kWh por intervalo; reset, glitch, lacuna e reinício da fonte tratados).
5. Avalia **só as leituras novas**, em ordem (cursor `last_evaluated_ts`): detector → ciclo de vida do alerta.
6. Aplica a política de notificação (severidade mínima, piso econômico, cooldown, resumo único por ciclo, teto por hora).
7. Grava estado e fila na mesma transação; **depois** do commit envia as mensagens. Falha de envio devolve o aviso para a fila lógica.

Sem `DATABASE_URL` o ciclo responde 503 e os alertas automáticos param — é a primeira coisa a conferir em caso de silêncio.

## Modo sombra
Com `SHADOW_MODE=true` o motor avalia e grava alertas e notificações (marcadas `suppressed`/`shadow_mode`), mas **não envia**
mensagens. Serve para comparar com o motor antigo durante a virada.

## Decisões que valem lembrar
- **Nunca converter dado ruim em zero.** Valor ausente, ilegível, negativo ou com `Quality ≠ 192` é `invalid` e não abre nem fecha alerta.
- **Uma mensagem por unidade por ciclo.** Vários setores viram um resumo; o crítico nunca é retido pelo teto.
- **Tudo que é regra fica em tabela versionada** (`alert_rules`, `operational_windows`), não no fluxo do código.
- **Fuso explícito.** Timestamps são interpretados em `America/Sao_Paulo` por cálculo, independente do fuso do servidor.
- **Custos são estimativas.** Tarifa padrão de R$ 0,75/kWh (`units.tariff_brl_per_kwh`) até informarem a do contrato.
