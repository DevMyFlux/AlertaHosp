# Operação e runbook

Guia para quem mantém o sistema no ar: variáveis, o que configurar em cada serviço, como checar a saúde e o que fazer quando algo para.

## 1. Onde cada coisa roda

| Peça | Onde | Quem mexe |
|---|---|---|
| Painel + API | Google Cloud Run (publica por **push na `main`**, via gatilho do Cloud Build) | desenvolvimento |
| Banco | PostgreSQL (`DATABASE_URL`) | desenvolvimento |
| Gatilho de 15 min | Apps Script (`apps-script/Trigger.gs`), um por hospital | desenvolvimento |
| Coleta HCN | Máquina `SERVIDOR`: `alerta.py` + `enviar_sheets.py`, tarefa `\CZGM_SyncEnergia` a cada 15 min (**fora deste repositório**) | TI do hospital |
| Coleta HMB | Máquina `BRASILIANA`, pasta `C:\AlertaHosp-HMB\` (código em `maquina-fisica-hmb/`) | TI do hospital |
| WhatsApp | Vonage Messages API + WABA na Meta | quem administra a conta Vonage/Meta |

## 2. Variáveis de ambiente (Cloud Run)

Modelo comentado em `.env.example`. Regra: **HCN sem sufixo, HMB com `_HMB`**. Variáveis e segredos ficam no serviço do Cloud Run (aba *Variáveis e segredos*; prefira o Secret Manager para credenciais). Depois de alterar uma variável é preciso publicar uma **nova revisão**.

| Variável | Obrigatória | Para quê |
|---|---|---|
| `DATABASE_URL` | sim | Conexão PostgreSQL. Sem ela o ciclo e o painel respondem 503. |
| `DATABASE_SSL` | não | `default` \| `require` \| `no-verify` (certificado autoassinado) \| `disable` |
| `APP_ACCESS_PASSWORD` | recomendada | Senha da equipe; habilita login e o teste de mensagem. |
| `SESSION_SECRET` | não | Assina o cookie de sessão (sem ela, deriva da senha). |
| `CRON_SECRET` / `CRON_SECRET_HMB` | sim | Segredo do `Authorization: Bearer` do gatilho. Um por hospital. |
| `INGEST_KEY` / `INGEST_KEY_HMB` | não | Só se usar `POST /api/ingest`. |
| `VONAGE_API_KEY`, `VONAGE_API_SECRET`, `VONAGE_APPLICATION_ID`, `VONAGE_PRIVATE_KEY` | sim | Credenciais Vonage (a chave privada aceita `\n` literal). |
| `VONAGE_SIGNATURE_SECRET` | não | Valida os webhooks de status. |
| `ALERT_PHONE_NUMBERS` / `_HMB` | sim | Destinatários: DDI+DDD+número, sem `+`, **separados por vírgula**. |
| `ALERT_WHATSAPP_FROM` / `_HMB` | sim | Número remetente do WhatsApp (HCN tem padrão embutido). |
| `VONAGE_WHATSAPP_TEMPLATE_NAMESPACE` / `_HMB` | sim | Namespace da **WABA** onde o template está aprovado (HCN tem padrão embutido). |
| `ALERT_TEST_PHONE` | não | Se definido, a mensagem de teste vai só para este(s) número(s). |
| `SHADOW_MODE` | não | `true` = avalia e grava, mas não envia. |

Valores atuais conhecidos (não são segredo): remetente do HMB `5511917579162`; template do HMB `alerta_consumo_inteligente_hmb_v1`;
template do HCN `alerta_consumo_inteligente_v1`.

### Armadilhas conhecidas nas variáveis
- **Valor só com espaço**: no console do Google Cloud parece vazio, mas o código o trata como preenchido e a Vonage rejeita com *"from parameter is invalid"*.
  Se `ALERT_WHATSAPP_FROM_HMB` ou similar der erro de remetente, apague e redigite o valor.
- **Telefones separados por espaço** funcionam (o parser aceita vírgula, ponto e vírgula ou espaço), mas padronize em vírgula.
- **Namespace ≠ nome do template.** O namespace é um identificador da WABA (algo como `9295ef6e_6669_4d70_a516_11006e616437`);
  o nome do template é outra coisa. Para achar o namespace: Graph API Explorer → `GET /{waba-id}` → campo `message_template_namespace`.
- Alterou variável e nada mudou? Falta publicar uma **nova revisão** do Cloud Run (ou a revisão nova não está recebendo 100% do tráfego).

## 3. Apps Script (gatilho)

Instalação por hospital, em `apps-script/Trigger.gs`:
1. Extensões → Apps Script → cole o arquivo.
2. Propriedades do script:
   - `CRON_CHECK_URL` = `https://<dominio>/api/cron-check` (HCN) ou `https://<dominio>/api/cron-check?hospital=HMB` (HMB)
   - `CRON_SECRET` = o mesmo valor de `CRON_SECRET` (HCN) / `CRON_SECRET_HMB` (HMB) no Cloud Run
3. Gatilhos → função `pingCronCheck` → baseado em tempo → a cada 15 minutos.

Pontos de atenção:
- A execução aparece como "Concluído" mesmo com erro HTTP em versões antigas; a versão atual lança erro se o status for ≥ 400 e registra `status` e o início da resposta (veja **Execuções → Registros**).
- Para publicar uma nova versão do script, o caminho é *Gerenciar implantações → editar → **Nova versão** → Implantar*. Reimplantar sem "Nova versão" **não** atualiza o código.
- Não rode funções de configuração antigas que gravem placeholders nas Propriedades: já houve caso de `CRON_SECRET`/`CRON_CHECK_URL` sobrescritos por texto de exemplo, e o resultado é 401 silencioso e nenhum alerta.
- Os scripts antigos (`Code.gs`, `Code_HMB.gs`, aba `EstadoAlertas`) não são mais usados pelo sistema.

