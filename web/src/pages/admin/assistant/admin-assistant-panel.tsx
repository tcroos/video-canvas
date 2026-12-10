import type { ReactNode } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { Bot, History, ListChecks, Settings2 } from "lucide-react";

import { MOD } from "@/components/canvas-editor/keys";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAdminPageContext } from "@/hooks/use-admin-page-context";
import { useAgentController } from "@/hooks/use-agent-controller";
import { AgentPanel } from "@/pages/canvas/agent/agent-panel";
import type { AgentEmptyCopy } from "@/pages/canvas/agent/agent-empty";
import { useAdminStore } from "@/store/admin";
import { ASSISTANT_NAME } from "@/constants/agent";
import { ADMIN_SESSION_SCOPE } from "@/store/agent";

import { useAdminOnboarding } from "../onboarding/context";

const NO_NODES: never[] = [];

/** 后台助手共用图片附件托盘，关闭画布专属的插入工具。 */
const FEATURES = { attachments: "images", mentions: false, models: false, skills: false } as const;

/** 后台快捷入口只预填与管理任务相关的提示词。 */
const EMPTY_COPY: AgentEmptyCopy = {
  title: "RainMind 助手",
  starters: [
    {
      icon: Settings2,
      label: "查看当前配置",
      description: "读取当前页面的配置和状态",
      text: "查看当前页面的配置和状态",
    },
    {
      icon: History,
      label: "排查失败任务",
      description: "查看最近失败的任务和运行记录",
      text: "查询最近失败的任务和运行记录",
    },
    {
      icon: ListChecks,
      label: "查看操作审计",
      description: "追踪近期的后台变更",
      text: "查看最近的操作审计",
    },
  ],
  hint: null,
};

/**
 * 后台助手的空画布作用域：复用的画布 Agent 组件（工具行、节点引用、改动摘要、等待条）会取 ReactFlow 的 hook，
 * 后台没有画布，没有这层会整页报「not used ReactFlowProvider」。后台不涉及节点，定位找不到节点，相关按钮是禁用的
 * @param children 后台助手面板
 */
export function AdminCanvasScope({ children }: { children: ReactNode }) {
  return <ReactFlowProvider>{children}</ReactFlowProvider>;
}

/**
 * 后台助手面板：复用画布 Agent 的面板（AgentPanel 的 embedded 形态）和控制器（mode: "admin"）。
 * 模型清单由后台外壳与新手导航共用，会话面板在首次打开时挂载。
 * 页面上下文（当前页面、选中的渠道 / 模型 / 插件）作为输入框里的引用 chip，发送时带上。
 */
export function AdminAssistantPanel() {
  const { models, availability, refreshModels, start } = useAdminOnboarding();
  const page = useAdminPageContext();
  const setOpen = useAdminStore((s) => s.setAssistantOpen);
  const ctl = useAgentController({
    canvasId: ADMIN_SESSION_SCOPE,
    models: models ?? [],
    mode: "admin",
    pageContext: page.context,
  });
  if (availability === "error" && !models?.length) {
    return (
      <div className="grid justify-items-center gap-3 p-6 text-center">
        <p role="status" className="text-sm">
          暂时无法检查 Agent 模型
        </p>
        <Button variant="outline" onClick={() => refreshModels(true)}>
          重试
        </Button>
      </div>
    );
  }
  if (models === null || (!models.length && availability === "loading")) {
    return (
      <div className="grid gap-3 p-4" aria-busy>
        <Skeleton className="h-6 w-32 motion-reduce:animate-none" />
        <Skeleton className="h-24 w-full motion-reduce:animate-none" />
      </div>
    );
  }
  if (models.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
        <span className="bg-muted grid size-10 place-items-center rounded-xl">
          <Bot className="size-5" />
        </span>
        <div className="text-sm font-medium">暂时没有可用的 Agent 模型</div>
        <Button variant="outline" onClick={(event) => start(event.currentTarget)}>
          配置 Agent
        </Button>
      </div>
    );
  }
  return (
    <AdminCanvasScope>
      <AgentPanel
        variant="embedded"
        branded
        label={ASSISTANT_NAME}
        ctl={ctl}
        models={models}
        selection={NO_NODES}
        nodes={NO_NODES}
        refNodes={NO_NODES}
        emptyCopy={EMPTY_COPY}
        features={FEATURES}
        placeholder="描述要调整的配置"
        contextRefs={page.chips}
        onRemoveContextRef={page.remove}
        onClose={() => setOpen(false)}
        closeShortcut={MOD === "⌘" ? "⌘J" : "Ctrl J"}
      />
    </AdminCanvasScope>
  );
}
