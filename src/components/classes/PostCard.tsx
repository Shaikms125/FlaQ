import { useState } from "react";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { toast } from "sonner";
import {
  FileText, MessageSquare, MoreHorizontal,
  Pencil, Pin, PinOff, Send, Trash2,
} from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { PostPayload } from "../../../convex/stream";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatBytes, timeAgo } from "@/lib/time";
import { cn } from "@/lib/utils";

// ─── ATTACHMENT ROW ──────────────────────────────────────────────

function AttachmentRow({
  attachment,
  classId,
}: {
  attachment: PostPayload["attachments"][number];
  classId: Id<"classes">;
}) {
  const url = useQuery(api.files.getFileUrl, {
    classId,
    storageId: attachment.storageId,
  });
  const isImage = attachment.contentType.startsWith("image/");

  if (url === undefined) {
    return <Skeleton className="h-9 w-56 rounded-md" />;
  }

  if (url === null) {
    return (
      <span className="text-xs italic text-muted-foreground">
        Attachment unavailable
      </span>
    );
  }

  if (isImage) {
    return (
      <a href={url} target="_blank" rel="noreferrer" className="block w-fit">
        <img
          src={url}
          alt={attachment.name}
          className="max-h-48 rounded-lg border border-border/60 object-contain"
          loading="lazy"
        />
      </a>
    );
  }

  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      download={attachment.name}
      className="flex w-fit max-w-full items-center gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-sm transition-colors hover:border-primary/50 hover:bg-primary/5"
    >
      <FileText size={16} className="shrink-0 text-primary" />
      <span className="truncate font-medium">{attachment.name}</span>
      <span className="shrink-0 text-xs text-muted-foreground">
        {formatBytes(attachment.size)}
      </span>
    </a>
  );
}

// ─── POST CARD ───────────────────────────────────────────────────

interface PostCardProps {
  post: PostPayload;
  classId: Id<"classes">;
  viewerId: Id<"users">;
  isTeacher: boolean;
  canComment: boolean;
  onEdit: (post: PostPayload) => void;
}

