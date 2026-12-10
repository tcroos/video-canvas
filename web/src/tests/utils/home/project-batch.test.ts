import { describe, expect, test } from "bun:test";
import { runProjectBatch, projectKey } from "../../../utils/home/project-batch";

describe("项目批量操作", () => {
  test("相同 ID 的不同类型项目保持独立", () => {
    expect(projectKey({ kind: "canvas", id: "same" })).not.toBe(
      projectKey({ kind: "classic", id: "same" }),
    );
  });
  test("逐项执行，成功和失败分别返回，失败继续处理后续项目", async () => {
    const calls: string[] = [];
    const items = [
      { kind: "canvas" as const, id: "one" },
      { kind: "classic" as const, id: "two" },
      { kind: "drama" as const, id: "three" },
    ];
    const result = await runProjectBatch(items, async (item) => {
      calls.push(item.id);
      if (item.id === "two") throw new Error("失败");
    });
    expect(calls).toEqual(["one", "two", "three"]);
    expect(result.succeeded.map((item) => item.id)).toEqual(["one", "three"]);
    expect(result.failed.map((item) => item.id)).toEqual(["two"]);
  });
});
