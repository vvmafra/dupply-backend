# Tech Spec — Offer Module Lifecycle & Endpoints (MAR-8)

## Overview

Implementa a camada de aplicação, rotas HTTP e regras de liquidação/idempotência do módulo `offer`, conectando a entidade `offers` (`MAR-7`) ao ciclo de vida da duplicata `receivables` (`MAR-6`).

Referência de negócio: [`thinking/00-consenso-de-negocio.md`](../../../../thinking/00-consenso-de-negocio.md) e [`thinking/backend/modelos/01-core-operacao/02-oferta.md`](../../../../thinking/backend/modelos/01-core-operacao/02-oferta.md).

---

## Architecture Overview

```text
HTTP Layer (src/modules/offer/api/)
  ├── offers.ts           (JWT auth + requireRoles)
  └── offer-internal.ts   (x-dupply-api-key)
        │
Application Layer (src/modules/offer/application/)
  ├── commands/
  │     ├── createOfferCommand.ts
  │     ├── submitOfferOnchainCommand.ts
  │     ├── openOfferCommand.ts           (admin direct open: created -> pending_onchain -> open)
  │     ├── confirmOfferOpenCommand.ts    (internal async confirm: pending_onchain -> open)
  │     ├── closeOfferCommand.ts          (failed | funded | closing_with_fidc)
  │     ├── confirmFidcBackfillCommand.ts (closing_with_fidc -> funded)
  │     ├── cancelOfferCommand.ts         (created | pending_onchain | open -> failed + rollback)
  │     └── settleOfferCommand.ts         (funded -> settled + Jeito A distribution)
  ├── queries/
  │     ├── listOffersQuery.ts
  │     └── getOfferQuery.ts
  └── ports/
        └── offerRefundPort.ts            (wired via AppDeps for MAR-9)
        │
Domain Layer (src/modules/offer/domain/)
  ├── economics.ts        (computeOfferStructureFromSpread + calculateSettlementDistribution)
  ├── transitions.ts
  ├── policies.ts         (assertCanViewOffer / privacy projection)
  ├── errors.ts
  └── types.ts
```

---

## 1. Alteração Incremental de Schema (`offers.idempotency_key`)

Para suportar replay idempotente seguro em `POST /v1/offers` mesmo após a oferta avançar para outros estados:
- Adicionar `idempotencyKey: text("idempotency_key")` na tabela `offers` (`schema.ts` e `schema.pg.ts`).
- Índice único parcial: `CREATE UNIQUE INDEX offers_idempotency_key_unique ON offers (idempotency_key) WHERE idempotency_key IS NOT NULL;`
- Gerar migration SQLite `drizzle/0003_*.sql` e DDL PG correspondente em `drizzle/pg/0002_offers_idempotency.sql`.

---

## 2. Regras Econômicas de Criação e Liquidação (`economics.ts`)

### 2.1 Criação a partir de `platformSpreadBps`
O Admin informa `platformSpreadBps` (regra de negócio). O backend deriva:
- `totalDiscountBps = receivable.approvedDiscountBps`
- Valida `Number.isInteger(platformSpreadBps) && platformSpreadBps >= 0 && platformSpreadBps <= totalDiscountBps`
- `investorReturnBps = totalDiscountBps - platformSpreadBps`
- `fidcReturnBps = input.fidcReturnBps ?? investorReturnBps` (validado `0 <= fidcReturnBps <= totalDiscountBps`)
- Executa `computeOfferStructure(...)` gerando `totalQuotas` inteiras para varejo e mantendo `targetFundingCents = receivable.netSellerValueCents`.

