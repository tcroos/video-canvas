import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { Logo } from "@/components/brand/logo";

const count = (html: string, needle: string) => html.split(needle).length - 1;

describe("Logo「四瓣火花」", () => {
  test("四片花瓣，各自用品牌渐变取色", () => {
    const out = renderToStaticMarkup(<Logo size={32} />);
    expect(out).toContain('data-slot="logo"');
    expect(count(out, "<path")).toBe(4);
    expect(count(out, "linearGradient")).toBeGreaterThanOrEqual(4);
    expect(out).not.toContain("<rect");
  });

  test("小尺寸与大尺寸都保留四瓣结构", () => {
    const small = renderToStaticMarkup(<Logo size={24} />);
    const big = renderToStaticMarkup(<Logo size={25} />);
    expect(small).toContain('data-variant="small"');
    expect(big).toContain('data-variant="large"');
    expect(count(small, "<path")).toBe(4);
    expect(count(big, "<path")).toBe(4);
  });

  test("bright 用更亮的暖金端", () => {
    const out = renderToStaticMarkup(<Logo bright />);
    expect(out).toContain("linearGradient");
  });

  test("animated 拆成光晕、左、右、合体四层，供加载动画分别驱动", () => {
    const out = renderToStaticMarkup(<Logo size={44} animated />);
    for (const part of ["glow", "left", "right", "beam"]) {
      expect(out).toContain(`data-part="${part}"`);
    }
    expect(out).toContain('data-slot="logo"');
    expect(out).toContain("logo-anim");
  });

  test("animated 每层外面再包一层：退场动画放外层，内层的对焦循环不被打断", () => {
    const out = renderToStaticMarkup(<Logo size={44} animated />);
    for (const part of ["glow", "left", "right", "beam"]) {
      expect(out).toMatch(new RegExp(`<span[^>]*data-part="${part}"[^>]*><svg`));
    }
  });
});
