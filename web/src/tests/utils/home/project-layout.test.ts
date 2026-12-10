import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const page = readFileSync(
  new URL("../../../pages/home/canvas-list/index.tsx", import.meta.url),
  "utf8",
);
const shared = readFileSync(
  new URL("../../../pages/drama/shared-list.tsx", import.meta.url),
  "utf8",
);
const styles = readFileSync(
  new URL("../../../pages/home/canvas-list/embedded-projects.css", import.meta.url),
  "utf8",
);

describe("RainMind 项目布局", () => {
  test("共享页使用独立空状态并保留原访问权限", () => {
    expect(shared).toContain('"还没有共享项目"');
    expect(shared).toContain('"shared-empty"');
    expect(page).toContain(
      'const sharedScope = scope === "shared-canvas" || scope === "shared-drama"',
    );
    expect(shared).toContain('item.role === "editor"');
  });
  test("导入位于搜索之前，经典画布工具栏保持可访问", () => {
    expect(page.indexOf("<ImportCanvasButton", page.indexOf("const toolbar"))).toBeLessThan(
      page.indexOf("<AssetSearch", page.indexOf("const toolbar")),
    );
    expect(page).toContain("toolbar={toolbar}");
  });
  test("栅格依据内容宽度，空状态靠近内容顶部", () => {
    expect(styles).toContain("container-type: inline-size");
    expect(styles).toContain("clamp(56px, 10vh, 104px)");
    expect(styles).not.toContain("border-bottom");
  });
});
