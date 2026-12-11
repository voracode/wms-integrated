"use client";

import { Eraser } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type PointerEvent } from "react";

import { Button } from "@/components/ui/button";

/** Drawing surface in canvas pixels; it is displayed scaled to the width of its container. */
const WIDTH = 600;
const HEIGHT = 200;
/** The service accepts at most 150000 characters of data URL; stay clear of the limit. */
const MAX_LENGTH = 140_000;
/**
 * Ink and paper of the exported PNG. A signature is a document, not UI: it has to read as dark on white whatever theme
 * the person who drew it was using, so these two are fixed rather than taken from the theme tokens.
 */
const INK = "black";
const PAPER = "white";
const LINE_WIDTH = 3;

function paintPaper(canvas: HTMLCanvasElement | null): void {
  const context = canvas?.getContext("2d");
  if (!context) return;
  context.fillStyle = PAPER;
  context.fillRect(0, 0, WIDTH, HEIGHT);
}

interface Props {
  /** Called with the PNG data URL after every stroke, and with null once the pad is empty or the drawing cannot be kept. */
  onChange: (dataUrl: string | null) => void;
  disabled?: boolean;
}

/**
 * A signature pad: draw with a mouse, a finger or a pen (pointer events cover all three; the browser's own scrolling is
 * switched off on the canvas so a stroke never scrolls the page). The drawing is exported as a PNG data URL and, if it
 * would be too large, scaled down until it fits.
 */
export function SignaturePad({ onChange, disabled }: Props) {
  const t = useTranslations("outbound.manifests.signature");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [signed, setSigned] = useState(false);
  const [tooLarge, setTooLarge] = useState(false);

  // A fresh pad is blank paper, so that an exported image never has a transparent background.
  useEffect(() => {
    paintPaper(canvasRef.current);
  }, []);

  const point = (event: PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: ((event.clientX - rect.left) * WIDTH) / rect.width, y: ((event.clientY - rect.top) * HEIGHT) / rect.height };
  };

  const begin = (event: PointerEvent<HTMLCanvasElement>) => {
    if (disabled) return;
    const context = event.currentTarget.getContext("2d");
    if (!context) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drawing.current = true;
    const start = point(event);
    last.current = start;
    context.fillStyle = INK;
    context.beginPath();
    context.arc(start.x, start.y, LINE_WIDTH / 2, 0, Math.PI * 2);
    context.fill();
  };

  const move = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current || !last.current) return;
    const context = event.currentTarget.getContext("2d");
    if (!context) return;
    const next = point(event);
    context.strokeStyle = INK;
    context.lineWidth = LINE_WIDTH;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.beginPath();
    context.moveTo(last.current.x, last.current.y);
    context.lineTo(next.x, next.y);
    context.stroke();
    last.current = next;
  };

  const finish = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    drawing.current = false;
    last.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);

    const canvas = event.currentTarget;
    let url = canvas.toDataURL("image/png");
    // Too large to store: redraw at a smaller size until it fits (a signature stays legible far below 600 x 200).
    let scale = 1;
    while (url.length > MAX_LENGTH && scale > 0.2) {
      scale *= 0.75;
      const copy = document.createElement("canvas");
      copy.width = Math.round(WIDTH * scale);
      copy.height = Math.round(HEIGHT * scale);
      const context = copy.getContext("2d");
      if (!context) break;
      context.fillStyle = PAPER;
      context.fillRect(0, 0, copy.width, copy.height);
      context.drawImage(canvas, 0, 0, copy.width, copy.height);
      url = copy.toDataURL("image/png");
    }
    if (url.length > MAX_LENGTH) {
      setTooLarge(true);
      setSigned(false);
      onChange(null);
      return;
    }
    setTooLarge(false);
    setSigned(true);
    onChange(url);
  };

  const clear = () => {
    paintPaper(canvasRef.current);
    setSigned(false);
    setTooLarge(false);
    onChange(null);
  };

  return (
    <div className="space-y-2">
      <canvas
        ref={canvasRef}
        width={WIDTH}
        height={HEIGHT}
        role="img"
        aria-label={t("label")}
        onPointerDown={begin}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={finish}
        className="aspect-[3/1] w-full max-w-xl cursor-crosshair touch-none rounded-lg border-2 border-dashed border-input"
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" className="min-h-11" onClick={clear} disabled={disabled || (!signed && !tooLarge)}>
          <Eraser aria-hidden />
          {t("clear")}
        </Button>
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {tooLarge ? t("tooLarge") : signed ? t("captured") : t("hint")}
        </p>
      </div>
    </div>
  );
}
