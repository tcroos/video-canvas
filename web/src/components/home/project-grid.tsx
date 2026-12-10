import { useLayoutEffect, useRef, type ReactNode } from "react";
import { DURATION, EASE_OUT_CSS, PROJECT_ENTRY_STAGGER_MS, STAGGER_MAX } from "@/lib/motion";
import { trustedStudioEvent } from "@/utils/studio-embed";

/** 数据就绪或宿主重新进入列表时，卡片按顺序短距离飞入。 */
export function ProjectGridEntrance({
  children,
  ready = true,
  enabled = true,
  className,
}: {
  children: ReactNode;
  ready?: boolean;
  enabled?: boolean;
  className?: string;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const entered = useRef(false);
  useLayoutEffect(() => {
    if (!enabled || !ready) return;
    const animations: Animation[] = [];
    const enter = () => {
      if (animations.some((animation) => animation.pending || animation.playState === "running"))
        return;
      animations.splice(0).forEach((animation) => animation.cancel());
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      Array.from(grid.current?.children ?? []).forEach((card, index) => {
        if (typeof card.animate !== "function") return;
        animations.push(
          card.animate(
            [
              { opacity: 0, transform: "translate3d(0, 14px, 0) scale(.985)" },
              { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
            ],
            {
              duration: DURATION.slow * 1000,
              delay: Math.min(index, STAGGER_MAX) * PROJECT_ENTRY_STAGGER_MS,
              easing: EASE_OUT_CSS,
              fill: "backwards",
            },
          ),
        );
      });
    };
    const receive = (event: MessageEvent) => {
      if (
        trustedStudioEvent(event) &&
        event.data.type === "NAVIGATE" &&
        event.data.path === "/canvases"
      )
        enter();
    };
    let firstFrame: number | undefined;
    if (!entered.current) {
      enter();
      firstFrame = window.requestAnimationFrame(() => {
        entered.current = true;
      });
    }
    window.addEventListener("message", receive);
    return () => {
      if (firstFrame !== undefined) window.cancelAnimationFrame(firstFrame);
      window.removeEventListener("message", receive);
      animations.forEach((animation) => animation.cancel());
    };
  }, [enabled, ready]);
  return (
    <div ref={grid} className={className ?? "embedded-project-grid"}>
      {children}
    </div>
  );
}
