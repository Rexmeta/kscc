import assert from "node:assert/strict";
import { test } from "node:test";
import { RESOURCE_META_KEYS } from "@shared/postMetaKeys";
import { seedResourceCenterDrafts } from "./resourceCenterSeeds";
import { storage } from "./storage";

const regionalSlugs = [
  "kscc-region-sichuan-overview",
  "kscc-region-chongqing-overview",
  "kscc-region-sichuan-city-industry-map",
  "kscc-region-chongqing-industrial-zones",
  "kscc-region-chengdu-chongqing-economic-circle",
  "kscc-region-industry-ecosystem",
  "kscc-region-logistics-infrastructure",
];

type SeededPost = {
  post: Record<string, any>;
  translations: Map<string, Record<string, any>>;
  meta: Map<string, unknown>;
};

function assertRegionalSources(content: string, dataAsOf: string, lastVerifiedAt: string): void {
  const verificationDate = new RegExp(`(?:확인일|核验日期)[:：]\\s*${lastVerifiedAt}`);
  assert.match(content, verificationDate, "translation must include its verification date");
  assert.match(content, new RegExp(dataAsOf), "translation must identify the data reference year");

  const metricLines = content.split("\n").filter((line) =>
    /^\s*•/.test(line) && /\d/.test(line) && !/https?:\/\//.test(line)
  );
  const bibliography = [...content.matchAll(/\n\[(?:출처|来源)\s*(\d+)\]/g)];
  const sourceSections = new Map<string, string>();
  bibliography.forEach((marker, index) => {
    const start = (marker.index ?? 0) + 1;
    const end = bibliography[index + 1]?.index ?? content.length;
    sourceSections.set(marker[1], content.slice(start, end));
  });

  for (const metricLine of metricLines) {
    assert.match(metricLine, /(?:단위:|单位：)/, `numeric statement must state its unit: ${metricLine}`);
    const citations = [...metricLine.matchAll(/\[(?:출처|来源)\s*(\d+)\]/g)];
    assert.ok(citations.length > 0, `numeric statement must cite a source: ${metricLine}`);
    for (const [, citationId] of citations) {
      const source = sourceSections.get(citationId);
      assert.ok(source, `citation ${citationId} must have a source entry`);
      assert.match(source, new RegExp(dataAsOf), `citation ${citationId} must state its data year`);
      assert.match(source, /https?:\/\/\S+/, `citation ${citationId} must link to the original source`);
      assert.match(source, verificationDate, `citation ${citationId} must state its verification date`);
    }
  }

  assert.match(content, /https?:\/\/\S+/, "translation must include at least one original source URL");
}

test("regional resource seeds keep sourced Korean and Chinese drafts pending on creation and rerun", async () => {
  const posts = new Map<string, SeededPost>();
  const originals = {
    getPostBySlug: storage.getPostBySlug,
    getPostTranslations: storage.getPostTranslations,
    createPost: storage.createPost,
    deletePost: storage.deletePost,
    upsertPostTranslation: storage.upsertPostTranslation,
    setPostMeta: storage.setPostMeta,
  };

  storage.getPostBySlug = async (slug) => posts.get(slug)?.post as any;
  storage.getPostTranslations = async (postId) => {
    const translations = [...posts.values()].find(({ post }) => post.id === postId)?.translations;
    return (translations ? Array.from(translations.values()) : []) as any;
  };
  storage.createPost = async (input) => {
    const post = {
      ...input,
      id: `resource-seed-test-${input.slug}`,
      status: input.status,
      publishedAt: input.publishedAt ?? null,
    };
    posts.set(input.slug!, { post, translations: new Map(), meta: new Map() });
    return post as any;
  };
  storage.deletePost = async (postId) => {
    for (const [slug, seeded] of posts) {
      if (seeded.post.id === postId) posts.delete(slug);
    }
  };
  storage.upsertPostTranslation = async (translation) => {
    const seeded = [...posts.values()].find(({ post }) => post.id === translation.postId);
    assert.ok(seeded, `translation must target an existing post: ${translation.postId}`);
    seeded.translations.set(translation.locale, { ...translation });
    return translation as any;
  };
  storage.setPostMeta = async (postId, key, value) => {
    const seeded = [...posts.values()].find(({ post }) => post.id === postId);
    assert.ok(seeded, `metadata must target an existing post: ${postId}`);
    seeded.meta.set(key, value);
    return { postId, key, value } as any;
  };

  const assertRegionalPostsStayPending = () => {
    for (const slug of regionalSlugs) {
      const seeded = posts.get(slug);
      assert.ok(seeded, `regional post should exist: ${slug}`);
      assert.equal(seeded.post.status, "draft", `${slug} must remain unpublished`);
      assert.equal(seeded.post.publishedAt, null, `${slug} must not have a publication date`);
      assert.equal(seeded.meta.get(RESOURCE_META_KEYS.reviewStatus), "pending", `${slug} must remain pending review`);
      assert.equal(seeded.meta.get(RESOURCE_META_KEYS.dataAsOf), "2025");
      assert.equal(seeded.meta.get(RESOURCE_META_KEYS.sourceName)?.toString().trim().length > 0, true);
      assert.match(String(seeded.meta.get(RESOURCE_META_KEYS.sourceUrl)), /^https:\/\//);
      assert.match(String(seeded.meta.get(RESOURCE_META_KEYS.sourcePublishedAt)), /^\d{4}-\d{2}-\d{2}$/);
      assert.match(String(seeded.meta.get(RESOURCE_META_KEYS.lastVerifiedAt)), /^\d{4}-\d{2}-\d{2}$/);

      for (const locale of ["ko", "zh"]) {
        const translation = seeded.translations.get(locale);
        assert.ok(translation?.title, `${slug} must have a ${locale} title`);
        assert.ok(translation?.content, `${slug} must have ${locale} content`);
        assertRegionalSources(
          translation.content,
          String(seeded.meta.get(RESOURCE_META_KEYS.dataAsOf)),
          String(seeded.meta.get(RESOURCE_META_KEYS.lastVerifiedAt)),
        );
      }
    }
  };

  try {
    const firstRun = await seedResourceCenterDrafts();
    assert.equal(firstRun.existing, 0);
    assert.equal(firstRun.created, posts.size);
    assertRegionalPostsStayPending();

    const secondRun = await seedResourceCenterDrafts();
    assert.equal(secondRun.created, 0);
    assert.equal(secondRun.existing, posts.size);
    assert.equal(posts.size, firstRun.created, "rerunning must not create duplicate posts");
    assertRegionalPostsStayPending();
  } finally {
    storage.getPostBySlug = originals.getPostBySlug;
    storage.getPostTranslations = originals.getPostTranslations;
    storage.createPost = originals.createPost;
    storage.deletePost = originals.deletePost;
    storage.upsertPostTranslation = originals.upsertPostTranslation;
    storage.setPostMeta = originals.setPostMeta;
  }
});
