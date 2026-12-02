import type { RefObject } from "react";
import { isDarkTheme, resolveColor } from "@/lib/whiteboard/render";

interface TextEditorOverlayProps {
  value: string;
  color: string;
  sticky: boolean;
  boxRef: RefObject<HTMLDivElement | null>;
  textRef: RefObject<HTMLTextAreaElement | null>;
  onCommit: () => void;
  onCancel: () => void;
}

/**
 * The floating textarea. Its transform and font size are written directly by the
 * canvas render loop so it stays glued to the world while panning and zooming.
 */
export default function TextEditorOverlay({
  value, color, sticky, boxRef, textRef, onCommit, onCancel,
}: TextEditorOverlayProps) {
  return (
    <div ref={boxRef} className="absolute left-0 top-0 z-20 will-change-transform">
      <textarea
        ref={textRef}
        autoFocus
        defaultValue={value}
        spellCheck={false}
        placeholder={sticky ? "Write a note…" : "Type…"}
        className={
          sticky
            ? "block resize-none overflow-hidden rounded-[4px] border-0 shadow-lg outline-none placeholder:text-black/35"
            : "block min-h-[1.4em] resize-none overflow-hidden rounded-sm bg-transparent outline-dashed outline-1 outline-offset-2 outline-sky-500/70 placeholder:opacity-40"
        }
        style={
          sticky
            ? { background: color, color: "#33322e", fontFamily: "'Roboto Variable', sans-serif" }
            : { color: resolveColor(color, isDarkTheme()), fontFamily: "'Roboto Variable', sans-serif" }
        }
        onFocus={(e) => {
          const len = e.target.value.length;
          e.target.setSelectionRange(len, len);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            onCommit();
          }
          e.stopPropagation();
        }}
        onBlur={onCommit}
      />
      <div className="mt-1.5 w-fit whitespace-nowrap rounded-md border border-border bg-popover/95 px-2 py-0.5 text-[10px] font-medium text-muted-foreground shadow-sm">
        Ctrl+Enter to save · Esc to cancel
      </div>
    </div>
  );
}