## 4. Coleta nos hospitais

### HMB (`maquina-fisica-hmb/`)
Passo a passo completo no [README da pasta](../maquina-fisica-hmb/README.md): Python + libs, usuário somente leitura no SQL Server,
aba `Telemetria` (gid na URL), OAuth do Google, teste manual e tarefa agendada (`AlertaHosp-HMB-Sync.xml`: 15 min, no boot, reinicia em falha).
Arquivos que existem **só na máquina** e nunca vão ao Git: `config.py`, `oauth_credenciais_hmb.json`, `token_hmb.json`.
Logs em `logs\sync_AAAAMMDD.log`. O script tem retry (4 tentativas) e lock de execução única; perder uma janela não perde dado,
porque o ciclo seguinte reenvia tudo que for mais novo que a última linha da planilha.

### HCN
Roda fora deste repositório (`alerta.py` + `enviar_sheets.py` + `rodar_sync.bat`). Se faltar dado do HCN na planilha, o primeiro
suspeito é a tarefa agendada ou um arquivo da pasta que sumiu (já aconteceu: o sync parou de 25 a 29/09 por um arquivo apagado).

## 5. Monitoramento

| Verificação | Como |
|---|---|
| Sistema de pé e dados chegando | `GET /api/health` — `database: ok`; por unidade, `ageMinutes` baixo (< 30) e `sourceStatus: online` |
| Último ciclo | `lastCycleAt` / `lastCycleStatus` no `/api/health`, ou o painel em *Configurações* |
| Notificações | Painel → Configurações: lista enviadas, falhas e suprimidas, com o motivo |
| Logs | JSON no Cloud Logging (serviço do Cloud Run): `cycle.done`, `alert.opened`, `source.event_detected`, `notification.failed`, `notification.template_failed`, `notification.rejected_by_provider` |
| Entrega no WhatsApp | Relatórios da Vonage (Reports API / dashboard) mostram `submitted`/`delivered`/`rejected` por mensagem |

Rodar um ciclo manualmente (use com parcimônia, ver §7):
```bash
curl -H "Authorization: Bearer $CRON_SECRET_HMB" "https://<dominio>/api/cron-check?hospital=HMB"
```

## 6. Diagnóstico: "não chegou alerta"

Siga em ordem; pare no primeiro item que falhar.

1. **Há dado novo?** `/api/health` → `ageMinutes` da unidade. Alto = problema na coleta (§4), não no alerta. Confira a aba `Telemetria` da planilha.
2. **O gatilho está rodando?** Apps Script → Execuções. Sem execuções recentes: gatilho removido/pausado. Com erro: leia o registro (401 = segredo; 5xx = backend).
3. **O ciclo responde?** `cron-check` manual. `401` segredo das Propriedades ≠ variável do Cloud Run. `503` sem `DATABASE_URL`. `502` planilha/ciclo com erro (`ingest.error` em `system_events`).
4. **O motor decidiu alertar?** Se não houve anomalia que passe nos critérios, não há mensagem por desenho: severidade mínima **Alto**, piso econômico de 10 kWh de excesso, cooldown por alerta, teto de 6 mensagens/hora/unidade, leitura com mais de 45 min não notifica. Veja o alerta no painel e a explicação na linha do tempo.
5. **Foi notificado?** Painel → Configurações → Notificações. `suppressed` traz o motivo (`shadow_mode`, `not_configured`...). `failed` traz o erro do provedor.
6. **A Vonage entregou?** Reports API da Vonage. `rejected` com código da Meta: veja o template/remetente.

Erros comuns de envio:

| Sintoma | Causa provável |
|---|---|
| `from parameter is invalid` | `ALERT_WHATSAPP_FROM[_HMB]` em branco/só espaço, ou número não pertence à WABA |
| Código 1020 *Invalid Parameters* | `ALERT_PHONE_NUMBERS` mal formatado, ou namespace/nome do template errado |
| Rejeição assíncrona da Meta | Template não aprovado/pausado, número sem qualidade. Chega pelo webhook e o aviso volta à fila |
| Mensagem chega só com o número, sem nome da empresa | Nome de exibição (*display name*) do número ainda em aprovação na Meta; é apenas visual |
| SMS indesejado no HMB | Não deve ocorrer: HMB tem `smsFallback: false` em `backend/infra/env.ts` |

## 7. Cuidados ao testar em produção
- **Não chame `/api/cron-check` à mão perto do minuto do gatilho automático.** O ciclo tem lock por unidade (a segunda chamada concorrente responde `skipped: locked`), mas duas chamadas em sequência rápida avaliam o mesmo estado e podem gerar duas mensagens para o mesmo evento.
- Mensagens de teste custam dinheiro e vão para os destinatários reais. Prefira `SHADOW_MODE=true` ou o botão de teste do painel (limitado a 5 por 10 min).
- Telefones reais não devem ir para logs, issues ou commits (o sistema só registra mascarados).

## 8. Segredos e rotação
Pendências de segurança (rotacionar `CRON_SECRET`, `CRON_SECRET_HMB`, senha do `sa` do HCN etc.) estão em
[04-seguranca-qa-e-pendencias.md](04-seguranca-qa-e-pendencias.md). Nunca grave valores reais em arquivos versionados, em `.claude/` ou na documentação.

## 9. Voltar atrás
No Cloud Run, direcionar 100% do tráfego para a revisão anterior (ou refazer o deploy do commit anterior) (`v1-final` é a tag do sistema antigo). A planilha e o gatilho continuam como estavam,
e o banco permanece intacto; nada no código apaga dados do PostgreSQL.
