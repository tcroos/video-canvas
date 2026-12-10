import { expect, test } from "bun:test";
import { useEffect, useState } from "react";
import { MemoryRouter, useLocation } from "react-router";

import { AdminOnboardingProvider, useAdminOnboarding } from "@/pages/admin/onboarding/context";
import { useAdminStore } from "@/store/admin";
import { mockAgentApi } from "@/tests/helpers/agent-api";
import { installStaticMotionDom, type DomEnv } from "@/tests/helpers/dom";

function Steps({ enableModel }: { enableModel: () => void }) {
  const { pathname } = useLocation();
  const { start, setChannelGuide, refreshModels } = useAdminOnboarding();
  const [editing, setEditing] = useState(false);
  const channels = pathname.endsWith("/channels");
  useEffect(() => {
    if (!channels) return;
    setChannelGuide({ step: "new-model" });
    return () => setChannelGuide(null);
  }, [channels, setChannelGuide]);

  return (
    <>
      <button data-admin-tour="guide" onClick={(event) => start(event.currentTarget)}>
        新手导航
      </button>
      <button data-admin-tour="assistant">RainMind 助手</button>
      {channels && (
        <button data-admin-tour="new-model" onClick={() => setEditing(true)}>
          新增模型
        </button>
      )}
      {editing && (
        <section data-slot="dialog-content">
          <button
            data-commit
            onClick={() => {
              enableModel();
              refreshModels();
            }}
          >
            启用
          </button>
          <button data-close onClick={() => setEditing(false)}>
            关闭表单
          </button>
        </section>
      )}
    </>
  );
}

async function waitForTitle(dom: DomEnv, title: string) {
  const end = Date.now() + 2000;
  const titleNode = () => dom.win.document.querySelector(".driver-popover-title");
  while (titleNode()?.textContent !== title && Date.now() < end) await dom.flush(25);
  expect(titleNode()?.textContent).toBe(title);
}

test("新手导航可从其他后台页开始，等表单退出后再交接给小镜", async () => {
  const dom = await installStaticMotionDom();
  const originalAbortController = globalThis.AbortController;
  const originalDOMRect = globalThis.DOMRect;
  globalThis.AbortController = dom.win.AbortController;
  globalThis.DOMRect = dom.win.DOMRect;
  const layout = dom.win.HTMLElement.prototype;
  layout.getClientRects = () => [new dom.win.DOMRect(40, 40, 60, 24)] as unknown as DOMRectList;
  let ready = false;
  const restore = mockAgentApi({
    getAgentModels: async () => (ready ? [{ key: "agent", name: "Agent" }] : []),
  });
  const selector = (query: string) => dom.win.document.querySelector(query);
  const next = () => dom.click(selector(".driver-popover-next-btn"));
  const view = await dom.mount(
    <MemoryRouter initialEntries={["/admin/settings/storage"]}>
      <AdminOnboardingProvider revealed userId={19}>
        <Steps
          enableModel={() => {
            ready = true;
          }}
        />
      </AdminOnboardingProvider>
    </MemoryRouter>,
  );
  try {
    await dom.click(selector('[data-admin-tour="guide"]'));
    await waitForTitle(dom, "配置 Agent 模型");
    await next();
    await waitForTitle(dom, "新增 Agent 模型");
    await next();
    await dom.flush(180);
    expect(selector("[data-commit]")).not.toBeNull();
    expect(selector(".driver-popover")).toBeNull();

    await dom.click(selector("[data-commit]"));
    await dom.flush(25);
    expect(selector(".driver-popover")).toBeNull();
    await dom.click(selector("[data-close]"));
    await waitForTitle(dom, "打开 RainMind 助手");
    await next();
    await dom.flush(180);
    expect(useAdminStore.getState().assistantOpen).toBe(true);
    expect(dom.win.localStorage.getItem("vc.admin-agent-onboarding.v1.19")).toBe("completed");
  } finally {
    await view.unmount();
    useAdminStore.getState().setAssistantOpen(false);
    restore();
    globalThis.AbortController = originalAbortController;
    globalThis.DOMRect = originalDOMRect;
    dom.restore();
  }
});
