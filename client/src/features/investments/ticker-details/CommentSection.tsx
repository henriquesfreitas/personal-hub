import React, { useState } from 'react';
import { Check, Pencil, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  useComments,
  useCreateComment,
  useDeleteComment,
  useUpdateComment,
} from '@/hooks/useComments';
import { formatDateTime } from '@/lib/format';
import { sanitizeCommentHtml } from '@/lib/sanitize-comment-html';
import type { CommentItem } from '@/types/comment';

export function AddCommentForm({ investmentId }: { investmentId: string }): React.JSX.Element {
  const [content, setContent] = useState('');
  const createComment = useCreateComment(investmentId);

  function handleSubmit(e: React.SyntheticEvent<HTMLFormElement>): void {
    e.preventDefault();
    const trimmed = content.trim();
    if (!trimmed) return;

    createComment.mutate(trimmed, {
      onSuccess: () => {
        setContent('');
        toast.success('Comment added');
      },
      onError: (err: Error) => {
        toast.error(err.message);
      },
    });
  }

  return (
    <form onSubmit={handleSubmit} className="grid gap-2">
      <textarea
        className={`w-full resize-none rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm transition-[height] placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 ${content ? 'h-[160px]' : 'h-[80px]'}`}
        placeholder="Add a comment…"
        value={content}
        onChange={(e) => { setContent(e.target.value); }}
        aria-label="New comment"
        maxLength={10000}
      />
      <div className="flex items-center justify-between">
        <span className="text-xs text-muted-foreground">
          HTML and pasted tables supported · {content.length}/10000
        </span>
        <Button type="submit" size="sm" disabled={!content.trim() || createComment.isPending}>
          {createComment.isPending ? 'Adding…' : 'Add Comment'}
        </Button>
      </div>
    </form>
  );
}

function CommentRow({
  comment,
  investmentId,
}: {
  comment: CommentItem;
  investmentId: string;
}): React.JSX.Element {
  const [isEditing, setIsEditing] = useState(false);
  const [editContent, setEditContent] = useState(comment.content);
  const updateComment = useUpdateComment(investmentId);
  const deleteComment = useDeleteComment(investmentId);

  function handleSave(): void {
    const trimmed = editContent.trim();
    if (!trimmed) return;
    updateComment.mutate(
      { commentId: comment.id, content: trimmed },
      {
        onSuccess: () => {
          setIsEditing(false);
          toast.success('Comment updated');
        },
        onError: (err: Error) => {
          toast.error(err.message);
        },
      },
    );
  }

  function handleDelete(): void {
    deleteComment.mutate(comment.id, {
      onSuccess: () => {
        toast.success('Comment deleted');
      },
      onError: (err: Error) => {
        toast.error(err.message);
      },
    });
  }

  function handleCancelEdit(): void {
    setEditContent(comment.content);
    setIsEditing(false);
  }

  return (
    <div className="grid gap-1.5 rounded-md border bg-muted/30 px-3 py-2.5">
      {isEditing ? (
        <>
          <textarea
            className="min-h-[72px] w-full resize-none rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            value={editContent}
            onChange={(e) => { setEditContent(e.target.value); }}
            aria-label="Edit comment"
            placeholder="HTML formatting supported"
            maxLength={10000}
            autoFocus
          />
          <div className="flex justify-end gap-1">
            <Button
              size="sm"
              variant="ghost"
              onClick={handleSave}
              disabled={!editContent.trim() || updateComment.isPending}
              aria-label="Save comment"
            >
              <Check className="h-4 w-4 text-green-600" />
            </Button>
            <Button size="sm" variant="ghost" onClick={handleCancelEdit} aria-label="Cancel edit">
              <X className="h-4 w-4 text-muted-foreground" />
            </Button>
          </div>
        </>
      ) : (
        <>
          <div
            className="overflow-x-auto whitespace-pre-wrap text-sm [&_a]:text-primary [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:italic [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:pl-5 [&_table]:w-full [&_table]:border-collapse [&_th]:border [&_th]:bg-muted [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_td]:border [&_td]:px-2 [&_td]:py-1 [&_ul]:list-disc [&_ul]:pl-5"
            dangerouslySetInnerHTML={{ __html: sanitizeCommentHtml(comment.content) }}
          />
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">
              {formatDateTime(comment.createdAt, 'pt', {
                day: '2-digit',
                month: '2-digit',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              })}
              {comment.updatedAt !== comment.createdAt && (
                <span className="ml-1 italic">(edited)</span>
              )}
            </span>
            <div className="flex gap-1">
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0"
                onClick={() => { setIsEditing(true); }}
                aria-label="Edit comment"
              >
                <Pencil className="h-3.5 w-3.5" />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0 text-destructive hover:text-destructive"
                onClick={handleDelete}
                disabled={deleteComment.isPending}
                aria-label="Delete comment"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export function CommentList({ investmentId }: { investmentId: string }): React.JSX.Element {
  const { data: comments, isLoading, isError, error } = useComments(investmentId);

  if (isLoading) {
    return <p className="py-4 text-center text-sm text-muted-foreground">Loading comments…</p>;
  }

  if (isError) {
    return (
      <p className="py-4 text-center text-sm text-destructive" role="alert">
        Could not load comments: {error.message}
      </p>
    );
  }

  if (!comments || comments.length === 0) {
    return <p className="py-4 text-center text-sm text-muted-foreground">No comments yet.</p>;
  }

  return (
    <div className="grid gap-2">
      {comments.map((comment: CommentItem) => (
        <CommentRow key={comment.id} comment={comment} investmentId={investmentId} />
      ))}
    </div>
  );
}
