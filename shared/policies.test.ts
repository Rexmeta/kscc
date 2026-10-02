import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CURRENT_TERMS_VERSION,
  inquiryConsentSchema,
  registrationConsentSchema,
} from "./policies";

const validRegistration = {
  terms: {
    agreed: true,
    policyVersion: CURRENT_TERMS_VERSION,
    purpose: "account_terms",
  },
  privacy: {
    agreed: true,
    policyVersion: "v1.0",
    purpose: "account_privacy",
  },
  codeOfConduct: {
    read: true,
    agreed: true,
    policyVersion: 1,
    purpose: "account_code_of_conduct",
  },
  codeOfConductProcedure: {
    agreed: true,
    policyVersion: 1,
    purpose: "account_code_of_conduct_procedure",
  },
} as const;

test("registration consent requires policy versions and matching conduct records", () => {
  assert.deepEqual(registrationConsentSchema.parse(validRegistration), validRegistration);
  assert.throws(() => registrationConsentSchema.parse({
    ...validRegistration,
    privacy: { ...validRegistration.privacy, agreed: false },
  }));
  assert.throws(() => registrationConsentSchema.parse({
    ...validRegistration,
    privacy: { ...validRegistration.privacy, policyVersion: " " },
  }));
  assert.throws(() => registrationConsentSchema.parse({
    ...validRegistration,
    terms: { ...validRegistration.terms, policyVersion: "2024-01-01" },
  }));
  assert.throws(() => registrationConsentSchema.parse({
    terms: validRegistration.terms,
  }));
  assert.throws(() => registrationConsentSchema.parse({
    ...validRegistration,
    codeOfConduct: { ...validRegistration.codeOfConduct, read: false },
  }));
  assert.throws(() => registrationConsentSchema.parse({
    ...validRegistration,
    codeOfConductProcedure: {
      ...validRegistration.codeOfConductProcedure,
      policyVersion: 2,
    },
  }));
  assert.throws(() => registrationConsentSchema.parse({
    ...validRegistration,
    codeOfConduct: undefined,
  }));
});

test("inquiry consent requires a non-empty policy version and the inquiry purpose", () => {
  assert.deepEqual(inquiryConsentSchema.parse({
    agreed: true,
    policyVersion: "v2.0",
    purpose: "inquiry_privacy",
  }), {
    agreed: true,
    policyVersion: "v2.0",
    purpose: "inquiry_privacy",
  });
  assert.throws(() => inquiryConsentSchema.parse({
    agreed: true,
    policyVersion: "",
    purpose: "inquiry_privacy",
  }));
  assert.throws(() => inquiryConsentSchema.parse({
    agreed: true,
    policyVersion: "v1.0",
    purpose: "account_privacy",
  }));
});