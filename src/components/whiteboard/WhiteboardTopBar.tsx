import { useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowLeft, Undo2, Redo2, Lock, LockOpen, Download, MoreHorizontal,
  LocateFixed, Trash2, Keyboard, Eraser, Pencil,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useWhiteboardStore } from "@/hooks/useWhiteboardStore";
import PresenceBar from "./PresenceBar";
import type { BoardUser, PresenceUser } from "@/lib/whiteboard/types";
import { cn } from "@/lib/utils";

const SHORTCUTS: [string, string][] = [
  ["V", "Select & move"], ["P", "Pen"], ["H", "Highlighter"], ["E", "Eraser"],
  ["L", "Line"], ["A", "Arrow"], ["R", "Rectangle"], ["O", "Ellipse"],
  ["T", "Text"], ["N", "Sticky note"], ["Q", "Laser pointer"],
  ["Space / drag", "Pan canvas"], ["Ctrl + scroll", "Zoom"], ["Scroll", "Pan"],
  ["Ctrl + Z", "Undo"], ["Ctrl + Shift + Z", "Redo"], ["Del", "Delete selection"],
  ["Shift + drag", "Constrain shape"], ["0", "Reset zoom"], ["1", "Fit to content"],
  ["Double-click", "Edit text / note"],
];

interface TopBarProps {
  title: string;
  classId: string;
  me: BoardUser;
  presences: PresenceUser[];
  isLocked: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onRename: (title: string) => void;
  onToggleLock: () => void;
  onExport: () => void;
  onClear: () => void;
  onDeleteBoard: () => void;
}

export default function TopBar(props: TopBarProps) {
  const isTeacher = props.me.role === "teacher";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(props.title);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [confirm, setConfirm] = useState<"clear" | "delete" | null>(null);
  const follow = useFollowState();
  const teacherPresent = props.presences.some((p) => p.role === "teacher");

  const saveTitle = () => {
    setEditing(false);
    const t = draft.trim();
    if (t && t !== props.title) props.onRename(t);
    else setDraft(props.title);
  };

  return (
    <header className="relative z-40 flex h-14 shrink-0 items-center gap-2 border-b border-border/70 bg-popover/95 px-3 backdrop-blur">
      <Tooltip>
        <TooltipTrigger
          render={
            <Button variant="ghost" size="icon-sm" nativeButton={false} render={<Link to={`/classes/${props.classId}`} aria-label="Back to class" />}>
              <ArrowLeft size={17} />
            </Button>
          }
        />
        <TooltipContent>Back to class</TooltipContent>
      </Tooltip>

      <div className="h-6 w-px bg-border" />

      <div className="flex min-w-0 items-center gap-2">
        {editing ? (
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={saveTitle}
            onKeyDown={(e) => {
              if (e.key === "Enter") saveTitle();
              if (e.key === "Escape") { setDraft(props.title); setEditing(false); }
            }}
            maxLength={120}
            aria-label="Board title"
            className="h-8 w-48 rounded-md border border-ring bg-background px-2 text-sm font-semibold outline-none sm:w-64"
          />
        ) : (
          <button
            type="button"
            disabled={!isTeacher}
            onClick={() => { setDraft(props.title); setEditing(true); }}
            className={cn(
              "group flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-sm font-semibold",
              isTeacher && "hover:bg-muted"
            )}
            title={isTeacher ? "Rename board" : undefined}
          >
            <span className="max-w-[38vw] truncate sm:max-w-[280px]">{props.title}</span>
            {isTeacher && <Pencil size={12} className="shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />}
          </button>
        )}
        {props.isLocked && (
          <Badge variant="secondary" className="shrink-0 gap-1 text-[10px]">
            <Lock size={10} /> Locked
          </Badge>
        )}
      </div>

      <div className="ml-1 flex items-center gap-0.5">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button variant="ghost" size="icon-sm" disabled={!props.canUndo} onClick={props.onUndo} aria-label="Undo">
                <Undo2 size={16} />
              </Button>
            }
          />
          <TooltipContent>Undo · Ctrl+Z</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button variant="ghost" size="icon-sm" disabled={!props.canRedo} onClick={props.onRedo} aria-label="Redo">
                <Redo2 size={16} />
              </Button>
            }
          />
          <TooltipContent>Redo · Ctrl+Shift+Z</TooltipContent>
        </Tooltip>
      </div>

      <div className="flex-1" />

      {!isTeacher && teacherPresent && (
        <Button
          variant={follow.value ? "default" : "outline"}
          size="sm"
          className="gap-1.5 max-sm:hidden"
          onClick={() => follow.set(!follow.value)}
        >
          <LocateFixed size={14} />
          {follow.value ? "Following teacher" : "Follow teacher"}
        </Button>
      )}

      <PresenceBar me={props.me} presences={props.presences} />

      <div className="mx-1 h-6 w-px bg-border max-sm:hidden" />

      {isTeacher && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant={props.isLocked ? "default" : "outline"}
                size="icon-sm"
                onClick={props.onToggleLock}
                aria-label={props.isLocked ? "Unlock board" : "Lock board for students"}
              >
                {props.isLocked ? <Lock size={15} /> : <LockOpen size={15} />}
              </Button>
            }
          />
          <TooltipContent>{props.isLocked ? "Unlock — students can draw" : "Lock — students view only"}</TooltipContent>
        </Tooltip>
      )}

      <Tooltip>
        <TooltipTrigger
          render={
            <Button variant="outline" size="icon-sm" onClick={props.onExport} aria-label="Export as PNG">
              <Download size={15} />
            </Button>
          }
        />
        <TooltipContent>Export as PNG</TooltipContent>
      </Tooltip>

      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Board menu" />}>
          <MoreHorizontal size={17} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          {!isTeacher && teacherPresent && (
            <DropdownMenuItem className="sm:hidden" onClick={() => follow.set(!follow.value)}>
              <LocateFixed size={15} />
              {follow.value ? "Stop following" : "Follow teacher"}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => setShortcutsOpen(true)}>
            <Keyboard size={15} /> Keyboard shortcuts
          </DropdownMenuItem>
          {isTeacher && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setConfirm("clear")}>
                <Eraser size={15} /> Clear board…
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onClick={() => setConfirm("delete")}>
                <Trash2 size={15} /> Delete board…
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
        <DialogContent className="wb-scroll max-h-[80vh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Keyboard shortcuts</DialogTitle>
            <DialogDescription>Work at the speed of thought.</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-1.5">
            {SHORTCUTS.map(([key, label]) => (
              <div key={key} className="flex items-center justify-between rounded-md px-2 py-1 text-sm odd:bg-muted/50">
                <span className="text-muted-foreground">{label}</span>
                <kbd className="rounded-md border border-border bg-muted px-2 py-0.5 font-mono text-[11px] font-semibold">{key}</kbd>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{confirm === "clear" ? "Clear this board?" : "Delete this board?"}</DialogTitle>
            <DialogDescription>
              {confirm === "clear"
                ? "Every drawing, note and shape will be removed for everyone. This cannot be undone."
                : "The board and everything on it will be permanently deleted for the whole class."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>Cancel</Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (confirm === "clear") props.onClear();
                else props.onDeleteBoard();
                setConfirm(null);
              }}
            >
              {confirm === "clear" ? "Clear board" : "Delete board"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </header>
  );
}

function useFollowState() {
  const value = useWhiteboardStore((s) => s.follow);
  const set = useWhiteboardStore((s) => s.setFollow);
  return { value, set };
}