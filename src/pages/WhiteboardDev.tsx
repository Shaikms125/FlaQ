/**
 * DEV-ONLY harness: runs the full whiteboard workspace against local state
 * with a simulated collaborator, so the canvas can be tested without auth.
 * Route: /dev/whiteboard (never registered in production builds).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import WhiteboardWorkspace from "@/components/whiteboard/WhiteboardWorkspace";
import type {
  Background, BoardElement, ElementInput, PresenceUser,
} from "@/lib/whiteboard/types";
import { newClientId } from "@/lib/whiteboard/types";
import { shiftElement } from "@/lib/whiteboard/geometry";

const ME = {
  _id: "u_teacher",
  name: "Shayekh (You)",
  color: "#1971c2",
  role: "teacher" as const,
};

function seedElements(): BoardElement[] {
  const base = { createdBy: "u_teacher", createdAt: Date.now(), opacity: 1 };
  const wave: number[] = [];
  for (let i = 0; i <= 60; i++) {
    wave.push(-320 + i * 4, 120 + Math.sin(i / 5) * 28);
  }
  return [
    { ...base, _id: "s1", clientId: "seed_1", type: "text", x: -320, y: -220, text: "Collaborative Whiteboard", fontSize: 36, color: "ink", strokeWidth: 1 },
    { ...base, _id: "s2", clientId: "seed_2", type: "text", x: -320, y: -165, text: "Draw together in real time — pen, shapes, notes & laser.", fontSize: 16, color: "#1971c2", strokeWidth: 1 },
    { ...base, _id: "s3", clientId: "seed_3", type: "rect", x: -320, y: -110, w: 200, h: 120, color: "#2f9e44", strokeWidth: 3 },
    { ...base, _id: "s4", clientId: "seed_4", type: "ellipse", x: -60, y: -110, w: 140, h: 120, color: "#e03131", strokeWidth: 3 },
    { ...base, _id: "s5", clientId: "seed_5", type: "arrow", x: -110, y: -50, x2: -70, y2: -50, color: "ink", strokeWidth: 3 },
    { ...base, _id: "s6", clientId: "seed_6", type: "sticky", x: 140, y: -140, w: 180, h: 180, text: "Try the tools on the left!\n\nDouble-click me to edit.", fontSize: 16, color: "#fff9b1", strokeWidth: 1 },
    { ...base, _id: "s7", clientId: "seed_7", type: "stroke", points: wave, color: "#6741d9", strokeWidth: 3 },
    { ...base, _id: "s8", clientId: "seed_8", type: "text", x: -320, y: 170, text: "y = sin(x) — live stroke from a teammate appears below", fontSize: 16, color: "ink", strokeWidth: 1 },
  ];
}

export default function WhiteboardDev() {
  const [elements, setElements] = useState<BoardElement[]>(seedElements);
  const [title, setTitle] = useState("Dev Sandbox — Physics 101");
  const [isLocked, setIsLocked] = useState(false);
  const [background, setBackground] = useState<Background>("dots");
  const [presences, setPresences] = useState<PresenceUser[]>([]);
  const lockedRef = useRef(isLocked);
  useEffect(() => {
    lockedRef.current = isLocked;
  }, [isLocked]);

  // Simulated collaborator: orbits cursor, periodically draws a live stroke.
  useEffect(() => {
    let t = 0;
    let strokePhase = -1;
    let strokePoints: number[] = [];
    const interval = setInterval(() => {
      t += 0.1;
      const cx = 60 + Math.cos(t / 2) * 160;
      const cy = 260 + Math.sin(t / 2) * 60;
      let liveStroke: PresenceUser["liveStroke"] = null;

      if (!lockedRef.current) {
        const cycle = t % 12;
        if (cycle >= 6 && cycle < 8) {
          if (strokePhase < 0) {
            strokePhase = 0;
            strokePoints = [];
          }
          strokePhase += 1;
          const px = -320 + strokePhase * 8;
          const py = 260 + Math.sin(strokePhase / 4) * 30;
          strokePoints.push(px, py);
          liveStroke = { points: [...strokePoints], color: "#2f9e44", strokeWidth: 3, opacity: 1 };
        } else if (strokePhase >= 0 && cycle >= 8) {
          const pts = [...strokePoints];
          strokePhase = -1;
          strokePoints = [];
          setElements((els) => [
            ...els,
            {
              _id: `remote_${Date.now()}`, clientId: newClientId(),
              type: "stroke", points: pts, color: "#2f9e44", strokeWidth: 3, opacity: 1,
              createdBy: "u_student", createdAt: Date.now(),
            },
          ]);
        }
      }

      setPresences([
        {
          userId: "u_student",
          name: "Ayesha Rahman",
          color: "#2f9e44",
          role: "student",
          tool: liveStroke ? "pen" : "select",
          cursor: { x: cx, y: cy },
          camera: null,
          liveStroke,
          laser: null,
          lastSeen: Date.now(),
        },
      ]);
    }, 100);
    return () => clearInterval(interval);
  }, []);

  const onCommit = useCallback((els: ElementInput[]) => {
    setElements((prev) => [
      ...prev,
      ...els.map((e, i) => ({
        ...e,
        _id: `local_${e.clientId}`,
        createdBy: ME._id,
        createdAt: Date.now() + i,
      })),
    ]);
  }, []);

  const onMove = useCallback((ids: string[], dx: number, dy: number) => {
    const set = new Set(ids);
    setElements((prev) => prev.map((e) => (set.has(e._id) ? shiftElement(e, dx, dy) : e)));
  }, []);

  const onDelete = useCallback((ids: string[]) => {
    const set = new Set(ids);
    setElements((prev) => prev.filter((e) => !set.has(e._id)));
  }, []);

  const onEditText = useCallback((id: string, text: string) => {
    setElements((prev) =>
      prev
        .map((e) => (e._id === id ? { ...e, text } : e))
        .filter((e) => !(e._id === id && e.type === "text" && !text.trim()))
    );
  }, []);

  const onPresence = useCallback(() => {}, []);

  return (
    <WhiteboardWorkspace
      board={{ _id: "dev_board", classId: "dev_class", title, isLocked, background }}
      elements={elements}
      presences={presences}
      me={ME}
      canUndo={false}
      canRedo={false}
      onUndo={() => toast.info("Undo needs a live board in the dev sandbox")}
      onRedo={() => toast.info("Redo needs a live board in the dev sandbox")}
      onCommit={onCommit}
      onMove={onMove}
      onDelete={onDelete}
      onEditText={onEditText}
      onPresence={onPresence}
      onRename={setTitle}
      onToggleLock={() => setIsLocked((l) => !l)}
      onBackground={setBackground}
      onClear={() => setElements([])}
      onDeleteBoard={() => toast.info("Delete board is disabled in the dev sandbox")}
    />
  );
}