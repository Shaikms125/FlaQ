import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import {
  Presentation, Plus, MoreHorizontal, Pencil, Trash2, Users, Shapes, Clock,
} from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const COVERS = [
  "linear-gradient(135deg, #6741d9 0%, #1971c2 100%)",
  "linear-gradient(135deg, #0c8599 0%, #2f9e44 100%)",
  "linear-gradient(135deg, #e8590c 0%, #f59f00 100%)",
  "linear-gradient(135deg, #c2255c 0%, #6741d9 100%)",
  "linear-gradient(135deg, #1971c2 0%, #0c8599 100%)",
  "linear-gradient(135deg, #2f9e44 0%, #f59f00 100%)",
];

function timeAgo(ts: number): string {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(ts).toLocaleDateString();
}

interface ClassBoardsProps {
  classId: Id<"classes">;
  isTeacher: boolean;
}

export function ClassBoards({ classId, isTeacher }: ClassBoardsProps) {
  const boards = useQuery(api.whiteboards.listBoards, { classId });
  const live = useQuery(api.whiteboards.listLiveCounts, { classId });
  const liveByBoard = new Map((live ?? []).map((r) => [r.boardId, r.liveCount]));
  const createBoard = useMutation(api.whiteboards.createBoard);
  const renameBoard = useMutation(api.whiteboards.renameBoard);
  const deleteBoard = useMutation(api.whiteboards.deleteBoard);
  const navigate = useNavigate();

  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<{ id: Id<"whiteboards">; title: string } | null>(null);
  const [deleting, setDeleting] = useState<{ id: Id<"whiteboards">; title: string } | null>(null);

  const handleCreate = async () => {
    const title = newTitle.trim();
    if (!title) return;
    setCreating(true);
    try {
      const id = await createBoard({ classId, title });
      toast.success("Board created");
      setCreateOpen(false);
      setNewTitle("");
      navigate(`/classes/${classId}/board/${id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create board");
    } finally {
      setCreating(false);
    }
  };

  if (boards === undefined) {
    return (
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-52 rounded-xl" />
        ))}
      </div>
    );
  }

  return (
    <div>
      <div className="mb-5 flex items-center justify-between gap-4">
        <p className="text-sm text-muted-foreground">
          Shared canvases for live lessons — draw, explain and annotate together in real time.
        </p>
        {isTeacher && (
          <Button className="shrink-0 gap-2" onClick={() => setCreateOpen(true)}>
            <Plus size={16} /> New board
          </Button>
        )}
      </div>

      {boards.length === 0 ? (
        <Card className="flex flex-col items-center gap-4 border-dashed bg-muted/20 py-16 text-center">
          <div className="flex size-16 items-center justify-center rounded-2xl bg-primary/10">
            <Presentation className="size-8 text-primary" />
          </div>
          <div>
            <h3 className="text-lg font-semibold">No whiteboards yet</h3>
            <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
              {isTeacher
                ? "Create a board and open it with your class — everyone sees every stroke as you draw."
                : "When your teacher starts a whiteboard session, it will appear here."}
            </p>
          </div>
          {isTeacher && (
            <Button className="gap-2" onClick={() => setCreateOpen(true)}>
              <Plus size={16} /> Create your first board
            </Button>
          )}
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {boards.map((board, i) => (
            <Card
              key={board._id}
              className="group cursor-pointer overflow-hidden p-0 transition-all hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-lg"
              onClick={() => navigate(`/classes/${classId}/board/${board._id}`)}
            >
              <div
                className="relative flex h-28 items-center justify-center"
                style={{ background: COVERS[i % COVERS.length] }}
              >
                <svg className="absolute inset-0 size-full opacity-15" aria-hidden>
                  <defs>
                    <pattern id={`dots-${board._id}`} width="18" height="18" patternUnits="userSpaceOnUse">
                      <circle cx="2" cy="2" r="1.2" fill="white" />
                    </pattern>
                  </defs>
                  <rect width="100%" height="100%" fill={`url(#dots-${board._id})`} />
                </svg>
                <Presentation className="size-10 text-white/90 transition-transform group-hover:scale-110" strokeWidth={1.6} />
                {(liveByBoard.get(board._id) ?? 0) > 0 && (
                  <span className="absolute right-2.5 top-2.5 flex items-center gap-1.5 rounded-full bg-black/35 px-2.5 py-1 text-[10px] font-bold text-white backdrop-blur">
                    <span className="relative flex size-1.5">
                      <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-70" />
                      <span className="relative inline-flex size-1.5 rounded-full bg-emerald-400" />
                    </span>
                    {liveByBoard.get(board._id)} live
                  </span>
                )}
                {board.isLocked && (
                  <span className="absolute left-2.5 top-2.5 rounded-full bg-black/35 px-2.5 py-1 text-[10px] font-bold text-white backdrop-blur">
                    Locked
                  </span>
                )}
              </div>
              <div className="flex items-start justify-between gap-2 p-4">
                <div className="min-w-0">
                  <h3 className="truncate font-semibold">{board.title}</h3>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <Clock size={11} /> {timeAgo(board.updatedAt)}
                    </span>
                    <span className="flex items-center gap-1">
                      <Shapes size={11} /> {board.elementCount}
                    </span>
                    <span className="flex items-center gap-1 truncate">
                      <Users size={11} /> {board.creatorName}
                    </span>
                  </div>
                </div>
                {isTeacher && (
                  <div onClick={(e) => e.stopPropagation()}>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button variant="ghost" size="icon-xs" aria-label={`Options for ${board.title}`} />
                        }
                      >
                        <MoreHorizontal size={15} />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-40">
                        <DropdownMenuItem
                          onClick={() => setRenaming({ id: board._id, title: board.title })}
                        >
                          <Pencil size={14} /> Rename
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={() => setDeleting({ id: board._id, title: board.title })}
                        >
                          <Trash2 size={14} /> Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>New whiteboard</DialogTitle>
            <DialogDescription>
              Give this session a name — e.g. "Chapter 4: Derivatives".
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="board-title">Title</Label>
            <Input
              id="board-title"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Untitled board"
              maxLength={120}
              autoFocus
              onKeyDown={(e) => e.key === "Enter" && handleCreate()}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button onClick={handleCreate} disabled={!newTitle.trim() || creating}>
              {creating ? "Creating…" : "Create & open"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={renaming !== null} onOpenChange={(o) => !o && setRenaming(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Rename board</DialogTitle>
          </DialogHeader>
          <Input
            value={renaming?.title ?? ""}
            onChange={(e) => setRenaming((r) => (r ? { ...r, title: e.target.value } : r))}
            maxLength={120}
            autoFocus
            aria-label="Board title"
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenaming(null)}>Cancel</Button>
            <Button
              disabled={!renaming?.title.trim()}
              onClick={() => {
                if (!renaming) return;
                renameBoard({ boardId: renaming.id, title: renaming.title.trim() })
                  .then(() => toast.success("Board renamed"))
                  .catch(() => toast.error("Could not rename board"));
                setRenaming(null);
              }}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deleting !== null} onOpenChange={(o) => !o && setDeleting(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Delete "{deleting?.title}"?</DialogTitle>
            <DialogDescription>
              The board and everything drawn on it will be permanently removed for the whole class.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>Cancel</Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (!deleting) return;
                deleteBoard({ boardId: deleting.id })
                  .then(() => toast.success("Board deleted"))
                  .catch(() => toast.error("Could not delete board"));
                setDeleting(null);
              }}
            >
              Delete board
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default ClassBoards;