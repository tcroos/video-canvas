import type { ReactNode } from "react";
import { motion } from "motion/react";
import { ArrowUpRight, Clapperboard, LayoutGrid, Users, type LucideIcon } from "lucide-react";

import { Logo } from "@/components/brand/logo";
import { TAP_CARD } from "@/lib/motion";
import { cn } from "@/lib/utils";

/** 空会话的文案：标题、副标题、起步建议、底部提示。画布 Agent 用默认的，短剧助手和后台助手传自己的 */
export type AgentEmptyCopy = {
  title: string;
  /** 副标题；不传或 null 不显示（后台助手不放说明文字） */
  subtitle?: string | null;
  starters: ReadonlyArray<{
    icon: LucideIcon;
    /** 填入输入框的提示词。 */
    text: string;
    /** 快捷入口标题，缺省时展示提示词。 */
    label?: string;
    /** 快捷入口产出的内容。 */
    description?: string;
  }>;
  /** 底部的键位提示；null 不显示 */
  hint: ReactNode | null;
};

const DEFAULT_COPY: AgentEmptyCopy = {
  title: "RainMind 助手",
  subtitle: "从当前画布开始创作。生成和删除操作会先请你确认。",
  starters: [
    {
      icon: Clapperboard,
      label: "剧本拆分镜",
      description: "将选中的剧本拆成镜头",
      text: "把选中的剧本拆成分镜",
    },
    {
      icon: Users,
      label: "人物资产清单",
      description: "汇总角色和所需素材",
      text: "整理人物，做一份资产清单",
    },
    {
      icon: LayoutGrid,
      label: "按场景整理画布",
      description: "为相关节点分组和排布",
      text: "把画布按场景整理整齐",
    },
  ],
  hint: null,
};

/** 点快捷入口只填入提示词，用户可以继续编辑后再发送。 */
export function AgentEmpty({
  onStarter,
  copy = DEFAULT_COPY,
  branded = copy === DEFAULT_COPY,
}: {
  onStarter: (text: string) => void;
  copy?: AgentEmptyCopy;
  /** 使用连镜标识及统一的欢迎区布局。 */
  branded?: boolean;
}) {
  return (
    <div className="agent-scroll flex min-h-0 flex-1 flex-col px-5 py-5">
      <div
        className={cn(
          "m-auto flex w-full flex-col",
          branded ? "max-w-88 gap-6" : "items-center gap-1",
        )}
      >
        <div className={cn("flex min-w-0 flex-col items-center text-center", branded && "gap-2.5")}>
          {branded ? (
            <div className="bg-chrome-hover ring-chrome-border grid size-12 place-items-center rounded-2xl ring-1 [corner-shape:squircle]">
              <Logo size={32} />
            </div>
          ) : (
            <div aria-hidden className="agent-orb mb-1 size-10 shrink-0 rounded-full" />
          )}
          <h3
            className={cn(
              "font-semibold tracking-[-0.02em]",
              branded ? "text-lg" : "text-center text-[15px]",
              !copy.subtitle && "mb-4",
            )}
          >
            {copy.title}
          </h3>
          {copy.subtitle && (
            <p
              className={cn(
                "text-muted-foreground",
                branded ? "text-xs leading-relaxed" : "mb-4 text-center text-xs",
              )}
            >
              {copy.subtitle}
            </p>
          )}
        </div>
        <div className={cn("flex w-full flex-col gap-1.5", !branded && "mb-4")}>
          {copy.starters.map(({ icon: Icon, text, label, description }) => (
            <motion.button
              key={text}
              type="button"
              whileTap={TAP_CARD}
              onClick={() => onStarter(text)}
              className={cn(
                "group/starter ring-chrome-border hover:bg-chrome-hover focus-visible:ring-node-ring/60 flex items-center gap-3 rounded-xl px-3 text-left text-[13px] ring-1 outline-none transition-colors duration-120 focus-visible:ring-2",
                branded ? "bg-chrome-hover/50 min-h-12 py-2" : "h-10",
              )}
            >
              <span
                className={cn(
                  "text-muted-foreground grid shrink-0 place-items-center",
                  branded && "bg-chrome-hover ring-chrome-border size-8 rounded-lg ring-1",
                )}
              >
                <Icon aria-hidden className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className={branded ? "block font-medium" : "block truncate"}>
                  {label ?? text}
                </span>
                {description && (
                  <span className="text-muted-foreground block text-[11px] leading-4">
                    {description}
                  </span>
                )}
              </span>
              <ArrowUpRight
                aria-hidden
                className={cn(
                  "text-muted-foreground size-3.5 shrink-0",
                  !branded &&
                    "opacity-0 group-hover/starter:opacity-100 group-focus-visible/starter:opacity-100",
                )}
              />
            </motion.button>
          ))}
        </div>
        {copy.hint !== null && (
          <p className="text-muted-foreground flex items-center gap-1.5 text-[11.5px]">
            {copy.hint}
          </p>
        )}
      </div>
    </div>
  );
}
