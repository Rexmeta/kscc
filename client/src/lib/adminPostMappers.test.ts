import assert from "node:assert/strict";
import { test } from "node:test";
import { resourceSchema } from "@/components/admin/adminSchemas";
import { mapEventFormToPost, mapPostToResourceForm, mapResourceFormToPost } from "./adminPostMappers";
import { enforceCreatePublishPermission } from "./adminPermissions";

test("event creation without publish permission always produces a draft", () => {
  const mapped = mapEventFormToPost({
    title: "Operator event draft",
    description: "Draft created by an operator",
    content: "",
    eventDate: "2026-09-01T10:00",
    location: "Seoul",
    category: "networking",
    eventType: "offline",
    fee: 0,
    images: [],
    isPublic: true,
    isPublished: enforceCreatePublishPermission(false, true),
  }, "operator-id");

  assert.equal(mapped.post.status, "draft");
  assert.equal(mapped.post.publishedAt, null);
  assert.equal(
    mapped.meta.find((meta) => meta.key === "event.eventDate")?.valueTimestamp?.toISOString(),
    "2026-09-01T01:00:00.000Z",
  );
});

test("resource form accepts and maps every administrator visibility choice", () => {
  for (const visibility of ["public", "members", "premium"] as const) {
    const formData = resourceSchema.parse({
      title: "Resource",
      category: "reports",
      visibility,
      isPublished: true,
    });
    const mapped = mapResourceFormToPost(formData, "admin-id");

    assert.equal(mapped.post.postType, "resource");
    assert.equal(mapped.post.visibility, visibility);
    assert.deepEqual(mapped.post.tags, ["reports"]);
    assert.equal(mapped.meta[0]?.key, "resource.category");
    assert.equal(mapped.meta[0]?.valueText, "reports");
  }
});

test("resource mapper restores visibility and uploaded file from an existing post", () => {
  const formData = mapResourceFormToResourcePostForm({
    visibility: "premium",
    fileUrl: "/objects/uploads/resource-file",
  });

  assert.equal(formData.visibility, "premium");
  assert.equal(formData.fileUrl, "/objects/uploads/resource-file");
});

test("resource CMS maps Chinese translations and review/source fields into the shared post model", () => {
  const formData = resourceSchema.parse({
    title: "충칭 자동차 시장 안내",
    excerpt: "공식 출처 검토 초안",
    titleZh: "重庆汽车市场指南",
    excerptZh: "待核实的官方来源草稿",
    contentZh: "核对原文后补充内容",
    category: "reports",
    contentType: "policy",
    region: "충칭시",
    industry: "자동차·모빌리티",
    sourceName: "충칭시 정부",
    sourceUrl: "https://www.cq.gov.cn/",
    applicationStartAt: "2026-11-01",
    applicationEndAt: "2026-11-30",
    reviewStatus: "approved",
    isPublished: false,
  });
  const mapped = mapResourceFormToPost(formData, "admin-id");

  assert.equal(mapped.post.status, "draft");
  assert.equal(mapped.chineseTranslation?.locale, "zh");
  assert.equal(mapped.chineseTranslation?.title, "重庆汽车市场指南");
  assert.equal(mapped.meta.find((item) => item.key === "resource.contentType")?.valueText, "policy");
  assert.equal(mapped.meta.find((item) => item.key === "resource.sourceUrl")?.valueText, "https://www.cq.gov.cn/");
  assert.equal(mapped.meta.find((item) => item.key === "resource.applicationEndAt")?.valueText, "2026-11-30");
  assert.equal(mapped.meta.find((item) => item.key === "resource.reviewStatus")?.valueText, "approved");
});

function mapResourceToResourcePostForm(input: { visibility: "public" | "members" | "premium"; fileUrl: string }) {
  return {
    id: "post-id",
    postType: "resource",
    status: "published",
    visibility: input.visibility,
    slug: "resource",
    primaryLocale: "ko",
    authorId: null,
    coverImage: null,
    listImage: null,
    isFeatured: false,
    tags: [],
    publishedAt: new Date(),
    scheduledAt: null,
    expiresAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    translations: [{
      id: "translation-id",
      postId: "post-id",
      locale: "ko",
      title: "Resource",
      subtitle: null,
      excerpt: "",
      content: "",
      seoTitle: null,
      seoDescription: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }],
    meta: [{
      id: "meta-id",
      postId: "post-id",
      key: "resource.category",
      valueText: "reports",
      valueNumber: null,
      valueBoolean: null,
      valueTimestamp: null,
      value: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }, {
      id: "file-meta-id",
      postId: "post-id",
      key: "resource.fileUrl",
      valueText: input.fileUrl,
      valueNumber: null,
      valueBoolean: null,
      valueTimestamp: null,
      value: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }],
  };
}

function mapResourceFormToResourcePostForm(input: { visibility: "public" | "members" | "premium"; fileUrl: string }) {
  return mapPostToResourceForm(mapResourceToResourcePostForm(input));
}