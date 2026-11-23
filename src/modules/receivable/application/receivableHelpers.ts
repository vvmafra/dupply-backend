import { and, eq, isNull } from "drizzle-orm";

import type { AppDeps } from "../../../compose/deps.js";
import { payers, receivables } from "../../../infra/database/schema.runtime.js";
import {
  deriveMaterializedBusinessKeys,
  normalizeReceivableMetaDataForStorage,
  type MaterializedBusinessKeys,
} from "../domain/businessKey.js";
import { parseReceivableMetaData } from "../domain/metadata.js";
import { RECEIVABLE_ERROR_CODES, ReceivableError } from "../domain/errors.js";
import type { ReceivableMetaData, ReceivableRow, ReceivableStatusEvent } from "../domain/types.js";
import { toCents, toReais } from "../../../shared/money.js";

export type ReceivableDbRow = typeof receivables.$inferSelect;

export function valueReaisToDbCentsText(reais?: number): string {
  if (reais === undefined) return "0";
  return String(toCents(reais));
}

export function valueDbCentsTextToCents(centsText: string): number {
  const cents = Number.parseInt(centsText, 10);
  return Number.isNaN(cents) ? 0 : cents;
}

export function valueDbCentsTextToReais(centsText: string): number {
  return toReais(valueDbCentsTextToCents(centsText));
}

/**
 * Deterministic discount math in basis points (100 bps = 1.00%):
 * discountCents = Math.round((faceValueCents * discountBps) / 10000)
 * netSellerValueCents = faceValueCents - discountCents
 */
export function calculateDiscountFromBps(
  faceValueCents: number,
  discountBps: number,
): { discountCents: number; netSellerValueCents: number } {
  const discountCents = Math.round((faceValueCents * discountBps) / 10000);
  const netSellerValueCents = Math.max(0, faceValueCents - discountCents);
  return { discountCents, netSellerValueCents };
}

/**
 * Derives discount bps from faceValueCents and netSellerValueCents when legacy proposedValue is sent.
 */
export function deriveDiscountBpsFromNetValue(
  faceValueCents: number,
  netSellerValueCents: number,
): number {
  if (faceValueCents <= 0 || netSellerValueCents >= faceValueCents) return 0;
  return Math.max(1, Math.round(((faceValueCents - netSellerValueCents) / faceValueCents) * 10000));
}

export function parseStatusHistory(raw: string | null): ReceivableStatusEvent[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed as ReceivableStatusEvent[];
    }
    if (parsed && typeof parsed === "object") {
      // Convert legacy { [status]: timestamp } object to chronological event array
      const entries = Object.entries(parsed as Record<string, string>);
      return entries.map(([status, timestamp], idx) => ({
        from: idx === 0 ? null : entries[idx - 1]![0],
        to: status,
        actorKind: "system",
        actorId: null,
        actorRole: null,
        timestamp: String(timestamp),
      }));
    }
  } catch {
    // ignore malformed json
  }
  return [];
}

export type AppendStatusEventInput = {
  from: string | null;
  to: string;
  actorKind?: "user" | "system";
  actorId?: string | null;
  actorRole?: string | null;
  timestamp?: string;
  metadata?: Record<string, unknown>;
};

/**
 * Appends an immutable transition event to the chronological status history array.
 */
export function appendStatusHistory(
  currentHistoryJson: string | null,
  eventOrStatus: AppendStatusEventInput | string,
): string {
  const history = parseStatusHistory(currentHistoryJson);
  const nowIso = new Date().toISOString();

  if (typeof eventOrStatus === "string") {
    const lastTo = history.length > 0 ? history[history.length - 1]!.to : null;
    history.push({
      from: lastTo,
      to: eventOrStatus,
      actorKind: "system",
      actorId: null,
      actorRole: null,
      timestamp: nowIso,
    });
  } else {
    const entry: ReceivableStatusEvent = {
      from: eventOrStatus.from,
      to: eventOrStatus.to,
      actorKind: eventOrStatus.actorKind ?? "user",
      actorId: eventOrStatus.actorId ?? null,
      actorRole: eventOrStatus.actorRole ?? null,
      timestamp: eventOrStatus.timestamp ?? nowIso,
      ...(eventOrStatus.metadata ? { metadata: eventOrStatus.metadata } : {}),
    };
    history.push(entry);
  }

  return JSON.stringify(history);
}

