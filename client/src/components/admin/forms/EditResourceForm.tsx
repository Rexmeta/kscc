import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Upload } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/useAuth';
import { ObjectUploader } from '@/components/ObjectUploader';
import RichTextEditor from '@/components/RichTextEditor';
import type { UploadResult } from '@uppy/core';
import { RESOURCE_CATEGORY_OPTIONS, resourceSchema, type ResourceFormValues } from '../adminSchemas';
import { getResourceObjectAclVisibility, getUploadParameters, setObjectAcl } from '../uploadHelpers';
import type { PostWithTranslations } from '@shared/schema';
import { useUpdateResourcePost } from '@/hooks/useAdminMutations';

export function EditResourceForm({ resource, onSuccess }: { resource: PostWithTranslations; onSuccess: () => void }) {
  const { toast } = useToast();
  const { isAdmin, hasPermission } = useAuth();
  const canPublish = isAdmin || hasPermission('resource.publish');
  const [fileUrl, setFileUrl] = useState('');

  const translation = resource.translations?.[0];
  const categoryMeta = resource.meta?.find((m) => m.key === 'resource.category');
  const metaText = (key: string) => {
    const item = resource.meta?.find((meta) => meta.key === key);
    return item?.valueText || (typeof item?.value === 'string' ? item.value : '') || '';
  };
  const fileUrlMeta = resource.meta?.find((m) => m.key === 'resource.fileUrl');
  const existingFileUrl: string = fileUrlMeta?.valueText ||
    (typeof fileUrlMeta?.value === 'string' ? fileUrlMeta.value : '') || '';

  const { register, handleSubmit, formState: { errors }, setValue, watch } = useForm<z.input<typeof resourceSchema>, unknown, ResourceFormValues>({
    resolver: zodResolver(resourceSchema),
    defaultValues: {
      title: translation?.title || '',
      excerpt: translation?.excerpt || '',
      content: translation?.content || '',
      titleZh: resource.translations?.find((item) => item.locale === 'zh')?.title || '',
      excerptZh: resource.translations?.find((item) => item.locale === 'zh')?.excerpt || '',
      contentZh: resource.translations?.find((item) => item.locale === 'zh')?.content || '',
      category: categoryMeta?.valueText ||
        (typeof categoryMeta?.value === 'string' ? categoryMeta.value : '') ||
        (Array.isArray(resource.tags) ? resource.tags[0] : '') || '',
      contentType: (metaText('resource.contentType') as ResourceFormValues['contentType']) || 'document',
      region: metaText('resource.region'),
      industry: metaText('resource.industry'),
      sourceName: metaText('resource.sourceName'),
      sourceUrl: metaText('resource.sourceUrl'),
      sourcePublishedAt: metaText('resource.sourcePublishedAt'),
      dataAsOf: metaText('resource.dataAsOf'),
      lastVerifiedAt: metaText('resource.lastVerifiedAt'),
      reviewDueAt: metaText('resource.reviewDueAt'),
      applicationStartAt: metaText('resource.applicationStartAt'),
      applicationEndAt: metaText('resource.applicationEndAt'),
      resourceStatus: metaText('resource.status'),
      reviewStatus: (metaText('resource.reviewStatus') as ResourceFormValues['reviewStatus']) || 'pending',
      externalUrl: metaText('resource.externalUrl'),
      documentKind: metaText('resource.documentKind'),
      documentLanguage: metaText('resource.documentLanguage'),
      version: metaText('resource.version'),
      tags: (resource.tags as string[]) || [],
      fileUrl: existingFileUrl,
      visibility: resource.visibility === 'members' || resource.visibility === 'premium' ? resource.visibility : 'public',
      isPublished: resource.status === 'published',
    }
  });

  const isPublished = watch('isPublished') ?? false;
  const visibility = watch('visibility') ?? 'public';
  const category = watch('category');

  const handleFileUpload = async (result: UploadResult<Record<string, unknown>, Record<string, unknown>>) => {
    if (result.successful && result.successful.length > 0) {
      const objectPath = window.__lastUploadObjectPath || '';
      if (objectPath) {
        await setObjectAcl(objectPath, getResourceObjectAclVisibility(visibility, isPublished));
        setFileUrl(objectPath);
        setValue('fileUrl', objectPath);
        toast({ title: '파일 업로드 완료!' });
      }
    }
  };

  const updateMutation = useUpdateResourcePost({ postId: resource.id, onSuccess });

  return (
    <form onSubmit={handleSubmit((data) => updateMutation.mutate({ ...data, _uploadedFileUrl: fileUrl }))} className="space-y-4">
      <div>
        <label className="form-label">제목</label>
        <Input {...register('title')} />
        {errors.title && <p className="text-sm text-destructive">{String(errors.title.message)}</p>}
      </div>
      <div>
        <label className="form-label">설명</label>
        <Textarea {...register('excerpt')} />
        {errors.excerpt && <p className="text-sm text-destructive">{String(errors.excerpt.message)}</p>}
      </div>
      <div>
        <label className="form-label">내용</label>
        <RichTextEditor
          value={watch('content') || ''}
          onChange={(value) => setValue('content', value)}
          data-testid="editor-resource-content-edit"
        />
      </div>
      <div>
        <label className="form-label">카테고리</label>
        <Select
          value={category}
          onValueChange={(value) => setValue('category', value, { shouldValidate: true, shouldDirty: true })}
        >
          <SelectTrigger data-testid="select-resource-category-edit">
            <SelectValue placeholder="카테고리 선택" />
          </SelectTrigger>
          <SelectContent>
            {RESOURCE_CATEGORY_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {errors.category && <p className="text-sm text-destructive mt-1">{errors.category.message}</p>}
      </div>
      <div className="rounded-lg border p-4 space-y-4">
        <h3 className="font-semibold">정보센터 분류와 출처</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <span id="resource-content-type-edit-label" className="form-label">콘텐츠 유형</span>
            <Select
              value={watch('contentType')}
              onValueChange={(value) => setValue('contentType', value as ResourceFormValues['contentType'], { shouldDirty: true, shouldValidate: true })}
            >
              <SelectTrigger aria-labelledby="resource-content-type-edit-label"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="region">지역 소개</SelectItem>
                <SelectItem value="industry">산업·시장 동향</SelectItem>
                <SelectItem value="guide">무역·통관 가이드</SelectItem>
                <SelectItem value="policy">지원사업·정책</SelectItem>
                <SelectItem value="document">자료실 문서</SelectItem>
                <SelectItem value="article">브리핑·분석</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <label className="form-label">적용 지역<Input {...register('region')} /></label>
          <label className="form-label">산업<Input {...register('industry')} /></label>
          <label className="form-label">자료 상태<Input {...register('resourceStatus')} /></label>
          <div className="space-y-2">
            <span id="resource-review-status-edit-label" className="form-label">검토 상태</span>
            <Select
              value={watch('reviewStatus')}
              onValueChange={(value) => setValue('reviewStatus', value as ResourceFormValues['reviewStatus'], { shouldDirty: true, shouldValidate: true })}
            >
              <SelectTrigger aria-labelledby="resource-review-status-edit-label"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="pending">검토 대기</SelectItem>
                <SelectItem value="approved">검토 완료</SelectItem>
                <SelectItem value="changes_requested">수정 요청</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <label className="form-label">출처 기관<Input {...register('sourceName')} /></label>
          <label className="form-label">출처 URL<Input type="url" {...register('sourceUrl')} /></label>
          <label className="form-label">외부 원문 또는 자료 URL<Input type="url" {...register('externalUrl')} /></label>
          <label className="form-label">원문 게시일<Input type="date" {...register('sourcePublishedAt')} /></label>
          <label className="form-label">자료 기준일<Input type="date" {...register('dataAsOf')} /></label>
          <label className="form-label">마지막 검토일<Input type="date" {...register('lastVerifiedAt')} /></label>
          <label className="form-label">다음 검토 예정일<Input type="date" {...register('reviewDueAt')} /></label>
          <label className="form-label">신청 시작일<Input type="date" {...register('applicationStartAt')} /></label>
          <label className="form-label">신청 마감일<Input type="date" {...register('applicationEndAt')} /></label>
          <label className="form-label">문서 유형<Input {...register('documentKind')} /></label>
          <label className="form-label">문서 언어<Input {...register('documentLanguage')} /></label>
          <label className="form-label">버전<Input {...register('version')} /></label>
        </div>
      </div>
      <div className="rounded-lg border p-4 space-y-4">
        <h3 className="font-semibold">중국어 번역</h3>
        <label className="form-label">중국어 제목<Input {...register('titleZh')} /></label>
        <label className="form-label">중국어 요약<Textarea {...register('excerptZh')} /></label>
        <div>
          <label className="form-label">중국어 상세 내용</label>
          <RichTextEditor value={watch('contentZh') || ''} onChange={(value) => setValue('contentZh', value)} />
        </div>
      </div>
      <div>
        <label className="form-label">첨부파일</label>
        <div className="flex gap-2 mb-4">
          <ObjectUploader
            maxNumberOfFiles={1}
            maxFileSize={104857600}
            onGetUploadParameters={getUploadParameters}
            onComplete={handleFileUpload}
            buttonClassName="whitespace-nowrap"
          >
            <Upload className="h-4 w-4 mr-2" />
            파일 선택
          </ObjectUploader>
        </div>
        {(fileUrl || existingFileUrl) && (
          <p className="text-sm text-muted-foreground">
            현재 파일: <a href={fileUrl || existingFileUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">{fileUrl || existingFileUrl}</a>
          </p>
        )}
      </div>
      <div className="flex items-center space-x-2">
        <Switch checked={isPublished} onCheckedChange={(c) => setValue('isPublished', c)} disabled={!canPublish} />
        <span className="text-sm">{isPublished ? '발행됨' : '초안'}</span>
      </div>
      <div>
        <label className="form-label">공개 범위</label>
        <Select value={visibility} onValueChange={(value) => {
          const nextVisibility = value as 'public' | 'members' | 'premium';
          setValue('visibility', nextVisibility);
          const objectPath = fileUrl || existingFileUrl;
          if (objectPath) {
            void setObjectAcl(objectPath, getResourceObjectAclVisibility(nextVisibility, isPublished));
          }
        }}>
          <SelectTrigger data-testid="select-resource-visibility-edit">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="public">공개</SelectItem>
            <SelectItem value="members">회원 전용</SelectItem>
            <SelectItem value="premium">프리미엄 회원 전용</SelectItem>
          </SelectContent>
        </Select>
        {errors.visibility && <p className="text-sm text-destructive mt-1">{errors.visibility.message}</p>}
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={updateMutation.isPending}>{updateMutation.isPending ? '수정 중...' : '수정'}</Button>
        <Button type="button" variant="outline" onClick={onSuccess}>취소</Button>
      </div>
    </form>
  );
}
