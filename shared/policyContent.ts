export type PolicyLanguage = "ko" | "en" | "zh";

export interface TranslatedPolicyContent {
  content: string;
  contentEn?: string | null;
  contentZh?: string | null;
}

export function localizePolicyEffectiveDate(
  language: PolicyLanguage,
  effectiveDate: string,
): string {
  if (language === "ko") return effectiveDate;
  return effectiveDate.replace(/^\[(\d{4})년 ○월 ○일\]$/, "[$1-○-○]");
}

export function selectPolicyContent(
  language: PolicyLanguage,
  policy: TranslatedPolicyContent,
): {
  content: string;
  isReferenceTranslation: boolean;
  isKoreanFallback: boolean;
} {
  if (language === "ko") {
    return { content: policy.content, isReferenceTranslation: false, isKoreanFallback: false };
  }

  const localizedContent = language === "en" ? policy.contentEn : policy.contentZh;
  if (localizedContent?.trim()) {
    return { content: localizedContent, isReferenceTranslation: true, isKoreanFallback: false };
  }

  return { content: policy.content, isReferenceTranslation: false, isKoreanFallback: true };
}
