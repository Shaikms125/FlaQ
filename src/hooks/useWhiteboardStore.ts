import { create } from "zustand";
import type { Tool } from "@/lib/whiteboard/types";
import { PEN_COLORS, STICKY_COLORS } from "@/lib/whiteboard/types";

interface WhiteboardState {
  tool: Tool;
  color: string;
  strokeWidth: number;
  fontSize: number;
  stickyColor: string;
  selectedId: string | null;
  follow: boolean;
  zoom: number;
  setTool: (tool: Tool) => void;
  setColor: (color: string) => void;
  setStrokeWidth: (w: number) => void;
  setFontSize: (s: number) => void;
  setStickyColor: (c: string) => void;
  setSelectedId: (id: string | null) => void;
  setFollow: (f: boolean) => void;
  setZoom: (z: number) => void;
  reset: () => void;
}

const initial = {
  tool: "pen" as Tool,
  color: PEN_COLORS[0] as string,
  strokeWidth: 3,
  fontSize: 24,
  stickyColor: STICKY_COLORS[0] as string,
  selectedId: null as string | null,
  follow: false,
  zoom: 1,
};

export const useWhiteboardStore = create<WhiteboardState>((set) => ({
  ...initial,
  setTool: (tool) =>
    set((s) => ({
      tool,
      selectedId: tool === "select" ? s.selectedId : null,
    })),
  setColor: (color) => set({ color }),
  setStrokeWidth: (strokeWidth) => set({ strokeWidth }),
  setFontSize: (fontSize) => set({ fontSize }),
  setStickyColor: (stickyColor) => set({ stickyColor }),
  setSelectedId: (selectedId) => set({ selectedId }),
  setFollow: (follow) => set({ follow }),
  setZoom: (zoom) => set({ zoom }),
  reset: () => set({ ...initial }),
}));