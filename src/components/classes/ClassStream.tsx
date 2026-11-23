import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useQuery } from "convex/react";
import { Megaphone } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { PostPayload, StreamItem } from "../../../convex/stream";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { PostCard } from "@/components/classes/PostCard";
import { PollCard } from "@/components/classes/PollCard";
import { QuizStreamCard } from "@/components/classes/QuizStreamCard";
import { cn } from "@/lib/utils";

type StreamFilter = "all" | "posts" | "polls" | "quizzes";

const FILTERS: { value: StreamFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "posts", label: "Posts" },
  { value: "polls", label: "Polls" },
  { value: "quizzes", label: "Quizzes" },
];

// One subscribed page of the stream. The first page (before === undefined)
// stays subscribed forever, so new posts/polls appear at the top of the
// feed reactively; deeper pages are frozen snapshots at the cursor where
// they were loaded.
function StreamPage({
  classId,
  filter,
  before,
  renderItem,
  onPage,
}: {
  classId: Id<"classes">;
  filter: StreamFilter;
  before: number | undefined;
  renderItem: (item: StreamItem, viewerId: Id<"users">) => ReactNode;
  onPage: (
    cursor: number | undefined,
    info: { hasMore: boolean; nextBefore: number | undefined; count: number }
  ) => void;
}) {
  const result = useQuery(api.stream.getStream, { classId, filter, before });

  useEffect(() => {
    if (result) {
      onPage(before, {
        hasMore: result.hasMore,
        nextBefore: result.nextBefore,
        count: result.items.length + result.pinned.length,
      });
    }
  }, [result, before, onPage]);

  if (result === undefined) {
    return (
      <>
        <Skeleton className="h-40 w-full rounded-xl" />
        <Skeleton className="h-28 w-full rounded-xl" />
        <Skeleton className="h-32 w-full rounded-xl" />
      </>
    );
  }

  return (
    <>
      {result.pinned.map((post) => (
        <div key={`pinned-${post._id}`}>
          {renderItem(
            { kind: "post", id: post._id, createdAt: post.createdAt, post },
            result.viewerId
          )}
        </div>
      ))}
      {result.items.map((item) => (
        <div key={`${item.kind}-${item.id}`}>
          {renderItem(item, result.viewerId)}
        </div>
      ))}
    </>
  );
}

interface ClassStreamProps {
  classId: Id<"classes">;
  isTeacher: boolean;
  studentsCanComment: boolean;
  onEditPost: (post: PostPayload) => void;
}

export function ClassStream({
  classId,
  isTeacher,
  studentsCanComment,
  onEditPost,
}: ClassStreamProps) {
  const [filter, setFilter] = useState<StreamFilter>("all");
  const [pages, setPages] = useState<(number | undefined)[]>([undefined]);
  const [pageInfo, setPageInfo] = useState<
    Map<
      number | undefined,
      { hasMore: boolean; nextBefore: number | undefined; count: number }
    >
  >(new Map());

  const canComment = isTeacher || studentsCanComment;

  // useCallback so StreamPage's onPage identity stays stable across
  // renders (it is an effect dependency there).
  const handlePage = useCallback(
    (
      cursor: number | undefined,
      info: { hasMore: boolean; nextBefore: number | undefined; count: number }
    ) => {
      setPageInfo((prev) => {
        const next = new Map(prev);
        next.set(cursor, {
          hasMore: info.hasMore,
          nextBefore: info.nextBefore,
          count: info.count,
        });
        return next;
      });
    },
    []
  );

  const changeFilter = (next: StreamFilter) => {
    if (next === filter) return;
    setFilter(next);
    setPages([undefined]);
    setPageInfo(new Map());
  };

  const lastCursor = pages[pages.length - 1];
  const lastInfo = pageInfo.get(lastCursor);
  const hasMore = lastInfo?.hasMore ?? false;

  const loadMore = () => {
    if (!hasMore || lastInfo?.nextBefore === undefined) return;
    setPages((prev) => [...prev, lastInfo.nextBefore]);
  };

  const firstPageInfo = pageInfo.get(undefined);
  const isEmpty =
    firstPageInfo !== undefined &&
    pages.length === 1 &&
    firstPageInfo.count === 0 &&
    !firstPageInfo.hasMore;

  const renderItem = (item: StreamItem, vid: Id<"users">) => {
    switch (item.kind) {
      case "post":
        return (
          <PostCard
            post={item.post}
            classId={classId}
            viewerId={vid}
            isTeacher={isTeacher}
            canComment={canComment}
            onEdit={onEditPost}
          />
        );
      case "poll":
        return <PollCard poll={item.poll} isTeacher={isTeacher} />;
      case "quiz":
        return <QuizStreamCard quiz={item.quiz} isTeacher={isTeacher} />;
    }
  };

  return (
    <div>
      {/* Filter chips */}
      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        {FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            onClick={() => changeFilter(f.value)}
            className={cn(
              "rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors",
              filter === f.value
                ? "bg-primary text-primary-foreground"
                : "bg-muted/50 text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
          >
            {f.label}
          </button>
        ))}
      </div>

      {/* Feed */}
      {isEmpty ? (
        <Card className="flex flex-col items-center gap-4 border-dashed bg-muted/20 py-12 text-center">
          <div className="flex size-16 items-center justify-center rounded-2xl bg-primary/10">
            <Megaphone className="size-8 text-primary" />
          </div>
          <div>
            <h3 className="text-lg font-semibold">No activity yet</h3>
            <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
              {isTeacher
                ? "Post an announcement or create a poll — it will show up here for the whole class."
                : "When your teacher posts announcements, polls, or quizzes, they will appear here."}
            </p>
          </div>
        </Card>
      ) : (
        <div className="flex flex-col gap-3">
          {pages.map((cursor) => (
            <StreamPage
              key={cursor ?? "first"}
              classId={classId}
              filter={filter}
              before={cursor}
              renderItem={renderItem}
              onPage={handlePage}
            />
          ))}

          {hasMore && (
            <div className="flex justify-center pt-1">
              <Button variant="outline" size="sm" onClick={loadMore}>
                Load more
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
