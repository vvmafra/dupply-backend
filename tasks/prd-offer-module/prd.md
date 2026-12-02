# PRD — Offer Module (Ciclo de Vida e Endpoints das Ofertas — MAR-8)

## Problem Statement

A entidade `offers` e suas invariantes de banco/domínio foram criadas na `MAR-7` ([`02-oferta.md`](../../../../thinking/backend/modelos/01-core-operacao/02-oferta.md)), mas ainda não existem casos de uso, rotas HTTP, controle de permissões, idempotência nem sincronização de estado com a tabela `receivables` para operar uma oferta de ponta a ponta.

Este PRD define o comportamento completo da camada de aplicação e API do módulo `offer` para a **`MAR-8`**.

---

## Goals

1. Permitir que o **Admin** crie uma oferta a partir de uma duplicata `confirmed`, informando o **spread da Dupply (`platformSpreadBps`)** e derivando automaticamente o retorno do investidor (`investorReturnBps = totalDiscountBps - platformSpreadBps`).
2. Suportar tanto o **fluxo assíncrono de produção** na Blockchain (`created -> pending_onchain -> open` via worker interno) quanto um **endpoint direto do Admin** (`POST /v1/offers/:id/open`) para abertura imediata em dev/demo.
3. Garantir **visibilidade e privacidade por perfil** (`investor` vê apenas ofertas públicas sem dados identificadores de cedente ou sacado; `seller` vê apenas ofertas das próprias duplicatas; `admin`/`risk_analyst` vê todas).
4. Implementar **encerramento híbrido** (manual ou automático no cutoff `D-x`) com regra de mínimo, entrada do FIDC no gap (*backfill* em centavos exatos incluindo sobra sub-cota) e **cancelamento com rollback automático da duplicata** (`in_offering -> confirmed`).
5. Implementar a **liquidação no vencimento ("Jeito A")** em aritmética inteira (`BigInt`) sem erro de arredondamento, dividindo principal + rendimentos entre Varejo, FIDC e Spread Dupply.
6. Garantir **idempotência explícita**: replays repetidos retornam HTTP `200` com o estado já salvo e explicação clara (`idempotentReplay: true`), enquanto conflitos reais de negócio retornam `409 Conflict`.
7. Preparar a porta transacional `refundOfferInvestments` em `AppDeps` para que a `MAR-9` conecte o estorno real de `offer_investments` sem alterar o fluxo da `MAR-8`.

---

## Out of Scope (Fica para MAR-9 e MAR-10)

| Item | Onde será tratado |
| :--- | :--- |
| Compra de cotas pelo investidor e tabela `offer_investments` | `MAR-9` |
| Estorno efetivo dos saldos dos investidores (implementação concreta da porta `refundOfferInvestments`) | `MAR-9` |
| Substituição dos mocks no frontend (`offer.service.ts`) | `MAR-10` |
| Disparo automático real para nó Soroban Mainnet / KMS | Pós-demo / Infra de Produção |

---

## User Stories e Critérios de Aceite

### 1. Admin cria Oferta informando o Spread da Dupply
- **Regra:** O Admin seleciona uma duplicata em status `confirmed` e informa `quotaPrice`, `minRetailFunding`, `fundingDeadlineAt`, `platformSpreadBps` e opcionalmente `fidcReturnBps` + `idempotencyKey`.
- **Cálculo:** `investorReturnBps = totalDiscountBps - platformSpreadBps`. Se `fidcReturnBps` for omitido, assume `investorReturnBps` (respeitando `0 <= fidcReturnBps <= totalDiscountBps`).
- **Efeito colateral atômico:** Cria a oferta em `created` e transiciona a duplicata `confirmed -> in_offering` na mesma transação.

### 2. Abertura na Blockchain (Assíncrona + Abertura Direta Admin)
- **Fluxo Assíncrono:** Admin chama `submit-onchain` (`created -> pending_onchain`) e o worker/gateway interno chama `POST /v1/internal/offers/:id/confirm-onchain` (`pending_onchain -> open`) gravando `onchainTradeBillId`, `onchainTxHash` e `fundingStartsAt`.
- **Fluxo Direto Admin:** Admin chama `POST /v1/offers/:id/open` informando opcionalmente `onchainTradeBillId`/`onchainTxHash` (ou permitindo geração determinística em ambiente dev/demo), transicionando `created -> pending_onchain -> open` em uma única operação auditável.

### 3. Consulta Segura por Perfil
- **Investidor (`investor`):** Lista/consulta apenas ofertas em `open`, `closing_with_fidc`, `funded` ou `settled`. A resposta **jamais** contém `sellerId`, `payerId`, CNPJ ou razão social das contrapartes (exibe apenas `riskLevel`, `riskScoreSnapshot`, valores, cotas e prazos).
- **Cedente (`seller`):** Lista/consulta apenas ofertas vinculadas às suas duplicatas.
- **Admin / Analista (`admin`, `risk_analyst`):** Acesso completo com filtros opcionais (`status`, `receivableId`).

### 4. Encerramento Híbrido (FIDC no Gap) e Cancelamento com Rollback
- **Abaixo do mínimo (`fundedCents < minRetailFundingCents`):** Oferta vai para `failed`, aciona `refundOfferInvestments` na transação e faz rollback da duplicata (`in_offering -> confirmed`).
- **100% captado (`fundedCents >= targetFundingCents`):** Oferta e duplicata vão para `funded`.
- **Parcial (`minRetailFundingCents <= fundedCents < targetFundingCents`):** Oferta vai para `closing_with_fidc` com `fidcBackfillCents = targetFundingCents - fundedCents` e aguarda `confirm-fidc-backfill` (`closing_with_fidc -> funded`, movendo duplicata `in_offering -> funded`).
- **Cancelamento (`cancel`):** Permitido em `created`, `pending_onchain` ou `open`; move oferta para `failed`, aciona `refundOfferInvestments` e faz rollback da duplicata `in_offering -> confirmed`.

### 5. Liquidação no Vencimento ("Jeito A")
- Rota interna `POST /v1/internal/offers/:id/settle` aceita `outcome: "settled" | "settled_by_coobligation"` para oferta em `funded`.
- Calcula o rateio exato em `BigInt` sobre `faceValueCents` e devolve o detalhamento `{ totalPaidCents, retailPrincipalCents, retailYieldCents, retailTotalCents, fidcPrincipalCents, fidcYieldCents, fidcTotalCents, platformSpreadCents }` cuja soma é sempre idêntica a `faceValueCents`.
- Atualiza oferta para `settled` e duplicata para `settled` ou `settled_by_coobligation`.

### 6. Política de Idempotência
- Requisições repetidas (mesma `idempotencyKey` na criação, mesmo `onchainTradeBillId` no `confirm-onchain`, ou reenvio de `open`/`close`/`cancel`/`confirm-fidc-backfill`/`settle` quando o recurso já atingiu o estado esperado pela mesma operação) retornam `200 OK` com:
  ```json
  {
    "idempotentReplay": true,
    "message": "Explicação clara do estado já salvo",
    "offer": { ... }
  }
  ```
- Conflitos reais (ex.: criar segunda oferta com nova chave para duplicata que já tem oferta ativa, ou `confirm-onchain` com `onchainTradeBillId` divergente) retornam `409 Conflict`.

