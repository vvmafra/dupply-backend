import assert from "node:assert/strict";
import test from "node:test";

import {
  assertOfferTransition,
  isOfferActiveStatus,
  isOfferStatus,
  OFFER_STATUS,
  OfferTransitionError,
} from "../../../../src/modules/offer/domain/transitions.js";

test("admin or system can create offer in created status", () => {
  assertOfferTransition(null, OFFER_STATUS.CREATED, { kind: "user", role: "admin" });
  assertOfferTransition(null, OFFER_STATUS.CREATED, { kind: "system" });
});

test("seller and investor cannot create offer", () => {
  assert.throws(
    () => assertOfferTransition(null, OFFER_STATUS.CREATED, { kind: "user", role: "seller" }),
    OfferTransitionError,
  );
  assert.throws(
    () => assertOfferTransition(null, OFFER_STATUS.CREATED, { kind: "user", role: "investor" }),
    OfferTransitionError,
  );
});

test("created -> pending_onchain -> open -> closing_with_fidc -> funded -> settled", () => {
  assertOfferTransition(OFFER_STATUS.CREATED, OFFER_STATUS.PENDING_ONCHAIN, {
    kind: "user",
    role: "admin",
  });
  assertOfferTransition(OFFER_STATUS.PENDING_ONCHAIN, OFFER_STATUS.OPEN, { kind: "system" });
  assertOfferTransition(OFFER_STATUS.OPEN, OFFER_STATUS.CLOSING_WITH_FIDC, { kind: "system" });
  assertOfferTransition(OFFER_STATUS.CLOSING_WITH_FIDC, OFFER_STATUS.FUNDED, { kind: "system" });
  assertOfferTransition(OFFER_STATUS.FUNDED, OFFER_STATUS.SETTLED, { kind: "system" });
});

test("pending_onchain -> open requires system actor", () => {
  assert.throws(
    () =>
      assertOfferTransition(OFFER_STATUS.PENDING_ONCHAIN, OFFER_STATUS.OPEN, {
        kind: "user",
        role: "admin",
      }),
    OfferTransitionError,
  );
});

test("failed offer cannot re-enter open", () => {
  assert.throws(
    () => assertOfferTransition(OFFER_STATUS.FAILED, OFFER_STATUS.OPEN, { kind: "system" }),
    OfferTransitionError,
  );
});

test("isOfferActiveStatus matches exactly created, pending_onchain, open, closing_with_fidc", () => {
  assert.equal(isOfferActiveStatus(OFFER_STATUS.CREATED), true);
  assert.equal(isOfferActiveStatus(OFFER_STATUS.PENDING_ONCHAIN), true);
  assert.equal(isOfferActiveStatus(OFFER_STATUS.OPEN), true);
  assert.equal(isOfferActiveStatus(OFFER_STATUS.CLOSING_WITH_FIDC), true);
  assert.equal(isOfferActiveStatus(OFFER_STATUS.FUNDED), false);
  assert.equal(isOfferActiveStatus(OFFER_STATUS.FAILED), false);
  assert.equal(isOfferActiveStatus(OFFER_STATUS.SETTLED), false);
  assert.equal(isOfferStatus("invalid"), false);
});

