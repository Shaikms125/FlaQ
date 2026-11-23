import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Lock } from "lucide-react";
import { TooltipProvider } from "@/components/ui/tooltip";
import BoardCanvas from "./BoardCanvas";
import WhiteboardToolbar from "./WhiteboardToolbar";
import WhiteboardTopBar from "./WhiteboardTopBar";
import StylePanel from "./StylePanel";
import ZoomControls from "./ZoomControls";
import { useWhiteboardStore } from "@/hooks/useWhiteboardStore";
import type {
  Background, BoardElement, BoardUser, CanvasApi, ElementInput,
  HistoryOp, PresencePayload, PresenceUser,
} from "@/lib/whiteboard/types";

export interface WorkspaceBoard {
  _id: string;
  classId: string;
  title: string;
  isLocked: boolean;
  background: Background;
}

export interface WhiteboardWorkspaceProps {
  board: WorkspaceBoard;
  elements: BoardElement[];
  presences: PresenceUser[];
  me: BoardUser;
  onCommit: (els: ElementInput[]) => void;
  onMove: (ids: string[], dx: number, dy: number) => void;
  onDelete: (ids: string[]) => void;
  onEditText: (id: string, text: string) => void;
  onPresence: (p: PresencePayload) => void;
  onRename: (title: string) => void;
  onToggleLock: () => void;
  onBackground: (b: Background) => void;
  onClear: () => void;
  onDeleteBoard: () => void;
}

export default function WhiteboardWorkspace(props: WhiteboardWorkspaceProps) {
  const { board, elements, presences, me } = props;
  const apiRef = useRef<CanvasApi | null>(null);
  const undoRef = useRef<HistoryOp[]>([]);
  const redoRef = useRef<HistoryOp[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const elementsRef = useRef(elements);
  useEffect(() => {
    elementsRef.current = elements;
  }, [elements]);

  const isTeacher = me.role === "teacher";
  const canDraw = !board.isLocked || isTeacher;
  const teacherPresent = presences.some((p) => p.role === "teacher");
  const follow = useWhiteboardStore((s) => s.follow);

  // Reset during first render so the canvas mount effect's fit-to-content
  // zoom is not clobbered afterwards (child effects run before parent effects).
  useState(() => {
    useWhiteboardStore.getState().reset();
    return 0;
  });
  useEffect(() => () => useWhiteboardStore.getState().reset(), []);

  useEffect(() => {
    if (follow && !teacherPresent) useWhiteboardStore.getState().setFollow(false);
  }, [follow, teacherPresent]);

  const resolveIds = (clientIds: string[]) => {
    const set = new Set(clientIds);
    return elementsRef.current.filter((e) => set.has(e.clientId)).map((e) => e._id);
  };

  const bump = () => {
    setCanUndo(undoRef.current.length > 0);
    setCanRedo(redoRef.current.length > 0);
  };

  const record = (op: HistoryOp) => {
    undoRef.current.push(op);
    if (undoRef.current.length > 100) undoRef.current.shift();
    redoRef.current = [];
    bump();
  };

  const undo = () => {
    const op = undoRef.current.pop();
    if (!op) return;
    switch (op.kind) {
      case "add": {
        const ids = resolveIds(op.clientIds);
        if (ids.length > 0) props.onDelete(ids);
        break;
      }
      case "delete":
        props.onCommit(op.snapshot);
        break;
      case "move": {
        const ids = resolveIds(op.clientIds);
        if (ids.length > 0) props.onMove(ids, -op.dx, -op.dy);
        break;
      }
      case "text": {
        const id = resolveIds([op.clientId])[0];
        if (id) {
          if (!op.before.trim()) props.onDelete([id]);
          else props.onEditText(id, op.before);
        } else if (op.before.trim()) {
          props.onCommit([{ ...op.snapshot, text: op.before }]);
        }
        break;
      }
    }
    redoRef.current.push(op);
    bump();
  };

  const redo = () => {
    const op = redoRef.current.pop();
    if (!op) return;
    switch (op.kind) {
      case "add":
        props.onCommit(op.snapshot);
        break;
      case "delete": {
        const ids = resolveIds(op.clientIds);
        if (ids.length > 0) props.onDelete(ids);
        break;
      }
      case "move": {
        const ids = resolveIds(op.clientIds);
        if (ids.length > 0) props.onMove(ids, op.dx, op.dy);
        break;
      }
      case "text": {
        const id = resolveIds([op.clientId])[0];
        if (id) {
          if (!op.after.trim()) props.onDelete([id]);
          else props.onEditText(id, op.after);
        } else if (op.after.trim()) {
          props.onCommit([{ ...op.snapshot, text: op.after }]);
        }
        break;
      }
    }
    undoRef.current.push(op);
    bump();
  };

  const handleExport = async () => {
    const ok = await apiRef.current?.exportPNG(board.title);
    if (ok) toast.success("Board exported as PNG");
    else toast.info("Nothing to export yet — draw something first");
  };

  return (
    <TooltipProvider>
      <div className="flex h-dvh flex-col overflow-hidden bg-background">
        <WhiteboardTopBar
          title={board.title}
          classId={board.classId}
          me={me}
          presences={presences}
          isLocked={board.isLocked}
          canUndo={canUndo}
          canRedo={canRedo}
          onUndo={undo}
          onRedo={redo}
          onRename={props.onRename}
          onToggleLock={props.onToggleLock}
          onExport={handleExport}
          onClear={() => {
            props.onClear();
            undoRef.current = [];
            redoRef.current = [];
            bump();
            toast.success("Board cleared");
          }}
          onDeleteBoard={props.onDeleteBoard}
        />
        <div className="relative flex-1 overflow-hidden">
          <BoardCanvas
            elements={elements}
            presences={presences}
            me={me}
            canDraw={canDraw}
            background={board.background}
            onCommit={props.onCommit}
            onMove={props.onMove}
            onDelete={props.onDelete}
            onEditText={props.onEditText}
            onPresence={props.onPresence}
            onHistory={record}
            onUndo={undo}
            onRedo={redo}
            apiRef={apiRef}
          />
          <WhiteboardToolbar canDraw={canDraw} />
          <StylePanel
            canDraw={canDraw}
            isTeacher={isTeacher}
            background={board.background}
            onBackground={props.onBackground}
          />
          <ZoomControls apiRef={apiRef} />
          {board.isLocked && !isTeacher && (
            <div className="pointer-events-none absolute left-1/2 top-3 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full border border-amber-500/30 bg-amber-500/15 px-4 py-1.5 text-xs font-semibold text-amber-700 backdrop-blur dark:text-amber-300">
              <Lock size={12} />
              The teacher locked this board — you can watch and use the laser
            </div>
          )}
        </div>
      </div>
    </TooltipProvider>
  );
}