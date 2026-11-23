import { Maximize, Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useWhiteboardStore } from "@/hooks/useWhiteboardStore";
import type { CanvasApi } from "@/lib/whiteboard/types";
import { cn } from "@/lib/utils";

export default function ZoomControls({ apiRef }: { apiRef: React.MutableRefObject<CanvasApi | null> }) {
  const zoom = useWhiteboardStore((s) => s.zoom);

  return (
    <div
      className={cn(
        "pointer-events-auto flex items-center gap-0.5 rounded-xl border border-border/70 bg-popover/95 p-1 shadow-lg shadow-black/5 backdrop-blur",
        "max-md:fixed max-md:right-2 max-md:top-16 max-md:z-30",
        "md:absolute md:bottom-3 md:right-3 md:z-30"
      )}
      aria-label="Zoom controls"
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <Button variant="ghost" size="icon-sm" onClick={() => apiRef.current?.zoomBy(0.8)} aria-label="Zoom out">
              <Minus size={15} />
            </Button>
          }
        />
        <TooltipContent>Zoom out · −</TooltipContent>
      </Tooltip>
      <button
        type="button"
        onClick={() => apiRef.current?.resetZoom()}
        className="h-8 min-w-14 rounded-md px-1 text-center font-mono text-xs font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        title="Reset zoom to 100%"
      >
        {Math.round(zoom * 100)}%
      </button>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button variant="ghost" size="icon-sm" onClick={() => apiRef.current?.zoomBy(1.25)} aria-label="Zoom in">
              <Plus size={15} />
            </Button>
          }
        />
        <TooltipContent>Zoom in · +</TooltipContent>
      </Tooltip>
      <div className="mx-0.5 h-5 w-px bg-border" />
      <Tooltip>
        <TooltipTrigger
          render={
            <Button variant="ghost" size="icon-sm" onClick={() => apiRef.current?.fitContent()} aria-label="Fit to content">
              <Maximize size={14} />
            </Button>
          }
        />
        <TooltipContent>Fit to content · 1</TooltipContent>
      </Tooltip>
    </div>
  );
}