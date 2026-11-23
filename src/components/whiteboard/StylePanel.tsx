import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useWhiteboardStore } from "@/hooks/useWhiteboardStore";
import { FONT_SIZES, PEN_COLORS, STICKY_COLORS } from "@/lib/whiteboard/types";
import type { Background } from "@/lib/whiteboard/types";
import { isDarkTheme, resolveColor } from "@/lib/whiteboard/render";
import { cn } from "@/lib/utils";

const BACKGROUNDS: { id: Background; label: string; svg: React.ReactNode }[] = [
  {
    id: "plain", label: "Plain",
    svg: <rect x="3" y="3" width="12" height="12" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />,
  },
  {
    id: "dots", label: "Dotted",
    svg: [4, 9, 14].flatMap((x) => [4, 9, 14].map((y) => <circle key={`${x}${y}`} cx={x} cy={y} r="1.1" fill="currentColor" />)),
  },
  {
    id: "grid", label: "Grid",
    svg: <path d="M3 6.5h12M3 11.5h12M6.5 3v12M11.5 3v12" stroke="currentColor" strokeWidth="1.2" fill="none" />,
  },
  {
    id: "lines", label: "Lined",
    svg: <path d="M3 5h12M3 9h12M3 13h12" stroke="currentColor" strokeWidth="1.3" fill="none" />,
  },
];

interface StylePanelProps {
  canDraw: boolean;
  isTeacher: boolean;
  background: Background;
  onBackground: (b: Background) => void;
}

export default function StylePanel({ canDraw, isTeacher, background, onBackground }: StylePanelProps) {
  const tool = useWhiteboardStore((s) => s.tool);
  const color = useWhiteboardStore((s) => s.color);
  const strokeWidth = useWhiteboardStore((s) => s.strokeWidth);
  const fontSize = useWhiteboardStore((s) => s.fontSize);
  const stickyColor = useWhiteboardStore((s) => s.stickyColor);
  const { setColor, setStrokeWidth, setFontSize, setStickyColor } = useWhiteboardStore.getState();

  const dark = isDarkTheme();
  const showStroke = ["pen", "highlighter", "line", "arrow", "rect", "ellipse"].includes(tool);
  const showFont = tool === "text";
  const showSticky = tool === "sticky";
  const showColors = canDraw && tool !== "select" && tool !== "eraser" && tool !== "hand" && tool !== "laser" && !showSticky;

  return (
    <div
      className={cn(
        "pointer-events-auto flex items-center gap-3 rounded-xl border border-border/70 bg-popover/95 px-3 py-2 shadow-lg shadow-black/5 backdrop-blur",
        "max-md:fixed max-md:bottom-[60px] max-md:left-1/2 max-md:z-30 max-md:max-w-[calc(100vw-16px)] max-md:-translate-x-1/2 max-md:overflow-x-auto max-md:py-1.5 wb-scroll",
        "md:absolute md:bottom-3 md:left-1/2 md:z-30 md:-translate-x-1/2"
      )}
    >
      {showColors && (
        <div className="flex items-center gap-1.5" role="radiogroup" aria-label="Ink color">
          {PEN_COLORS.map((c) => (
            <Tooltip key={c}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={c === "ink" ? "Ink" : c}
                    aria-pressed={color === c}
                    onClick={() => setColor(c)}
                    className={cn(
                      "size-6 shrink-0 rounded-full border border-black/10 transition-transform hover:scale-110",
                      color === c && "ring-2 ring-ring ring-offset-2 ring-offset-popover"
                    )}
                    style={{ background: resolveColor(c, dark) }}
                  />
                }
              />
              <TooltipContent>{c === "ink" ? "Ink (adapts to theme)" : c}</TooltipContent>
            </Tooltip>
          ))}
        </div>
      )}

      {showSticky && (
        <div className="flex items-center gap-1.5" role="radiogroup" aria-label="Note color">
          {STICKY_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`Note ${c}`}
              aria-pressed={stickyColor === c}
              onClick={() => setStickyColor(c)}
              className={cn(
                "size-6 shrink-0 rounded-md border border-black/10 transition-transform hover:scale-110",
                stickyColor === c && "ring-2 ring-ring ring-offset-2 ring-offset-popover"
              )}
              style={{ background: c }}
            />
          ))}
        </div>
      )}

      {showStroke && canDraw && (
        <>
          <div className="h-6 w-px shrink-0 bg-border" />
          <div className="flex shrink-0 items-center gap-2">
            <span
              className="block shrink-0 rounded-full"
              style={{
                width: Math.max(4, Math.min(18, strokeWidth)),
                height: Math.max(4, Math.min(18, strokeWidth)),
                background: resolveColor(color, dark),
                opacity: tool === "highlighter" ? 0.4 : 1,
              }}
            />
            <input
              type="range"
              min={1}
              max={24}
              step={1}
              value={strokeWidth}
              aria-label="Stroke width"
              onChange={(e) => setStrokeWidth(Number(e.target.value))}
              className="w-24 accent-primary max-md:w-16"
            />
          </div>
        </>
      )}

      {showFont && canDraw && (
        <>
          <div className="h-6 w-px shrink-0 bg-border" />
          <div className="flex shrink-0 items-center gap-0.5 rounded-lg bg-muted p-0.5">
            {FONT_SIZES.map((f) => (
              <button
                key={f.value}
                type="button"
                aria-pressed={fontSize === f.value}
                onClick={() => setFontSize(f.value)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-xs font-semibold transition-colors",
                  fontSize === f.value
                    ? "bg-popover text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
        </>
      )}

      {isTeacher && (
        <>
          <div className="h-6 w-px shrink-0 bg-border max-md:hidden" />
          <div className="flex shrink-0 items-center gap-0.5 rounded-lg bg-muted p-0.5 max-md:hidden" role="radiogroup" aria-label="Board background">
            {BACKGROUNDS.map((b) => (
              <Tooltip key={b.id}>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={`${b.label} background`}
                      aria-pressed={background === b.id}
                      onClick={() => onBackground(b.id)}
                      className={cn(
                        "flex size-7 items-center justify-center rounded-md transition-colors",
                        background === b.id
                          ? "bg-popover text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <svg width="18" height="18" viewBox="0 0 18 18">{b.svg}</svg>
                    </button>
                  }
                />
                <TooltipContent>{b.label}</TooltipContent>
              </Tooltip>
            ))}
          </div>
        </>
      )}

      {!canDraw && (
        <span className="whitespace-nowrap text-xs font-medium text-muted-foreground">
          View only — the teacher locked this board
        </span>
      )}
    </div>
  );
}