### 2.2 Liquidação "Jeito A" em `BigInt` (`calculateSettlementDistribution`)
Dado `faceValueCents`, `targetFundingCents`, `fundedCents` (varejo), `fidcBackfillCents`, `investorReturnBps`, `fidcReturnBps`:
- Para operação liquidada com recebimento de `totalPaidCents = faceValueCents`:
  - `retailPrincipalCents = fundedCents`
  - `fidcPrincipalCents = fidcBackfillCents`
  - `retailYieldCents = Number((BigInt(faceValueCents) * BigInt(fundedCents) * BigInt(investorReturnBps)) / (BigInt(targetFundingCents) * 10000n))`
  - `fidcYieldCents = Number((BigInt(faceValueCents) * BigInt(fidcBackfillCents) * BigInt(fidcReturnBps)) / (BigInt(targetFundingCents) * 10000n))`
  - `retailTotalCents = retailPrincipalCents + retailYieldCents`
  - `fidcTotalCents = fidcPrincipalCents + fidcYieldCents`
  - `platformSpreadCents = faceValueCents - (retailTotalCents + fidcTotalCents)`
- **Invariante garantida:** `retailTotalCents + fidcTotalCents + platformSpreadCents === faceValueCents` com zero centavos perdidos (*dust* absorvido no spread da plataforma).

---

## 3. Contratos HTTP e Regras de Idempotência

### Resposta Padrão de Idempotência (Replay Seguro)
Sempre que uma mutação receber replay de uma operação já concluída com sucesso (ex.: mesma `idempotencyKey`, ou estado alvo já atingido pelo mesmo identificador/ação idempotente):
- **HTTP Status:** `200 OK`
- **Payload:**
```json
{
  "idempotentReplay": true,
  "message": "Oferta já criada anteriormente para esta idempotencyKey; retornando estado atual salvo.",
  "offer": { ... }
}
```
Na primeira execução (não replay), `idempotentReplay: false` (e `201 Created` em `POST /v1/offers`).

---

### Endpoints Públicos/Autenticados (`src/modules/offer/api/offers.ts`)

| Método / Rota | Roles | Body / Params | Comportamento e Erros |
| :--- | :---: | :--- | :--- |
| `POST /v1/offers` | `admin` | `{ receivableId, quotaPrice, minRetailFunding, fundingDeadlineAt, platformSpreadBps, fidcReturnBps?, idempotencyKey? }` | Cria oferta em `created` e move duplicata `confirmed -> in_offering` em transação. Replay por `idempotencyKey` -> `200` com `idempotentReplay: true`. Conflito de outra oferta ativa -> `409 active_offer_already_exists`. Duplicata fora de `confirmed` -> `409 receivable_not_confirmed`. |
| `GET /v1/offers` | `admin`, `risk_analyst`, `seller`, `investor` | Query: `status?`, `receivableId?` | `investor` vê apenas `open`/`closing_with_fidc`/`funded`/`settled` (projeção pública sem `receivableMetaData`, `sellerId`, CNPJ ou nomes). `seller` vê só ofertas das próprias duplicatas. `admin`/`risk_analyst` vê todas. |
| `GET /v1/offers/:id` | `admin`, `risk_analyst`, `seller`, `investor` | `id` | Mesma regra de visibilidade e privacidade (`403` se `seller` de outro cedente ou se `investor` tentar acessar oferta `created`/`pending_onchain`/`failed`). |
| `POST /v1/offers/:id/submit-onchain` | `admin` | `{ tradeBillChainRecordId?, onchainTxHash? }` | `created -> pending_onchain`. Replay se já estiver `pending_onchain` -> `200` com `idempotentReplay: true`. |
| `POST /v1/offers/:id/open` | `admin` | `{ onchainTradeBillId?, onchainTxHash?, tradeBillChainRecordId? }` | Endpoint direto do Admin (para dev/demo ou confirmação síncrona): executa `created -> pending_onchain -> open` (ou `pending_onchain -> open`) gravando `fundingStartsAt` e `onchainTradeBillId` (gerando ID determinístico `OFFER-CHAIN-{offerId}` se omitido). Replay se já `open` -> `200` com `idempotentReplay: true`. |
| `POST /v1/offers/:id/close` | `admin` | `{ reason? }` | Executa `resolveOfferClose`. Se já estiver em `closing_with_fidc`, `funded` ou `failed` -> `200` com `idempotentReplay: true` e explicação. Caso contrário aplica `failed` (+ `refundOfferInvestments` + rollback duplicata `in_offering -> confirmed`), `funded` (+ duplicata `funded`) ou `closing_with_fidc` (gravando `fidcBackfillCents`). |
| `POST /v1/offers/:id/cancel` | `admin` | `{ reason? }` | Cancela oferta em `created`, `pending_onchain` ou `open` -> `failed` (+ `refundOfferInvestments` + rollback duplicata `in_offering -> confirmed`). Se já estiver `failed` -> `200` com `idempotentReplay: true`. Se já `funded`/`settled` -> `409 invalid_offer_transition`. |

