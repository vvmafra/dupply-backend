export type ReceivableMetaData = {
  type: "commercial" | "service";
  billNumber: string;
  invoiceNumber: string;
  invoiceSeries?: string;
  installmentNumber?: string;
  issuedAt: string;
  dueDate: string;
  payerCnpj: string;
  payerLegalName: string;
  payerFinancialEmail: string;
  fiscalDocumentType: "nfe" | "nfce" | "nfse" | "cte" | "other";
  fiscalDocumentKey?: string;
  municipalityIbge?: string;
  verificationCode?: string;
  proofType: "delivery" | "acceptance" | "service_provision";
  payerAcceptanceStatus: "accepted" | "pending" | "refused";
  /** Stored JSON: centavos BRL; API I/O: reais — see money.mdc */
  desiredAnticipationValue: number;
  antifraudDeclarationsAccepted: boolean;
};

export type ReceivableStatusEvent = {
  from: string | null;
  to: string;
  actorKind: "user" | "system";
  actorId: string | null;
  actorRole: string | null;
  timestamp: string;
  metadata?: Record<string, unknown>;
};

export type ReceivableRow = {
  id: string;
  status: string;
  sellerId: string;
  payerId: string;
  receivableMetaData: string | null;
  canonicalBusinessKey: string | null;
  aiReport: string | null;
  aiReportPdfUrl: string | null;
  aiRiskScore: number | null;
  /** API response: reais with 2 decimal places */
  value: number;
  proposedValue: number | null;
  approvedDiscountBps: number | null;
  netSellerValue: number | null;
  reviewedByAnalystId: string | null;
  reviewedAt: Date | null;
  statusHistory: ReceivableStatusEvent[];
  /** @deprecated Will move to Offer entity in MAR-7 */
  targetFunding: number;
  /** @deprecated Will move to Offer entity in MAR-7 */
  funded: number;
  /** @deprecated Will move to Offer entity in MAR-7 */
  yieldRateAnnual: number;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
};