export function metaApiToStored(meta: Partial<ReceivableMetaData>): Partial<ReceivableMetaData> {
  const out = { ...meta };
  if (out.desiredAnticipationValue !== undefined) {
    out.desiredAnticipationValue = toCents(out.desiredAnticipationValue);
  }
  return out;
}

export function metaStoredToApi(meta: ReceivableMetaData): ReceivableMetaData {
  const out = { ...meta };
  if (out.desiredAnticipationValue !== undefined) {
    out.desiredAnticipationValue = toReais(out.desiredAnticipationValue);
  }
  return out;
}

export function stringifyReceivableMetaData(meta: Partial<ReceivableMetaData>): string {
  return JSON.stringify(normalizeReceivableMetaDataForStorage(metaApiToStored(meta)));
}

export function prepareReceivableMetaDataForWrite(
  meta: Partial<ReceivableMetaData>,
  sellerCnpj?: string | null,
): { receivableMetaData: string; materializedKeys: MaterializedBusinessKeys } {
  const normalized = normalizeReceivableMetaDataForStorage(metaApiToStored(meta));
  return {
    receivableMetaData: JSON.stringify(normalized),
    materializedKeys: deriveMaterializedBusinessKeys(normalized, sellerCnpj),
  };
}

export function mapReceivableMetaDataForApi(raw: string | null): string | null {
  if (!raw) return null;
  const meta = parseReceivableMetaData(raw);
  if (!meta) return raw;
  return JSON.stringify(metaStoredToApi(meta));
}

export function mapReceivableRow(row: ReceivableDbRow): ReceivableRow {
  const netSellerValue =
    row.netSellerValueCents != null
      ? toReais(row.netSellerValueCents)
      : row.proposedValue == null
        ? null
        : valueDbCentsTextToReais(row.proposedValue);

  return {
    id: row.id,
    status: row.status,
    sellerId: row.sellerId,
    payerId: row.payerId,
    receivableMetaData: mapReceivableMetaDataForApi(row.receivableMetaData),
    canonicalBusinessKey: row.canonicalBusinessKey ?? null,
    aiReport: row.aiReport,
    aiReportPdfUrl: row.aiReportPdfUrl,
    aiRiskScore: row.aiRiskScore ?? null,
    value: valueDbCentsTextToReais(row.value),
    proposedValue:
      row.proposedValue == null ? netSellerValue : valueDbCentsTextToReais(row.proposedValue),
    approvedDiscountBps: row.approvedDiscountBps ?? null,
    netSellerValue,
    reviewedByAnalystId: row.reviewedByAnalystId ?? null,
    reviewedAt: row.reviewedAt ?? null,
    statusHistory: parseStatusHistory(row.statusHistory),
    targetFunding: toReais(row.targetFundingCents),
    funded: toReais(row.fundedCents),
    yieldRateAnnual: row.yieldRateAnnual,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

export async function loadReceivableOrThrow(
  deps: AppDeps,
  receivableId: string,
): Promise<ReceivableDbRow> {
  const [row] = await deps.db
    .select()
    .from(receivables)
    .where(and(eq(receivables.id, receivableId), isNull(receivables.deletedAt)))
    .limit(1);
  if (!row) {
    throw new ReceivableError(RECEIVABLE_ERROR_CODES.NOT_FOUND);
  }
  return row;
}

export async function findPayerByCnpj(deps: AppDeps, cnpj: string) {
  const normalized = cnpj.replace(/\D/g, "");
  const [row] = await deps.db
    .select()
    .from(payers)
    .where(eq(payers.cnpj, normalized))
    .limit(1);
  return row ?? null;
}
