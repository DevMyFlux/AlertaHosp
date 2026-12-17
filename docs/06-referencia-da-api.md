# Referência da API

Base: `/api`. Respostas em JSON, exceto os relatórios (PDF/XLSX). Erros têm o formato
`{ "error": { "code": "...", "message": "..." } }`; erros 500 não expõem detalhes internos (só um `requestId` para achar no log).

`:unit` é sempre `HCN` ou `HMB` (maiúsculas). Qualquer outro valor devolve **400**.

## Autenticação

| Tipo | Como | Onde vale |
|---|---|---|
| Painel (leitura) | Cookie de sessão `HttpOnly; SameSite=Strict; Secure`, obtido em `POST /api/auth/login`. Exigido **somente** quando `APP_ACCESS_PASSWORD` está definida. | `/api/units/*`, `/api/reports/*` |
| Administrativa | Mesma sessão, mas **exige** `APP_ACCESS_PASSWORD` definida. | `POST /api/units/:unit/notifications/test` |
| Máquina | `Authorization: Bearer <segredo>`; comparação em tempo constante. Segredo por unidade. `?secret=` na URL é recusado (401). | `/api/cron-check` (`CRON_SECRET[_HMB]`), `/api/ingest/:unit` (`INGEST_KEY[_HMB]`) |
| Webhook Vonage | JWT HS256 em `Authorization`, validado com `VONAGE_SIGNATURE_SECRET` (se definido). | `/api/webhooks/*` |

> Em produção defina `APP_ACCESS_PASSWORD`. Sem ela o painel é aberto e o teste de mensagem fica indisponível.

## Sistema

### `GET /api/health`
Público. Status do serviço, sem segredo nem destinatário.

```json
{
  "status": "ok",
  "version": "4f121d7",
  "database": "ok",
  "authRequired": true,
  "shadowMode": false,
  "units": [{ "code": "HMB", "lastReadingTs": "...", "ageMinutes": 7, "sourceStatus": "online",
              "lastCycleAt": "...", "lastCycleStatus": "ok", "notificationsConfigured": true }],
  "expectedUnits": ["HCN", "HMB"]
}
```
`503` com `database: "error"` ou `"not_configured"` quando o banco não responde. Use como monitor externo.

### `GET /api/auth/me`
`{ "authRequired": boolean, "authenticated": boolean }`.

### `POST /api/auth/login`
Corpo `{ "password": "..." }`. `200` define o cookie; `401` senha incorreta; `404` se o login está desabilitado.
Limite de 10 falhas por 15 min por IP (só falhas contam).

### `POST /api/auth/logout`
Apaga o cookie.

## Ciclo e ingestão (máquina → servidor)

### `GET|POST /api/cron-check?hospital=HCN|HMB`
Roda um ciclo da unidade. `hospital` aceita também os apelidos legados `atual`/`default`/vazio (= HCN); `unit=` é equivalente.
Header `Authorization: Bearer <CRON_SECRET[_HMB]>`.

Resposta `200`: `{ ok, hospital, status, ingest, normalize, evaluation, notifications, source, durationMs }`
(`status`: `ok` | `skipped` | `error`; `skipped` traz `locked` ou `no_new_data`). `502` se o ciclo falhou.

| Código | Causa |
|---|---|
| 401 | segredo ausente/errado, ou segredo da outra unidade |
| 400 | `hospital` desconhecido |
| 503 | `DATABASE_URL` não configurada |
| 502 | falha ao ler a planilha ou erro interno do ciclo |

### `POST /api/ingest/:unit`
Envia leituras direto da máquina do hospital, sem passar pela planilha (mesma normalização e mesmo motor).
Header `Authorization: Bearer <INGEST_KEY[_HMB]>`. Corpo `{ "rows": [ { ...mesmas colunas da planilha... } ] }`, de 1 a 5.000 linhas, até 4 MB.

## Painel (somente leitura)

