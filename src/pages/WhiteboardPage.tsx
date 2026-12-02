import { Component, useCallback } from "react";
import type { ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { ArrowLeft, Loader2, RotateCcw, WifiOff } from "lucide-react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import WhiteboardWorkspace from "@/components/whiteboard/WhiteboardWorkspace";
import { useYjsBoard } from "@/hooks/useYjsBoard";
import type { Background } from "@/lib/whiteboard/types";

class BoardErrorBoundary extends Component<
  { children: ReactNode; classId: string },
  { hasError: boolean }
> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-dvh flex-col items-center justify-center gap-4 bg-background px-6 text-center">
          <div className="flex size-14 items-center justify-center rounded-2xl bg-muted">
            <WifiOff className="text-muted-foreground" />
          </div>
          <div>
            <h1 className="text-lg font-semibold">This board is unavailable</h1>
            <p className="mt-1 max-w-sm text-sm text-muted-foreground">
              It may have been deleted, you may no longer be a member of this class,
              or the connection dropped.
            </p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => this.setState({ hasError: false })}>
              <RotateCcw size={15} /> Try again
            </Button>
            <Button variant="outline" nativeButton={false} render={<Link to={`/classes/${this.props.classId}`} />}>
              <ArrowLeft size={15} /> Back to class
            </Button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function WhiteboardPage() {
  const { classId, boardId } = useParams<{ classId: string; boardId: Id<"whiteboards"> }>();
  const navigate = useNavigate();

  return (
    <BoardErrorBoundary classId={classId ?? ""}>
      <BoardLoader classId={classId!} boardId={boardId!} navigate={navigate} />
    </BoardErrorBoundary>
  );
}

function BoardLoader({
  classId,
  boardId,
  navigate,
}: {
  classId: string;
  boardId: Id<"whiteboards">;
  navigate: ReturnType<typeof useNavigate>;
}) {
  // Convex holds identity, roles and board metadata; the Yjs websocket holds ink
  // and all ephemeral presence. No element rows are fetched over queries anymore.
  const meta = useQuery(api.boardSync.getBoardMeta, { boardId });
  const me = meta ? { ...meta.me, role: meta.role } : null;
  const yjs = useYjsBoard(boardId, me);

  const renameBoard = useMutation(api.whiteboards.renameBoard);
  const setLocked = useMutation(api.whiteboards.setLocked);
  const setBackground = useMutation(api.whiteboards.setBackground);
  const deleteBoard = useMutation(api.whiteboards.deleteBoard);

  const onRename = useCallback(
    (title: string) => {
      renameBoard({ boardId, title }).catch(() => toast.error("Could not rename board"));
    },
    [renameBoard, boardId]
  );

  const onBackground = useCallback(
    (background: Background) => {
      setBackground({ boardId, background }).catch(() => toast.error("Could not change background"));
    },
    [setBackground, boardId]
  );

  const onDeleteBoard = useCallback(() => {
    deleteBoard({ boardId })
      .then(() => {
        toast.success("Board deleted");
        navigate(`/classes/${classId}`);
      })
      .catch(() => toast.error("Could not delete board"));
  }, [deleteBoard, boardId, classId, navigate]);

  if (meta === undefined || !me) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-3 bg-background">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
        <p className="text-sm font-medium text-muted-foreground">Opening board…</p>
      </div>
    );
  }

  const onToggleLock = () => {
    setLocked({ boardId, isLocked: !meta.board.isLocked }).catch(() =>
      toast.error("Could not update lock")
    );
  };

  return (
    <WhiteboardWorkspace
      board={{
        _id: meta.board._id,
        classId: meta.board.classId,
        title: meta.board.title,
        isLocked: meta.board.isLocked,
        background: meta.board.background,
      }}
      elements={yjs.elements}
      presences={yjs.presences}
      me={me}
      canUndo={yjs.canUndo}
      canRedo={yjs.canRedo}
      warning={yjs.warning}
      onUndo={yjs.undo}
      onRedo={yjs.redo}
      onCommit={yjs.commit}
      onMove={yjs.move}
      onDelete={yjs.remove}
      onEditText={yjs.editText}
      onPresence={yjs.setPresence}
      onRename={onRename}
      onToggleLock={onToggleLock}
      onBackground={onBackground}
      onClear={yjs.clear}
      onDeleteBoard={onDeleteBoard}
    />
  );
}