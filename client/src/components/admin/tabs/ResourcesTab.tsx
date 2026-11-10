import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { TabsContent } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Archive, Edit, Trash2, Plus } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/useAuth';
import { archivePost, deletePost } from '@/lib/adminPostApi';
import type { PostWithTranslations } from '@shared/schema';
import { CreateResourceDialog } from '../forms/CreateResourceDialog';
import { EditResourceForm } from '../forms/EditResourceForm';
import { useAdminPosts } from '@/hooks/useAdminData';
import { PostPublicationToggle } from '../PostPublicationToggle';
import { QueryState } from '@/components/QueryState';
import { AdminFilterBar } from '../AdminFilterBar';
import { AdminListPagination } from '../AdminListPagination';
import { isReviewOverdue } from '@shared/resourceCenter';

interface ResourcesTabProps {
  activeTab: string;
  createResourceDialogOpen: boolean;
  setCreateResourceDialogOpen: (open: boolean) => void;
}

export function ResourcesTab({ activeTab, createResourceDialogOpen, setCreateResourceDialogOpen }: ResourcesTabProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { isAdmin, hasPermission } = useAuth();
  const [selectedResource, setSelectedResource] = useState<PostWithTranslations | null>(null);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [filterInput, setFilterInput] = useState({ status: '', category: '', visibility: '' });
  const [filters, setFilters] = useState({ search: '', status: '', category: '', visibility: '' });

  const resourcesQuery = useAdminPosts('resource', activeTab, page, filters);
  const { data: resourcesData } = resourcesQuery;
  const canCreate = isAdmin || hasPermission('resource.upload');
  const canUpdate = isAdmin || hasPermission('resource.update');
  const canPublish = isAdmin || hasPermission('resource.publish');
  const canDelete = isAdmin;

  useEffect(() => {
    if (resourcesData && resourcesData.totalPages > 0 && page > resourcesData.totalPages) setPage(resourcesData.totalPages);
  }, [resourcesData, page]);
  const applyFilters = () => {
    setPage(1);
    setFilters({ ...filterInput, search: searchInput.trim() });
  };
  const resetFilters = () => {
    setSearchInput('');
    setFilterInput({ status: '', category: '', visibility: '' });
    setFilters({ search: '', status: '', category: '', visibility: '' });
    setPage(1);
  };

  const invalidate = () => {
    queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] === '/api/posts' });
    queryClient.invalidateQueries({ queryKey: ['/api/posts/resource/categories'] });
    queryClient.invalidateQueries({ queryKey: ['/api/admin/dashboard'] });
  };

  return (
    <TabsContent value="resources" className="space-y-6">
      <div className="flex justify-between items-center">
        <h2 className="text-2xl font-bold">자료 관리</h2>
        {canCreate && (
          <>
            <Button onClick={() => setCreateResourceDialogOpen(true)} data-testid="button-create-resource">
              <Plus className="h-4 w-4 mr-1" />
              자료 생성
            </Button>
            <CreateResourceDialog
              onSuccess={invalidate}
              open={createResourceDialogOpen}
              onOpenChange={setCreateResourceDialogOpen}
            />
          </>
        )}
      </div>
      <AdminFilterBar
        scope="resources"
        search={searchInput}
        onSearchChange={setSearchInput}
        onApply={applyFilters}
        onReset={resetFilters}
        searchLabel="자료 검색"
        searchPlaceholder="제목 또는 설명 검색"
        total={resourcesData?.total}
        filters={[
          { name: 'status', label: '게시 상태', value: filterInput.status || 'all', onChange: (value) => setFilterInput((f) => ({ ...f, status: value === 'all' ? '' : value })), testId: 'select-resource-status-filter', options: [{ value: 'all', label: '전체 상태' }, { value: 'draft', label: '임시저장' }, { value: 'published', label: '게시됨' }, { value: 'archived', label: '보관' }] },
          { name: 'category', label: '분류', value: filterInput.category || 'all', onChange: (value) => setFilterInput((f) => ({ ...f, category: value === 'all' ? '' : value })), testId: 'select-resource-category-filter', options: [{ value: 'all', label: '전체 분류' }, { value: 'reports', label: '보고서' }, { value: 'forms', label: '양식' }, { value: 'presentations', label: '발표자료' }, { value: 'guides', label: '가이드북' }] },
          { name: 'visibility', label: '공개 범위', value: filterInput.visibility || 'all', onChange: (value) => setFilterInput((f) => ({ ...f, visibility: value === 'all' ? '' : value })), testId: 'select-resource-visibility-filter', options: [{ value: 'all', label: '전체 범위' }, { value: 'public', label: '공개' }, { value: 'members', label: '회원' }, { value: 'premium', label: '프리미엄' }, { value: 'internal', label: '내부' }] },
        ]}
      />

      <QueryState
        isLoading={resourcesQuery.isLoading}
        isError={resourcesQuery.isError}
        onRetry={() => resourcesQuery.refetch()}
        empty={!resourcesData?.posts?.length}
        emptyMessage="자료가 없습니다."
      >
      <div className="grid gap-4">
        {resourcesData?.posts?.map((resource: PostWithTranslations) => {
          const contentType = resource.meta?.find((meta) => meta.key === 'resource.contentType')?.valueText;
          const reviewDueAt = resource.meta?.find((meta) => meta.key === 'resource.reviewDueAt')?.valueText;
          const reviewDueDate = reviewDueAt?.slice(0, 10);
          const hasValidReviewDueDate = Boolean(reviewDueDate && /^\d{4}-\d{2}-\d{2}$/.test(reviewDueDate));
          const reviewOverdue = resource.status !== 'archived' && isReviewOverdue(reviewDueAt);
          const reviewStatus = resource.meta?.find((meta) => meta.key === 'resource.reviewStatus')?.valueText;
          const sourceName = resource.meta?.find((meta) => meta.key === 'resource.sourceName')?.valueText;
          return (
            <div key={resource.id} className="p-4 border rounded flex justify-between items-start">
              <div className="flex-1">
                <h4 className="font-medium mb-2">{resource.translations?.[0]?.title || '제목 없음'}</h4>
                <p className="text-sm text-muted-foreground mb-2">{resource.translations?.[0]?.excerpt || '설명 없음'}</p>
                <div className="flex items-center space-x-4 text-xs text-muted-foreground">
                  <Badge variant="outline">{(resource.tags as string[])?.[0] || '기타'}</Badge>
                  {contentType === 'guide' && reviewOverdue && (
                    <Badge variant="destructive">재검토 기한 초과</Badge>
                  )}
                  {contentType === 'guide' && hasValidReviewDueDate && (
                    <span>다음 검토일: {reviewDueDate}</span>
                  )}
                  {contentType === 'region' && hasValidReviewDueDate && (
                    <Badge variant={reviewOverdue ? 'destructive' : 'outline'}>
                      {reviewOverdue ? '재검토 기한 초과' : `다음 검토: ${reviewDueDate}`}
                    </Badge>
                  )}
                  <Badge variant={reviewStatus === 'approved' ? 'secondary' : 'outline'}>
                    {reviewStatus === 'approved'
                      ? '검토 완료'
                      : reviewStatus === 'changes_requested'
                        ? '수정 요청'
                        : '검토 대기'}
                  </Badge>
                  {sourceName && <span>출처: {sourceName}</span>}
                </div>
              </div>
              <div className="flex space-x-2">
                <PostPublicationToggle
                  post={resource}
                  postType="resource"
                  canPublish={canPublish}
                />
                {canPublish && resource.status !== 'archived' && (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label="자료 보관"
                    title="자료 보관"
                    onClick={async () => {
                      if (!confirm('이 자료를 보관하시겠습니까? 보관된 자료는 공개 목록에서 제외됩니다.')) return;
                      try {
                        await archivePost(resource.id);
                        toast({ title: '자료가 보관되었습니다' });
                        invalidate();
                      } catch {
                        toast({ title: '자료 보관 실패', variant: 'destructive' });
                      }
                    }}
                    data-testid={`button-archive-resource-${resource.id}`}
                  >
                    <Archive className="h-4 w-4" />
                  </Button>
                )}
              {canUpdate && <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setSelectedResource(resource);
                  setEditDialogOpen(true);
                }}
                data-testid={`button-edit-resource-${resource.id}`}
              >
                <Edit className="h-4 w-4" />
              </Button>}
              {canDelete && <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  if (confirm('정말 이 자료를 삭제하시겠습니까?')) {
                    try {
                      await deletePost(resource.id);
                      toast({ title: "자료가 삭제되었습니다" });
                      invalidate();
                    } catch {
                      toast({ title: "삭제 실패", variant: "destructive" });
                    }
                  }
                }}
                data-testid={`button-delete-resource-${resource.id}`}
              >
                <Trash2 className="h-4 w-4 text-destructive" />
              </Button>}
              </div>
            </div>
          );
        })}
      </div>
      </QueryState>
      <AdminListPagination page={resourcesData?.page || page} totalPages={resourcesData?.totalPages || 0} onPageChange={setPage} testId="pagination-resources" />

      {selectedResource && editDialogOpen && (
        <Dialog open={editDialogOpen} onOpenChange={(open) => !open && setEditDialogOpen(false)}>
          <DialogContent className="w-[95vw] max-w-4xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>자료 수정</DialogTitle>
            </DialogHeader>
            <EditResourceForm
              resource={selectedResource}
              onSuccess={() => {
                setEditDialogOpen(false);
                invalidate();
              }}
            />
          </DialogContent>
        </Dialog>
      )}
    </TabsContent>
  );
}