---

### Endpoints Internos de Sistema (`src/modules/offer/api/offer-internal.ts`, `x-dupply-api-key`)

| Método / Rota | Body | Comportamento e Idempotência |
| :--- | :--- | :--- |
| `POST /v1/internal/offers/:id/confirm-onchain` | `{ onchainTradeBillId, onchainTxHash?, tradeBillChainRecordId? }` | `pending_onchain -> open`, grava `fundingStartsAt = now` e `onchainTradeBillId`. Se já `open` com o mesmo `onchainTradeBillId` -> `200` `idempotentReplay: true`. Se já `open` com outro ID -> `409 onchain_id_conflict`. |
| `POST /v1/internal/offers/:id/close` | `{ reason? }` | Mesmo motor determinístico de `closeOfferCommand` para job/cron no cutoff `D-x`. |
| `POST /v1/internal/offers/:id/confirm-fidc-backfill` | `{ externalTxId? }` | `closing_with_fidc -> funded`, grava `closedAt = now` e avança duplicata `in_offering -> funded`. Replay se já `funded` -> `200` `idempotentReplay: true`. |
| `POST /v1/internal/offers/:id/settle` | `{ outcome: "settled" \| "settled_by_coobligation" }` | `funded -> settled`, avança duplicata para `settled` ou `settled_by_coobligation`, e retorna o rateio "Jeito A" completo em centavos (`distribution`). Replay se já `settled` -> `200` `idempotentReplay: true`. |

---

## 4. Porta de Estorno para MAR-9 (`AppDeps`)

Em `src/compose/deps.ts`, adicionar callback opcional:
```typescript
refundOfferInvestments?: (
  tx: Db,
  exec: TxExec,
  input: { offerId: string; reason: string; refundedAt: Date },
) => void;
```
- `closeOfferCommand` (quando `outcome === "failed"`) e `cancelOfferCommand` invocam `deps.refundOfferInvestments?.(tx, exec, ...)` dentro da mesma `runTransaction(...)` que atualiza `offers` e faz rollback de `receivables`.
- Na `MAR-9`, o módulo `investor` passa a plugar nessa porta a devolução atômica de `offer_investments` para `investors.balanceCents`.

---

## 5. Estratégia de Testes (`tests/`)

1. **Testes Unitários de Domínio (`tests/modules/offer/domain/`):**
   - `computeOfferStructureFromSpread` (`platformSpreadBps` -> `investorReturnBps`, rejeição se spread > `totalDiscountBps`).
   - `calculateSettlementDistribution`: cenários 100% varejo, parcial varejo + FIDC, valores quebrados verificando absorção de *dust* e soma exata `=== faceValueCents`.
2. **Testes de Integração HTTP e Ciclo Completo (`tests/routes/v1/offers.test.ts` & `offer-internal.test.ts`):**
   - Fluxo assíncrono (`create` -> `submit-onchain` -> `internal/confirm-onchain`) e fluxo direto (`create` -> `open`).
   - Tentativa de criar 2ª oferta para duplicata já `in_offering` com outra `idempotencyKey` -> `409`.
   - Reenvio com mesma `idempotencyKey` e replays em `open`, `confirm-onchain`, `close`, `cancel`, `confirm-fidc-backfill` e `settle` -> `200` com `idempotentReplay: true` e `message`.
   - Cancelamento e falha abaixo do mínimo acionando rollback na duplicata (`in_offering -> confirmed`) e permitindo criação da tentativa 2 (`attemptNumber = 2`).
   - Privacidade: investidor vê apenas ofertas públicas e resposta não vaza `sellerId`/`payerId`/metadados de contrapartes; cedente não vê oferta de outro cedente; não-admin recebe `403` ao criar/abrir/fechar/cancelar.

