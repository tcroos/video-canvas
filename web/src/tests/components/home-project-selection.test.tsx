import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  ProjectSelection,
  SelectableProject,
  type ProjectActionItem,
} from "@/components/home/project-selection";
import { installDom, type DomEnv } from "@/tests/helpers/dom";

let dom: DomEnv;
beforeAll(async () => {
  dom = await installDom();
});
afterAll(() => dom?.restore());

describe("项目页多选", () => {
  test("点击标题旁入口后选择卡片，取消恢复普通卡片", async () => {
    const item: ProjectActionItem = {
      kind: "canvas",
      id: "test",
      title: "测试项目",
      remove: async () => {},
      export: async () => {},
    };
    const { unmount } = await dom.mount(
      <ProjectSelection items={[item]}>
        <SelectableProject item={item}>
          <span>测试项目</span>
        </SelectableProject>
      </ProjectSelection>,
    );
    const button = (label: string) =>
      dom.win.document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    await dom.act(async () => button("批量操作").click());
    expect(button("选择 测试项目")).not.toBeNull();
    await dom.act(async () => button("选择 测试项目").click());
    expect(button("选择 测试项目").getAttribute("aria-pressed")).toBe("true");
    expect(dom.win.document.body.textContent).toContain("已选 1 项");
    await dom.act(async () => button("退出批量操作").click());
    expect(button("选择 测试项目")).toBeNull();
    await unmount();
  });
});
