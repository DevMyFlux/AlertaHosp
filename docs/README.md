# Documentação — Monitor de Energia (HCN e HMB)

Sistema que monitora o consumo elétrico por setor dos hospitais **HCN** e **HMB**, detecta consumo acima do esperado,
registra cada alerta com a explicação do porquê e avisa a equipe por WhatsApp.

## Por onde começar

| Se você quer… | Leia |
|---|---|
| Entender o sistema de ponta a ponta | [05 · Arquitetura](05-arquitetura.md) |
| Saber como a detecção decide e por quê | [02 · Motor de alertas](02-motor-de-alertas.md) |
| Rodar, testar, alterar e publicar o código | [08 · Guia de desenvolvimento](08-guia-de-desenvolvimento.md) |
| Operar em produção ou descobrir por que não chegou alerta | [07 · Operação e runbook](07-operacao-e-runbook.md) |
| Integrar ou consultar a API | [06 · Referência da API](06-referencia-da-api.md) |
| Entender o banco e a migração | [03 · PostgreSQL e migração](03-migracao-postgres.md) |
| Ver segurança, QA, performance e pendências | [04 · Segurança, QA e pendências](04-seguranca-qa-e-pendencias.md) |
| Saber como era o sistema antes e o que estava errado | [01 · Discovery e auditoria](01-discovery-e-auditoria.md) |
| Instalar a coleta na máquina do HMB | [maquina-fisica-hmb/README.md](../maquina-fisica-hmb/README.md) |

## Índice

1. [Discovery e auditoria do estado anterior](01-discovery-e-auditoria.md)
2. [Motor de alertas](02-motor-de-alertas.md)
3. [PostgreSQL e migração](03-migracao-postgres.md)
4. [Segurança, QA, performance e pendências](04-seguranca-qa-e-pendencias.md)
5. [Arquitetura](05-arquitetura.md)
6. [Referência da API](06-referencia-da-api.md)
7. [Operação e runbook](07-operacao-e-runbook.md)
8. [Guia de desenvolvimento](08-guia-de-desenvolvimento.md)

`resumo-do-sistema.pdf` é um resumo executivo para leitura rápida (não é gerado a partir destes arquivos).

## Glossário

| Termo | Significado |
|---|---|
| **Setor** | Ponto de medição de energia (quadro, disjuntor, central de HVAC). Cada hospital tem os seus. |
| **Leitura** | Valor do contador acumulado (kWh) de um setor em um instante. O consumo é a diferença entre leituras. |
| **Baseline / esperado** | Mediana histórica do setor na mesma faixa operacional e tipo de dia (últimos 28 dias). |
| **Faixa operacional** | Janela do dia (madrugada, troca de turno, almoço…) com consumo típico próprio. |
| **Severidade** | `atenção` < `alto` < `crítico`. Só **alto** e acima geram WhatsApp por padrão. |
| **Quality gate** | Filtro que descarta leitura ruim em vez de transformá-la em zero ou em consumo gigante. |
| **Evento de fonte** | Reinício/queda do sistema de coleta que afeta vários setores ao mesmo tempo; as leituras seguintes ficam em quarentena. |
| **Ciclo** | Uma execução de `/api/cron-check` para uma unidade (a cada 15 min). |
| **Modo sombra** | `SHADOW_MODE=true`: avalia e grava tudo, mas não envia mensagem. |
| **WABA** | Conta do WhatsApp Business na Meta; é dela o *namespace* dos templates. |
| **Template** | Mensagem pré-aprovada pela Meta, com 9 variáveis preenchidas pelo sistema. |
