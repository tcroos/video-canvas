import { describe, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { AdminStats } from "@/api/admin/ai/type";
import { OnboardingSteps } from "@/pages/admin/ai/overview/onboarding-steps";
import { ShareRanking } from "@/pages/admin/ai/overview/share-ranking";
import { AdminOnboardingProvider, useAdminOnboarding } from "@/pages/admin/onboarding/context";
import { mockAgentApi } from "@/tests/helpers/agent-api";
import { useAdminStore } from "@/store/admin";
import { MemoryRouter } from "react-router";
import { installStaticMotionDom } from "@/tests/helpers/dom";
import service from "@/utils/requests/service";

function GuideStatus() {
  const { availability, refreshModels } = useAdminOnboarding();
  return (
    <>
      <output>{availability}</output>
      <button type="button" data-refresh onClick={() => refreshModels()}>
        刷新模型
      </button>
      <OnboardingSteps />
    </>
  );
}

describe("总览 · 小镜新手导航", () => {
  test("手动打开导航时，模型清单复查期间保留总览引导条和按钮", async () => {
    const dom = await installStaticMotionDom();
    let calls = 0;
    let finishRefresh: (models: []) => void = () => {};
    const refresh = new Promise<[]>((resolve) => {
      finishRefresh = resolve;
    });
    const restore = mockAgentApi({
      getAgentModels: () => (++calls === 1 ? Promise.resolve([]) : refresh),
    });
    const view = await dom.mount(
      <MemoryRouter initialEntries={["/admin/ai/overview"]}>
        <AdminOnboardingProvider revealed={false} userId={7}>
          <GuideStatus />
        </AdminOnboardingProvider>
      </MemoryRouter>,
    );
    try {
      const selector = '[data-admin-tour="overview"]';
      const button = view.container.querySelector(selector);
      expect(button?.textContent).toBe("配置 Agent");
      await dom.click(button);
      expect(calls).toBe(2);
      expect(view.container.querySelector(selector) === button).toBe(true);
      expect(view.container.querySelector("output")?.textContent).toBe("empty");
      expect(button?.getAttribute("aria-busy")).toBe("true");
      await dom.act(async () => finishRefresh([]));
      expect(view.container.querySelector(selector) === button).toBe(true);
    } finally {
      await view.unmount();
      restore();
      dom.restore();
    }
  });

  test("启用后提供小镜入口，打开小镜后引导条收起", async () => {
    const dom = await installStaticMotionDom();
    let models: Array<{ key: string; name: string }> = [];
    const restore = mockAgentApi({ getAgentModels: async () => models });
    const view = await dom.mount(
      <MemoryRouter initialEntries={["/admin/ai/overview"]}>
        <AdminOnboardingProvider revealed={false} userId={7}>
          <GuideStatus />
        </AdminOnboardingProvider>
      </MemoryRouter>,
    );
    try {
      const guide = () => view.container.querySelector('[aria-label="开始使用 RainMind 助手"]');
      expect(guide()?.textContent).toContain("配置 Agent");
      expect(guide()?.textContent).not.toContain("Agent 模型已启用");

      dom.win.localStorage.setItem("vc.admin-agent-onboarding.v1.7", "started");
      await view.unmount();
      const pending = await dom.mount(
        <MemoryRouter initialEntries={["/admin/ai/overview"]}>
          <AdminOnboardingProvider revealed={false} userId={7}>
            <GuideStatus />
          </AdminOnboardingProvider>
        </MemoryRouter>,
      );
      try {
        models = [{ key: "agent-1", name: "Agent" }];
        await dom.click(pending.container.querySelector("[data-refresh]"));
        const pendingGuide = () => pending.container.querySelector('[aria-label="开始使用 RainMind 助手"]');
        expect(pendingGuide()?.textContent).toContain("Agent 模型已启用");
        expect(pendingGuide()?.querySelector("button")?.textContent).toBe("打开 RainMind 助手");
        await dom.click(pendingGuide()?.querySelector("button"));
        expect(useAdminStore.getState().assistantOpen).toBe(true);
        expect(pendingGuide()).toBeNull();
        expect(dom.win.localStorage.getItem("vc.admin-agent-onboarding.v1.7")).toBe("completed");
      } finally {
        await pending.unmount();
      }
    } finally {
      useAdminStore.getState().setAssistantOpen(false);
      restore();
      dom.restore();
    }
  });
});

const stats: AdminStats = {
  days: 7,
  daily: [],
  by_model: [
    { model: "a", label: "gpt-image-2.5", count: 75 },
    { model: "b", label: "seed-audio-1.0", count: 25 },
  ],
  by_kind: [{ kind: "image", count: 100 }],
};

const ranking = (s: AdminStats) =>
  renderToStaticMarkup(<ShareRanking stats={s} status="ready" onRetry={() => {}} />);

describe("总览 · 调用排行", () => {
  test("头部给出总调用次数，每行给出次数与占比", () => {
    const out = ranking(stats);
    expect(out).toContain("100");
    expect(out).toContain("gpt-image-2.5");
    expect(out).toContain("75.0%");
    expect(out).toContain("25.0%");
  });

  test("用横向占比条展示，不再画环形图", () => {
    const out = ranking(stats);
    expect(out.match(/data-slot="share-bar"/g)?.length).toBe(2);
    expect(out).not.toContain("recharts-pie");
  });

  test("没有任务时只显示空状态", () => {
    const out = ranking({ ...stats, by_model: [], by_kind: [] });
    expect(out).toContain("这段时间还没有任务");
    expect(out).not.toContain('data-slot="share-bar"');
  });
});

test("总览卡片以内容宽度调整列数，窄卡片的待处理操作可以换行", async () => {
  const dom = await installStaticMotionDom();
  const { default: OverviewPage } = await import("@/pages/admin/ai/overview");
  const get = spyOn(service, "get").mockImplementation(async (url) => {
    if (url.endsWith("/stats")) return stats;
    if (url.endsWith("/overview"))
      return {
        plugins: { total: 1, usable: 1 },
        channels: { total: 1, usable: 1, no_key: 0 },
        models: { total: 3, online: 3, broken: 0, pending: 0 },
        channel_briefs: [],
        todos: [
          {
            id: "update",
            tone: "info",
            text: "New API 视频 v1.1.1 可用，3 个模型还在旧版本",
            action: { kind: "upgrade-plugin" },
          },
        ],
      };
    return [];
  });
  try {
    const view = await dom.mount(
      <MemoryRouter>
        <AdminOnboardingProvider revealed={false} userId={null}>
          <OverviewPage />
        </AdminOnboardingProvider>
      </MemoryRouter>,
    );
    try {
      expect(view.container.querySelector('[aria-label="开始使用 RainMind 助手"]')?.textContent).toContain(
        "配置 Agent",
      );
      const cards = view.container.querySelector('[aria-label="调用与渠道"]');
      expect(cards?.closest(".\\@container\\/overview")).not.toBeNull();
      expect(cards?.classList.contains("@[60rem]/overview:grid-cols-3")).toBe(true);
      expect(cards?.classList.contains("lg:grid-cols-3")).toBe(false);
      const todo = cards?.querySelector('[data-slot="todo-list"]');
      expect(todo?.closest(".\\@container\\/todo")).not.toBeNull();
      expect(
        todo?.querySelector("li button")?.classList.contains("@[18rem]/todo:col-start-3"),
      ).toBe(true);
      expect(todo?.querySelector("li")?.textContent).toContain("3 个模型还在旧版本");
    } finally {
      await view.unmount();
    }
  } finally {
    get.mockRestore();
    dom.restore();
  }
});
