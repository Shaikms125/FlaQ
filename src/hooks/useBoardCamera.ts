import type { MutableRefObject } from "react";
import type { BoardElement, Camera } from "@/lib/whiteboard/types";
import { MAX_ZOOM, MIN_ZOOM } from "@/lib/whiteboard/types";
import { elementBounds, unionBounds } from "@/lib/whiteboard/geometry";
import { useWhiteboardStore } from "@/hooks/useWhiteboardStore";

interface CameraDeps {
  camRef: MutableRefObject<Camera>;
  sizeRef: MutableRefObject<{ w: number; h: number }>;
  elementsRef: MutableRefObject<BoardElement[]>;
  hiddenRef: MutableRefObject<Set<string>>;
  markDirty: () => void;
  scheduleCamera: () => void;
}

/** Zoom/pan maths shared by the wheel handler, keyboard shortcuts and toolbar API. */
export function useBoardCamera({
  camRef, sizeRef, elementsRef, hiddenRef, markDirty, scheduleCamera,
}: CameraDeps) {
  const applyZoom = (nz: number, px: number, py: number) => {
    const cam = camRef.current;
    const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nz));
    cam.x = px - (px - cam.x) * (zoom / cam.zoom);
    cam.y = py - (py - cam.y) * (zoom / cam.zoom);
    cam.zoom = zoom;
    useWhiteboardStore.getState().setZoom(zoom);
    useWhiteboardStore.getState().setFollow(false);
    scheduleCamera();
    markDirty();
  };

  const zoomBy = (factor: number) => {
    const { w, h } = sizeRef.current;
    applyZoom(camRef.current.zoom * factor, w / 2, h / 2);
  };

  const resetZoom = () => {
    const { w, h } = sizeRef.current;
    applyZoom(1, w / 2, h / 2);
  };

  const fitContent = () => {
    const els = elementsRef.current.filter((e) => !hiddenRef.current.has(e._id));
    const bounds = unionBounds(els.map((e) => elementBounds(e)));
    const { w, h } = sizeRef.current;
    if (!bounds || w === 0) {
      camRef.current = { x: w / 2, y: h / 2, zoom: 1 };
    } else {
      const bw = Math.max(50, bounds.maxX - bounds.minX);
      const bh = Math.max(50, bounds.maxY - bounds.minY);
      const zoom = Math.max(MIN_ZOOM, Math.min(2, Math.min(w / bw, h / bh) * 0.85));
      camRef.current = {
        x: w / 2 - ((bounds.minX + bounds.maxX) / 2) * zoom,
        y: h / 2 - ((bounds.minY + bounds.maxY) / 2) * zoom,
        zoom,
      };
    }
    useWhiteboardStore.getState().setZoom(camRef.current.zoom);
    scheduleCamera();
    markDirty();
  };

  return { applyZoom, zoomBy, resetZoom, fitContent };
}