export function PostCard({
  post,
  classId,
  viewerId,
  isTeacher,
  canComment,
  onEdit,
}: PostCardProps) {
  const togglePin = useMutation(api.posts.togglePin);
  const deletePost = useMutation(api.posts.deletePost);
  const addComment = useMutation(api.posts.addComment);
  const deleteComment = useMutation(api.posts.deleteComment);

  const isAuthor = post.authorId === viewerId;
  const canModify = isTeacher || isAuthor;

  // Google Classroom style: comments stay collapsed and unsubscribed
  // until opened, then only the newest few load; older ones are pulled
  // on demand. Keeps stream subscriptions cheap as comments grow.
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentDraft, setCommentDraft] = useState("");
  const [sending, setSending] = useState(false);

  const {
    results: comments,
    status: commentsStatus,
    loadMore,
  } = usePaginatedQuery(
    api.posts.listComments,
    commentsOpen ? { postId: post._id } : "skip",
    { initialNumItems: 3 }
  );

  const handleSendComment = async () => {
    const body = commentDraft.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      await addComment({ postId: post._id, body });
      setCommentDraft("");
      setCommentsOpen(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not post comment");
    } finally {
      setSending(false);
    }
  };

  const handleDelete = () => {
    if (!window.confirm("Delete this post and all of its comments?")) return;
    deletePost({ postId: post._id })
      .then(() => toast.success("Post deleted"))
      .catch((err) =>
        toast.error(err instanceof Error ? err.message : "Could not delete post")
      );
  };

  return (
    <Card className="gap-0 p-4 sm:p-5">
      {/* Header */}
      <div className="flex items-start gap-3">
        <Avatar className="h-9 w-9 shrink-0">
          <AvatarImage src={post.authorImageUrl} alt={post.authorName} />
          <AvatarFallback>{post.authorName.substring(0, 2).toUpperCase()}</AvatarFallback>
        </Avatar>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="truncate text-sm font-semibold">{post.authorName}</span>
              {post.isPinned && (
                <Badge variant="secondary" className="gap-1 px-1.5 py-0 text-[10px]">
                  <Pin size={10} /> Pinned
                </Badge>
              )}
            </div>
            <span className="text-xs text-muted-foreground">
              {timeAgo(post.createdAt)}
              {post.editedAt !== undefined && " · edited"}
            </span>
          </div>
          {canModify && (
            <div className="ml-auto shrink-0">
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={<Button variant="ghost" size="icon-xs" aria-label="Post options" />}
                >
                  <MoreHorizontal size={15} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-40">
                  <DropdownMenuItem onClick={() => onEdit(post)}>
                    <Pencil size={14} /> Edit
                  </DropdownMenuItem>
                  {isTeacher && (
                    <>
                      <DropdownMenuItem
                        onClick={() =>
                          togglePin({ postId: post._id })
                            .then(() =>
                              toast.success(post.isPinned ? "Unpinned" : "Pinned to top")
                            )
                            .catch(() => toast.error("Could not update pin"))
                        }
                      >
                        {post.isPinned ? <PinOff size={14} /> : <Pin size={14} />}
                        {post.isPinned ? "Unpin" : "Pin to top"}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                    </>
                  )}
                  <DropdownMenuItem variant="destructive" onClick={handleDelete}>
                    <Trash2 size={14} /> Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
        </div>
      </div>

      {/* Content */}
      {post.title && (
        <h3 className="mt-3 break-words text-base font-semibold tracking-tight">
          {post.title}
        </h3>
      )}
      {post.body && (
        <p className="mt-1.5 break-words whitespace-pre-wrap text-sm leading-relaxed">
          {post.body}
        </p>
      )}
      {post.attachments.length > 0 && (
        <div className="mt-3 flex flex-col items-start gap-2">
          {post.attachments.map((attachment) => (
            <AttachmentRow
              key={attachment.storageId}
              attachment={attachment}
              classId={classId}
            />
          ))}
        </div>
      )}

      {/* Comments toggle */}
      <div className="mt-3 border-t border-border/60 pt-2.5">
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1.5 px-2 text-xs text-muted-foreground"
          onClick={() => setCommentsOpen((open) => !open)}
        >
          <MessageSquare size={13} />
          {post.commentCount === 0
            ? "Comment"
            : `${post.commentCount} ${post.commentCount === 1 ? "comment" : "comments"}`}
        </Button>
      </div>

      {/* Comments panel */}
      {commentsOpen && (
        <div className="mt-2 flex flex-col gap-3">
          <div className="flex flex-col gap-2.5">
            {(commentsStatus === "LoadingFirstPage" ||
              commentsStatus === "LoadingMore") &&
            comments.length === 0 ? (
              <Skeleton className="h-10 w-full" />
            ) : null}
            {comments.map((comment) => (
              <div key={comment._id} className="group flex items-start gap-2.5">
                <Avatar className="h-7 w-7 shrink-0">
                  <AvatarImage src={comment.authorImageUrl} alt={comment.authorName} />
                  <AvatarFallback className="text-[10px]">
                    {comment.authorName.substring(0, 2).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <div className="min-w-0 flex-1 rounded-lg bg-muted/40 px-3 py-2">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-xs font-semibold">
                      {comment.authorName}
                    </span>
                    <span className="shrink-0 text-[10px] text-muted-foreground">
                      {timeAgo(comment.createdAt)}
                    </span>
                    {(isTeacher || comment.authorId === viewerId) && (
                      <button
                        type="button"
                        aria-label="Delete comment"
                        onClick={() =>
                          deleteComment({ commentId: comment._id }).catch(() =>
                            toast.error("Could not delete comment")
                          )
                        }
                        className="ml-auto shrink-0 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100"
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                  <p className="mt-0.5 whitespace-pre-wrap break-words text-sm">
                    {comment.body}
                  </p>
                </div>
              </div>
            ))}
          </div>

          {commentsStatus === "CanLoadMore" && (
            <Button
              variant="outline"
              size="sm"
              className="h-7 w-fit text-xs"
              onClick={() => loadMore(10)}
            >
              Load older comments
            </Button>
          )}

          {canComment && (
            <div className="flex items-end gap-2">
              <Textarea
                value={commentDraft}
                onChange={(e) => setCommentDraft(e.target.value)}
                placeholder="Add a comment…"
                maxLength={2000}
                className="min-h-9 max-h-40 flex-1 resize-none py-2 text-sm"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    handleSendComment();
                  }
                }}
              />
              <Button
                size="icon"
                className={cn("h-9 w-9 shrink-0")}
                disabled={!commentDraft.trim() || sending}
                onClick={handleSendComment}
                aria-label="Send comment"
              >
                <Send size={15} />
              </Button>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
