import {
  MousePointer2, Pen, Highlighter, Eraser, Minus, MoveUpRight,
  Square, Circle, Type, StickyNote, Flashlight, Hand,
} from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useWhiteboardStore } from "@/hooks/useWhiteboardStore";
import type { Tool } from "@/lib/whiteboard/types";
import { cn } from "@/lib/utils";

const TOOLS: { id: Tool; icon: typeof Pen; label: string; shortcut: string; draw: boolean }[] = [
  { id: "select", icon: MousePointer2, label: "Select & move", shortcut: "V", draw: false },
  { id: "pen", icon: Pen, label: "Pen", shortcut: "P", draw: true },
  { id: "highlighter", icon: Highlighter, label: "Highlighter", shortcut: "H", draw: true },
  { id: "eraser", icon: Eraser, label: "Eraser", shortcut: "E", draw: true },
  { id: "line", icon: Minus, label: "Line", shortcut: "L", draw: true },
  { id: "arrow", icon: MoveUpRight, label: "Arrow", shortcut: "A", draw: true },
  { id: "rect", icon: Square, label: "Rectangle", shortcut: "R", draw: true },
  { id: "ellipse", icon: Circle, label: "Ellipse", shortcut: "O", draw: true },
  { id: "text", icon: Type, label: "Text", shortcut: "T", draw: true },
  { id: "sticky", icon: StickyNote, label: "Sticky note", shortcut: "N", draw: true },
  { id: "laser", icon: Flashlight, label: "Laser pointer", shortcut: "Q", draw: false },
  { id: "hand", icon: Hand, label: "Pan canvas", shortcut: "Space", draw: false },
];

export default function WhiteboardToolbar({ canDraw }: { canDraw: boolean }) {
  const tool = useWhiteboardStore((s) => s.tool);
  const setTool = useWhiteboardStore((s) => s.setTool);

  return (
    <div
      className={cn(
        "pointer-events-auto flex items-center gap-0.5 rounded-xl border border-border/70 bg-popover/95 p-1 shadow-lg shadow-black/5 backdrop-blur",
        "max-md:fixed max-md:bottom-3 max-md:left-1/2 max-md:z-30 max-md:max-w-[calc(100vw-16px)] max-md:-translate-x-1/2 max-md:overflow-x-auto wb-scroll",
        "md:absolute md:left-3 md:top-1/2 md:z-30 md:-translate-y-1/2 md:flex-col"
      )}
      role="toolbar"
      aria-label="Whiteboard tools"
    >
      {TOOLS.map((t, i) => {
        const disabled = t.draw && !canDraw;
        const active = tool === t.id;
        const Icon = t.icon;
        const sep = i === 4 || i === 10;
        return (
          <div key={t.id} className="contents">
            {sep && (
              <div className="mx-1 h-6 w-px shrink-0 bg-border md:mx-0 md:my-1 md:h-px md:w-6" />
            )}
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={t.label}
                    aria-pressed={active}
                    disabled={disabled}
                    onClick={() => setTool(t.id)}
                    className={cn(
                      "flex size-9 shrink-0 items-center justify-center rounded-lg transition-all",
                      active
                        ? "bg-primary text-primary-foreground shadow-sm"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground",
                      disabled && "cursor-not-allowed opacity-30 hover:bg-transparent"
                    )}
                  >
                    <Icon size={17} strokeWidth={active ? 2.2 : 1.8} />
                  </button>
                }
              />
              <TooltipContent side="right" className="hidden md:block">
                {t.label}
                <kbd className="ml-2 rounded bg-background/20 px-1.5 py-0.5 font-mono text-[10px]">
                  {t.shortcut}
                </kbd>
              </TooltipContent>
            </Tooltip>
          </div>
        );
      })}
    </div>
  );
}