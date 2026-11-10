import assert from "node:assert/strict";
import { test } from "node:test";
import { RESOURCE_META_KEYS } from "@shared/postMetaKeys";
import { enrichResourceCenterTradeDrafts } from "./resourceCenterTradeDrafts";
import { storage } from "./storage";

const seedPlaceholder = "검증 전 초안입니다. 원문 자료와 기준일을 확인하고 관리자가 검토한 뒤에만 게시하세요.";

type TestPost = {
  post: { id: string; slug: string; postType: string; status: string };
  translations: Map<string, Record<string, unknown>>;
  meta: Map<string, string>;
};

test("trade enrichment writes sourced bilingual drafts, protects edits, and preserves approval state", async () => {
  const posts = new Map<string, TestPost>();
  const seedPost = (
    slug: string,
    status = "draft",
    reviewStatus?: string,
  ): TestPost => {
    const post: TestPost = {
      post: { id: `trade-draft-test-${slug}`, slug, postType: "resource", status },
      translations: new Map(),
      meta: new Map(),
    };
    if (reviewStatus) post.meta.set(RESOURCE_META_KEYS.reviewStatus, reviewStatus);
    posts.set(slug, post);
    return post;
  };
  const koPlaceholder = (title: string) => ({
    locale: "ko",
    title,
    excerpt: seedPlaceholder,
    content: seedPlaceholder,
  });

  const newDraft = seedPost("kscc-trade-import-to-korea", "draft", "pending");
  newDraft.translations.set("ko", koPlaceholder("중국에서 한국으로 수입하는 절차"));

  const published = seedPost("kscc-trade-export-to-china", "published", "pending");
  published.translations.set("ko", koPlaceholder("한국에서 중국으로 수출하는 절차"));

  const editedKo = seedPost("kscc-trade-hs-code-classification", "draft", "pending");
  editedKo.translations.set("ko", {
    locale: "ko",
    title: "편집자가 수정한 제목",
    excerpt: "편집자가 작성한 요약",
    content: "편집자가 작성한 본문",
  });

  const editedZh = seedPost("kscc-trade-fta-rcep", "draft", "pending");
  editedZh.translations.set("ko", koPlaceholder("한중 FTA·RCEP 활용"));
  editedZh.translations.set("zh", {
    locale: "zh",
    title: "编辑者修改的标题",
    excerpt: "编辑者撰写的摘要",
    content: "编辑者撰写的正文",
  });

  const originals = {
    getPostBySlug: storage.getPostBySlug,
    getPostTranslation: storage.getPostTranslation,
    getPostMeta: storage.getPostMeta,
    upsertPostTranslation: storage.upsertPostTranslation,
    setPostMeta: storage.setPostMeta,
  };
  let translationWrites = 0;
  let metadataWrites = 0;

  storage.getPostBySlug = async (slug) => posts.get(slug)?.post as any;
  storage.getPostTranslation = async (postId, locale) => {
    const target = [...posts.values()].find(({ post }) => post.id === postId);
    return target?.translations.get(locale) as any;
  };
  storage.getPostMeta = async (postId, key, access) => {
    assert.equal(access?.isAdmin, true, "maintenance must be able to read approval-only metadata");
    const target = [...posts.values()].find(({ post }) => post.id === postId);
    const valueText = target?.meta.get(key);
    return valueText === undefined ? undefined : ({ postId, key, valueText } as any);
  };
  storage.upsertPostTranslation = async (translation) => {
    const target = [...posts.values()].find(({ post }) => post.id === translation.postId);
    assert.ok(target, `translation must target an existing post: ${translation.postId}`);
    target.translations.set(translation.locale, { ...translation });
    translationWrites += 1;
    return translation as any;
  };
  storage.setPostMeta = async (postId, key, value) => {
    const target = [...posts.values()].find(({ post }) => post.id === postId);
    assert.ok(target, `metadata must target an existing post: ${postId}`);
    target.meta.set(key, String(value));
    metadataWrites += 1;
    return { postId, key, valueText: String(value) } as any;
  };

  try {
    const firstRun = await enrichResourceCenterTradeDrafts();
    assert.equal(firstRun.updated, 1);
    assert.ok(firstRun.skipped >= 3, "published or editor-owned records must be skipped");

    const ko = newDraft.translations.get("ko")!;
    const zh = newDraft.translations.get("zh")!;
    assert.ok(String(ko.title).length > 0);
    assert.ok(String(ko.excerpt).length > 0);
    assert.match(String(ko.content), /UNI-PASS/);
    assert.ok(String(zh.title).length > 0);
    assert.ok(String(zh.excerpt).length > 0);
    assert.match(String(zh.content), /UNI-PASS/);
    assert.equal(newDraft.meta.get(RESOURCE_META_KEYS.sourceName), "대한민국 관세청");
    assert.match(newDraft.meta.get(RESOURCE_META_KEYS.sourceUrl) ?? "", /^https:\/\//);
    assert.equal(newDraft.meta.get(RESOURCE_META_KEYS.lastVerifiedAt), "2026-11-10");
    assert.equal(newDraft.meta.get(RESOURCE_META_KEYS.reviewDueAt), "2027-02-08");
    assert.equal(newDraft.meta.get(RESOURCE_META_KEYS.reviewStatus), "pending");
    assert.equal(newDraft.meta.get(RESOURCE_META_KEYS.resourceStatus), "관리자 검토 전 초안");

    assert.equal(published.translations.get("ko")?.content, seedPlaceholder);
    assert.equal(editedKo.translations.get("ko")?.content, "편집자가 작성한 본문");
    assert.equal(editedZh.translations.get("zh")?.content, "编辑者撰写的正文");

    const writesAfterFirstRun = { translationWrites, metadataWrites };
    const secondRun = await enrichResourceCenterTradeDrafts();
    assert.equal(secondRun.updated, 1, "reruns may refresh only the exact generated version");
    assert.equal(translationWrites - writesAfterFirstRun.translationWrites, 2);
    assert.equal(metadataWrites - writesAfterFirstRun.metadataWrites, 6);
    assert.equal(newDraft.meta.get(RESOURCE_META_KEYS.reviewStatus), "pending");

    newDraft.meta.set(RESOURCE_META_KEYS.reviewStatus, "approved");
    const translationsBeforeApprovalCheck = structuredClone([...newDraft.translations.entries()]);
    const metadataWritesBeforeApprovalCheck = metadataWrites;
    const approvedRun = await enrichResourceCenterTradeDrafts();
    assert.equal(approvedRun.updated, 0, "approved drafts must not be reset or rewritten");
    assert.equal(newDraft.meta.get(RESOURCE_META_KEYS.reviewStatus), "approved");
    assert.deepEqual([...newDraft.translations.entries()], translationsBeforeApprovalCheck);
    assert.equal(metadataWrites, metadataWritesBeforeApprovalCheck);
  } finally {
    storage.getPostBySlug = originals.getPostBySlug;
    storage.getPostTranslation = originals.getPostTranslation;
    storage.getPostMeta = originals.getPostMeta;
    storage.upsertPostTranslation = originals.upsertPostTranslation;
    storage.setPostMeta = originals.setPostMeta;
  }
});
