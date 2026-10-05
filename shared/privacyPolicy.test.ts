import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parsePrivacyPolicyMetadata,
  updatePrivacyPolicyMetadata,
} from "./privacyPolicy";
import { localizePolicyEffectiveDate, selectPolicyContent } from "./policyContent";

const policyText = [
  "KSCC.KR 개인정보 처리방침",
  "시행일: [2026년 ○월 ○일]",
  "버전: v1.0",
  "",
  "개인정보가 처리되는 방법을 안내합니다.",
].join("\n");

test("privacy policy metadata remains in the exact plain-text policy and can be updated", () => {
  assert.deepEqual(parsePrivacyPolicyMetadata(policyText), {
    effectiveDate: "[2026년 ○월 ○일]",
    version: "v1.0",
  });

  const updated = updatePrivacyPolicyMetadata(policyText, {
    effectiveDate: "2026년 10월 2일",
    version: "v1.1",
  });
  assert.equal(updated, [
    "KSCC.KR 개인정보 처리방침",
    "시행일: 2026년 10월 2일",
    "버전: v1.1",
    "",
    "개인정보가 처리되는 방법을 안내합니다.",
  ].join("\n"));
  assert.deepEqual(parsePrivacyPolicyMetadata(updated), {
    effectiveDate: "2026년 10월 2일",
    version: "v1.1",
  });
});

test("privacy policy metadata parser rejects missing and ambiguous header values", () => {
  assert.equal(parsePrivacyPolicyMetadata("버전: v1.0"), null);
  assert.equal(
    parsePrivacyPolicyMetadata(`${policyText}\n버전: v1.1`),
    null,
  );
});

test("policy language selection uses the matching translation and falls back to Korean", () => {
  const policy = {
    content: "한국어 원문",
    contentEn: "English reference",
    contentZh: null,
  };

  assert.deepEqual(selectPolicyContent("ko", policy), {
    content: "한국어 원문",
    isReferenceTranslation: false,
    isKoreanFallback: false,
  });
  assert.deepEqual(selectPolicyContent("en", policy), {
    content: "English reference",
    isReferenceTranslation: true,
    isKoreanFallback: false,
  });
  assert.deepEqual(selectPolicyContent("zh", policy), {
    content: "한국어 원문",
    isReferenceTranslation: false,
    isKoreanFallback: true,
  });
});

test("policy placeholder dates follow the selected interface language without changing Korean", () => {
  const sourceDate = "[2026년 ○월 ○일]";
  assert.equal(localizePolicyEffectiveDate("ko", sourceDate), sourceDate);
  assert.equal(localizePolicyEffectiveDate("en", sourceDate), "[2026-○-○]");
  assert.equal(localizePolicyEffectiveDate("zh", sourceDate), "[2026-○-○]");
  assert.equal(localizePolicyEffectiveDate("en", "2026-10-05"), "2026-10-05");
});