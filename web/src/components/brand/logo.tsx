import { useId, type SVGProps } from "react";

import { cn } from "@/lib/utils";

/** 小于等于这个尺寸（px）时略去光晕，只保留实心花瓣，缩小后更清晰 */
const SMALL_MAX = 24;

/**
 * RainMind 品牌图标「四瓣火花」：四片橙金色花瓣围绕中心，象征灵感的迸发。
 * 图形与浏览器图标（public/favicon.svg、RainMind 的 icon.svg）同源，viewBox 0 0 100 100。
 */
const PETALS = {
  tl: "M50 2C44 27 27 44 2 50C28 48 44 46 50 2Z",
  tr: "M50 2C56 27 73 44 98 50C72 48 56 46 50 2Z",
  br: "M98 50C73 56 56 73 50 98C52 72 54 56 98 50Z",
  bl: "M50 98C44 73 27 56 2 50C28 52 44 54 50 98Z",
} as const;

type PetalKey = keyof typeof PETALS;

/** 每片花瓣的渐变：从左上的暖橙、右上浅金、右下橙红到左下橙金，形成四瓣火花的光感 */
const PETAL_STOPS: Record<PetalKey, [string, string]> = {
  tl: ["#FF7937", "#F04416"],
  tr: ["#FFE0A2", "#FFB84D"],
  br: ["#FF6428", "#F04416"],
  bl: ["#FF8A39", "#F34B1B"],
};

type LogoProps = Omit<SVGProps<SVGSVGElement>, "viewBox" | "width" | "height"> & {
  size?: number;
  bright?: boolean;
  animated?: boolean;
};

/** 单瓣的线性渐变：两端口径一致，供每片花瓣分别取色 */
function PetalGradient({ id, from, to }: { id: string; from: string; to: string }) {
  return (
    <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stopColor={from} />
      <stop offset="1" stopColor={to} />
    </linearGradient>
  );
}

/**
 * RainMind 品牌图标。四片花瓣都用品牌渐变；动画版拆成光晕 + 左两瓣 + 右两瓣 + 合体四层，
 * 兼容加载层「开镜 · 对焦 · 光铺开」的 data-part 结构（glow / left / right / beam）。
 * @param size 边长（px）
 * @param bright 强调亮色（登录页暗底等），此处沿用暖金渐变的亮端
 * @param animated 拆成四层供 index.css 的 logo-anim-* 动画分别驱动
 */
export function Logo({
  size = 32,
  bright = false,
  animated = false,
  className,
  ...props
}: LogoProps) {
  const uid = useId();
  const lightEnd = bright ? "#FFE0A2" : PETAL_STOPS.tr[0];

  const petals = (keys: PetalKey[], idPrefix: string) =>
    keys.map((key) => (
      <path key={`${idPrefix}-${key}`} d={PETALS[key]} fill={`url(#${idPrefix}-${key})`} />
    ));

  const defs = (idPrefix: string, keys: PetalKey[]) => (
    <defs>
      {keys.map((key) => {
        const [from, to] = key === "tr" && bright ? [lightEnd, "#FFD27A"] : PETAL_STOPS[key];
        return <PetalGradient key={`${idPrefix}-${key}`} id={`${idPrefix}-${key}`} from={from} to={to} />;
      })}
    </defs>
  );

  if (animated) {
    const layer = "absolute inset-0 size-full overflow-visible";
    const leftKeys: PetalKey[] = ["tl", "bl"];
    const rightKeys: PetalKey[] = ["tr", "br"];
    return (
      <span
        aria-hidden="true"
        data-slot="logo"
        className={cn("logo-anim relative inline-block shrink-0", className)}
        style={{ width: size, height: size }}
      >
        <span data-part="glow" className={layer}>
          <svg viewBox="0 0 100 100" className={cn(layer, "blur-[6px]")}>
            {defs(`${uid}-g`, ["tl", "tr", "br", "bl"])}
            <g opacity="0.7">{petals(["tl", "tr", "br", "bl"], `${uid}-g`)}</g>
          </svg>
        </span>
        <span data-part="left" className={layer}>
          <svg viewBox="0 0 100 100" className={layer}>
            {defs(`${uid}-l`, leftKeys)}
            {petals(leftKeys, `${uid}-l`)}
          </svg>
        </span>
        <span data-part="right" className={layer}>
          <svg viewBox="0 0 100 100" className={layer}>
            {defs(`${uid}-r`, rightKeys)}
            {petals(rightKeys, `${uid}-r`)}
          </svg>
        </span>
        <span data-part="beam" className={layer}>
          <svg viewBox="0 0 100 100" className={layer}>
            {petals(["tl", "tr", "br", "bl"], `${uid}-b`)}
            {defs(`${uid}-b`, ["tl", "tr", "br", "bl"])}
          </svg>
        </span>
      </span>
    );
  }

  const allKeys: PetalKey[] = ["tl", "tr", "br", "bl"];
  return (
    <svg
      viewBox="0 0 100 100"
      width={size}
      height={size}
      aria-hidden="true"
      data-slot="logo"
      data-variant={size <= SMALL_MAX ? "small" : "large"}
      className={cn("shrink-0", className)}
      {...props}
    >
      {defs(`${uid}-p`, allKeys)}
      {petals(allKeys, `${uid}-p`)}
    </svg>
  );
}
