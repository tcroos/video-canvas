import { describe, expect, test } from "bun:test";

import { mixWorks, parseWorksScope, worksScopeSearchParams } from "@/utils/home/works";

describe("作品页的范围（地址栏 ?scope=）", () => {
  test("认得全部、个人画布、个人短剧、个人营销片", () => {
    expect(parseWorksScope("all")).toBe("all");
    expect(parseWorksScope("mine")).toBe("mine");
    expect(parseWorksScope("drama")).toBe("drama");
    expect(parseWorksScope("shared-drama")).toBe("shared-drama");
    expect(parseWorksScope("marketing")).toBe("marketing");
  });

  test("没写、写错或已下线的协作画布，都回到个人画布", () => {
    expect(parseWorksScope(null)).toBe("mine");
    expect(parseWorksScope("shared")).toBe("mine");
    expect(parseWorksScope("xx")).toBe("mine");
  });
});

describe("嵌入页作品范围恢复", () => {
  test("从经典画布切回高级画布时，明确写入 mine", () => {
    const params = new URLSearchParams(worksScopeSearchParams("mine", true));
    expect(parseWorksScope(params.get("scope") ?? "classic")).toBe("mine");
  });

  test("进入经典画布时显式分类优先于记住的高级画布", () => {
    const params = new URLSearchParams(worksScopeSearchParams("classic", true));
    expect(parseWorksScope(params.get("scope") ?? "mine")).toBe("classic");
  });

  test("独立站仍可省略默认分类", () => {
    expect(worksScopeSearchParams("mine", false)).toEqual({});
  });
});

describe("「全部」里画布、短剧和营销片混排", () => {
  const canvas = (id: string, updatedAt: string) => ({ id, updatedAt });
  const drama = (id: string, updatedAt: string) => ({ id, updatedAt });
  const project = (id: string, updatedAt: string) => ({ id, updatedAt });

  test("按更新时间从新到旧排，各自带上类型", () => {
    const out = mixWorks(
      [canvas("c1", "2026-10-29T10:00:00Z"), canvas("c2", "2026-10-27T10:00:00Z")],
      [drama("d1", "2026-10-28T10:00:00Z")],
    );
    expect(out.map((work) => `${work.kind}:${work.item.id}`)).toEqual([
      "canvas:c1",
      "drama:d1",
      "canvas:c2",
    ]);
  });

  test("营销片按更新时间插进画布和短剧之间", () => {
    const out = mixWorks(
      [canvas("c1", "2026-10-29T10:00:00Z")],
      [drama("d1", "2026-10-27T10:00:00Z")],
      [project("m1", "2026-10-28T10:00:00Z")],
    );
    expect(out.map((work) => `${work.kind}:${work.item.id}`)).toEqual([
      "canvas:c1",
      "marketing:m1",
      "drama:d1",
    ]);
  });

  test("时间相同时按画布、短剧、营销片的顺序，顺序稳定", () => {
    const out = mixWorks(
      [canvas("c1", "2026-10-28T10:00:00Z")],
      [drama("d1", "2026-10-28T10:00:00Z")],
      [project("m1", "2026-10-28T10:00:00Z")],
    );
    expect(out.map((work) => work.kind)).toEqual(["canvas", "drama", "marketing"]);
  });

  test("时间相同的画布排在短剧前面，顺序稳定", () => {
    const out = mixWorks(
      [canvas("c1", "2026-10-28T10:00:00Z")],
      [drama("d1", "2026-10-28T10:00:00Z")],
    );
    expect(out.map((work) => work.kind)).toEqual(["canvas", "drama"]);
  });

  test("任一边为空时就是另一边", () => {
    expect(mixWorks([], [drama("d1", "2026-10-28T10:00:00Z")])).toHaveLength(1);
    expect(mixWorks([], [])).toEqual([]);
  });
});