| Rota | Parâmetros | Devolve |
|---|---|---|
| `GET /api/units` | — | unidades, cor, intervalo, fuso e setores |
| `GET /api/units/:unit/overview` | `days` (1–90, padrão 7) | indicadores, consumo e custo estimado, saúde da fonte |
| `GET /api/units/:unit/sectors` | — | situação atual de cada setor |
| `GET /api/units/:unit/sectors/:code/series` | `from`/`to` (máx. 14 dias) ou `hours` (1–336, padrão 48) | pontos de consumo, esperado e limites do setor |
| `GET /api/units/:unit/alerts` | `status` (`open`\|`recovered`), `severity`, `sector`, `from`, `to`, `includeSuspect`, `limit` (1–200), `offset` | lista paginada |
| `GET /api/units/:unit/alerts/:id` | — | alerta + linha do tempo + explicação de cada decisão. Um id de outra unidade devolve 404. |
| `GET /api/units/:unit/notifications` | `limit` (1–200, padrão 30) | mensagens enviadas, falhas e suprimidas, com o motivo |
| `GET /api/units/:unit/config` | — | tarifa, faixas operacionais, regras, política e se a notificação está configurada |

Alertas marcados `suspect` (artefatos do reinício de 24/09) ficam fora de listas e totais, a menos que `includeSuspect=true`.

## Relatórios

### `GET /api/reports/alerts`
| Parâmetro | Valores |
|---|---|
| `unit` | obrigatório: `HCN`, `HMB` ou `HCN,HMB` (duas seções independentes) |
| `from`, `to` | `AAAA-MM-DD` ou ISO. Padrão: últimos 30 dias. Máximo 400 dias; `to` com data pura inclui o dia inteiro. |
| `format` | `xlsx` (padrão) ou `pdf` |
| `inline` | `1` abre no navegador em vez de baixar |

Recusa com erro o relatório se detectar linha de uma unidade na seção de outra (`ReportIntegrityError`). Máximo de 20.000 alertas por relatório.

## Administração

### `POST /api/units/:unit/notifications/test`
Envia uma mensagem de teste aos destinatários da unidade. **Custa dinheiro**: exige sessão e `APP_ACCESS_PASSWORD`,
limite de 5 chamadas por 10 min, grava em `notifications` e em `audit_log`.
`200` ok · `409 notify_not_configured` (diz o que falta) · `502` falha no envio (traz o erro por destinatário em `results`).

## Webhooks da Vonage

| Rota | O que faz |
|---|---|
| `POST /api/webhooks/vonage-status` | A Vonage aceita o envio na hora e só informa a rejeição real da Meta depois. Status `rejected`/`failed`/`undeliverable` marca a notificação como `failed`, e o aviso volta para a fila do ciclo seguinte. Limite de 300/min. |
| `POST /api/webhooks/vonage-inbound` | Responde 200 sem registrar conteúdo (mensagens recebidas não são usadas). |

Configure a URL de status no aplicativo da Vonage: `https://<seu-dominio>/api/webhooks/vonage-status`.

## Mensagem de WhatsApp (template de 9 variáveis)

Montada em `core/alerts/messages.ts` (`buildWhatsAppParams`). A ordem das variáveis precisa bater com o template aprovado na Meta.

| # | Conteúdo | Exemplo |
|---|---|---|
| 1 | Dia e hora da leitura | `<dia da semana>, 29/09 às 17:40` |
| 2 | Unidade e setor (+ quantos outros setores no resumo) | `HMB - COZINHA (+2 setores)` |
| 3 | Percentual acima do esperado | `+38%` |
| 4 | Excedente acumulado | `33,3 kWh` |
| 5 | Custo estimado | `R$ 25,00` |
| 6 | Projeção mensal se o padrão persistir | `R$ 740,00` |
| 7 | Ocorrências nos últimos 30 dias | texto curto |
| 8 | Causa provável (e outros setores) | texto |
| 9 | Ação recomendada | texto |

Parâmetros não podem ter quebra de linha nem espaços repetidos (a Meta rejeita); a função `oneLine` garante isso.
Se o template específico da unidade falhar, o `VonageNotifier` tenta o template genérico; se também falhar e a unidade tiver
`smsFallback`, manda SMS.
