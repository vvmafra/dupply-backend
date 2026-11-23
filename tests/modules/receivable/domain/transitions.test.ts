import assert from "node:assert/strict";
import test from "node:test";

import {
  assertReceivableTransition,
  isReceivableStatus,
  LEGACY_RECEIVABLE_STATUSES,
  PLATFORM_ROLES,
  RECEIVABLE_STATUS,
  ReceivableTransitionError,
} from "../../../../src/modules/receivable/domain/transitions.js";

test("seller creates draft (null -> draft)", () => {
  assertReceivableTransition(null, RECEIVABLE_STATUS.DRAFT, {
    kind: "user",
    role: PLATFORM_ROLES.SELLER,
  });
});

test("seller submits draft -> under_review", () => {
  assertReceivableTransition(RECEIVABLE_STATUS.DRAFT, RECEIVABLE_STATUS.UNDER_REVIEW, {
    kind: "user",
    role: PLATFORM_ROLES.SELLER,
  });
});

test("risk_analyst cannot submit draft", () => {
  assert.throws(
    () =>
      assertReceivableTransition(RECEIVABLE_STATUS.DRAFT, RECEIVABLE_STATUS.UNDER_REVIEW, {
        kind: "user",
        role: PLATFORM_ROLES.RISK_ANALYST,
      }),
    ReceivableTransitionError,
  );
});

test("human risk_analyst or admin may approve (proposal_ready) or reprove from under_review", () => {
  assertReceivableTransition(RECEIVABLE_STATUS.UNDER_REVIEW, RECEIVABLE_STATUS.PROPOSAL_READY, {
    kind: "user",
    role: PLATFORM_ROLES.RISK_ANALYST,
  });
  assertReceivableTransition(RECEIVABLE_STATUS.UNDER_REVIEW, RECEIVABLE_STATUS.REPROVED, {
    kind: "user",
    role: PLATFORM_ROLES.ADMIN,
  });
});

test("AI agent (risk_analyst_agent) is barred from approving or reproving (Human-in-the-Loop)", () => {
  assert.throws(
    () =>
      assertReceivableTransition(RECEIVABLE_STATUS.UNDER_REVIEW, RECEIVABLE_STATUS.PROPOSAL_READY, {
        kind: "user",
        role: PLATFORM_ROLES.RISK_ANALYST_AGENT,
      }),
    ReceivableTransitionError,
  );
  assert.throws(
    () =>
      assertReceivableTransition(RECEIVABLE_STATUS.UNDER_REVIEW, RECEIVABLE_STATUS.REPROVED, {
        kind: "user",
        role: PLATFORM_ROLES.RISK_ANALYST_AGENT,
      }),
    ReceivableTransitionError,
  );
});

test("risk cannot move under_review -> seller_rejected", () => {
  assert.throws(
    () =>
      assertReceivableTransition(RECEIVABLE_STATUS.UNDER_REVIEW, RECEIVABLE_STATUS.SELLER_REJECTED, {
        kind: "user",
        role: PLATFORM_ROLES.RISK_ANALYST,
      }),
    ReceivableTransitionError,
  );
});

test("seller accepts proposal_ready -> confirmed or rejects -> seller_rejected", () => {
  assertReceivableTransition(RECEIVABLE_STATUS.PROPOSAL_READY, RECEIVABLE_STATUS.CONFIRMED, {
    kind: "user",
    role: PLATFORM_ROLES.SELLER,
  });
  assertReceivableTransition(RECEIVABLE_STATUS.PROPOSAL_READY, RECEIVABLE_STATUS.SELLER_REJECTED, {
    kind: "user",
    role: PLATFORM_ROLES.SELLER,
  });
});

test("system offering transitions including rollback in_offering -> confirmed", () => {
  assertReceivableTransition(RECEIVABLE_STATUS.CONFIRMED, RECEIVABLE_STATUS.IN_OFFERING, {
    kind: "system",
  });
  // Rollback when offer fails/cancels
  assertReceivableTransition(RECEIVABLE_STATUS.IN_OFFERING, RECEIVABLE_STATUS.CONFIRMED, {
    kind: "system",
  });
  // Re-open offer and fund
  assertReceivableTransition(RECEIVABLE_STATUS.CONFIRMED, RECEIVABLE_STATUS.IN_OFFERING, {
    kind: "system",
  });
  assertReceivableTransition(RECEIVABLE_STATUS.IN_OFFERING, RECEIVABLE_STATUS.FUNDED, {
    kind: "system",
  });
});

test("system settlement paths including co-obligation", () => {
  assertReceivableTransition(RECEIVABLE_STATUS.FUNDED, RECEIVABLE_STATUS.SETTLED, {
    kind: "system",
  });
  assertReceivableTransition(RECEIVABLE_STATUS.FUNDED, RECEIVABLE_STATUS.OVERDUE, {
    kind: "system",
  });
  assertReceivableTransition(RECEIVABLE_STATUS.OVERDUE, RECEIVABLE_STATUS.SETTLED, {
    kind: "system",
  });
  assertReceivableTransition(RECEIVABLE_STATUS.OVERDUE, RECEIVABLE_STATUS.SETTLED_BY_COOBLIGATION, {
    kind: "system",
  });
});

test("in_offering and funded require system actor", () => {
  assert.throws(
    () =>
      assertReceivableTransition(RECEIVABLE_STATUS.CONFIRMED, RECEIVABLE_STATUS.IN_OFFERING, {
        kind: "user",
        role: PLATFORM_ROLES.ADMIN,
      }),
    ReceivableTransitionError,
  );
  assert.throws(
    () =>
      assertReceivableTransition(RECEIVABLE_STATUS.IN_OFFERING, RECEIVABLE_STATUS.CONFIRMED, {
        kind: "user",
        role: PLATFORM_ROLES.SELLER,
      }),
    ReceivableTransitionError,
  );
});

test("terminal re-entry reproved -> under_review throws", () => {
  assert.throws(
    () =>
      assertReceivableTransition(RECEIVABLE_STATUS.REPROVED, RECEIVABLE_STATUS.UNDER_REVIEW, {
        kind: "user",
        role: PLATFORM_ROLES.RISK_ANALYST,
      }),
    ReceivableTransitionError,
  );
});

test("RECEIVABLE_STATUS has exactly 11 canonical statuses", () => {
  assert.equal(Object.keys(RECEIVABLE_STATUS).length, 11);
});

test("isReceivableStatus accepts legacy historical values", () => {
  assert.equal(isReceivableStatus(LEGACY_RECEIVABLE_STATUSES.APPROVED), true);
  assert.equal(isReceivableStatus(LEGACY_RECEIVABLE_STATUSES.PAYER_REJECTED), true);
  assert.equal(isReceivableStatus(LEGACY_RECEIVABLE_STATUSES.CREATED), true);
  assert.equal(isReceivableStatus(LEGACY_RECEIVABLE_STATUSES.OFFER), true);
  assert.equal(isReceivableStatus("unknown_status"), false);
});
