import { driver, type Driver } from "driver.js";
import "driver.js/dist/driver.css";
import { useEffect, useRef } from "react";

import { DURATION, EASE_OUT_CSS, ms } from "@/lib/motion";
import type { GuideStep } from "@/pages/admin/onboarding/steps";
import type { ChannelsPageQuery } from "@/utils/admin/channel-route";

import "./agent-onboarding-tour.css";

/** 引导气泡的实际文案和对应页面锚点。 */
const COPY = {
  intro: ["overview", "配置 Agent 模型", "先启用一个 Agent 模型，让 RainMind 助手可以开始对话。", "去配置"],
  "new-channel": ["new-channel", "新增渠道", "填写供应商的 Base URL 和 API Key。", "新增渠道"],
  key: ["key", "设置 API Key", "使用渠道凭证表单保存 API Key。", "设置 Key"],
  "enable-channel": [
    "enable-channel",
    "启用渠道",
    "先启用渠道，才能让 RainMind 助手使用其中的 Agent 模型。",
    "启用渠道",
  ],
  select: ["channel-list", "使用已有渠道", "已有可用渠道，可以直接配置 Agent 模型。", "前往渠道"],
  "new-model": [
    "new-model",
    "新增 Agent 模型",
    "选择 Agent 能力，填写上游模型标识和接口格式，保存后启用。",
    "新增模型",
  ],
  draft: ["models", "继续配置 Agent 模型", "打开已有的 Agent 模型，检查配置并启用。", "打开模型"],
  "draft-list": [
    "models",
    "选择一个 Agent 模型",
    "打开列表中的 Agent 模型，检查配置并启用。",
    "查看模型列表",
  ],
  restricted: ["channel-detail", "需要可用渠道", "请联系超级管理员配置模型渠道。", "知道了"],
  "channel-error": ["channel-detail", "暂时无法读取配置", "重试读取模型渠道和模型清单。", "重试"],
  retry: ["guide", "暂时无法检查 Agent 模型", "重新读取可用的 Agent 模型清单。", "重试"],
  assistant: [
    "assistant",
    "打开 RainMind 助手",
    "可以让 RainMind 助手接入生图或视频模型、调整定价、排查任务。修改配置前，RainMind 助手会请你确认。",
    "打开 RainMind 助手",
  ],
} as const;

/** 等现有弹层退出后，再高亮底下的页面。 */
const MODAL =
  '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [role="alertdialog"]';

/** 由后台外壳提供的路由、刷新和抽屉动作。 */
type TourProps = {
  /** 当前步骤。 */
  step: GuideStep;
  /** 结束这次引导。 */
  onDismiss: () => void;
  /** 重新读取可用模型。 */
  onRetry: () => void;
  /** 重试加载渠道配置。 */
  onRetryChannels: () => void;
  /** 前往渠道或打开模型。 */
  onChannels: (options?: ChannelsPageQuery) => void;
  /** 打开 RainMind 助手。 */
  onOpenAssistant: () => void;
};

/** 读取仍在页面上且可见的现有操作。 */
function findAnchor(name: string) {
  return Array.from(document.querySelectorAll<HTMLElement>(`[data-admin-tour="${name}"]`)).find(
    (element) => element.getClientRects().length > 0,
  );
}

/** 后台单步高亮。用现有控件执行动作，表单打开和退出时让出焦点。 */
export default function AdminOnboardingTour(props: TourProps) {
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  }, [props]);
  const { step } = props;
  const [anchor, title, description, label] = COPY[step.step];
  const channel = step.step === "select" ? step.channel : undefined;
  const model = step.step === "draft" ? step.model : undefined;

  useEffect(() => {
    let tour: Driver | undefined;
    let target: HTMLElement | undefined;
    let frame = 0;
    let exit: number | undefined;
    let choosingModel = false;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const root = document.documentElement;

    const destroy = () => {
      tour?.destroy();
      tour = undefined;
      root.removeAttribute("data-admin-tour-running");
    };
    const run = (action: () => void) => {
      if (exit !== undefined) return;
      document.querySelector(".admin-onboarding-popover")?.classList.add("is-exiting");
      exit = window.setTimeout(
        () => {
          destroy();
          exit = undefined;
          action();
          schedule();
        },
        Math.round(DURATION.exit * 1000),
      );
    };
    const dismiss = () => run(() => latest.current.onDismiss());
    const next = () =>
      run(() => {
        const actions = latest.current;
        if (step.step === "intro") actions.onChannels();
        else if (step.step === "select") actions.onChannels({ channel });
        else if (step.step === "draft") actions.onChannels({ model });
        else if (step.step === "assistant") actions.onOpenAssistant();
        else if (step.step === "retry") actions.onRetry();
        else if (step.step === "channel-error") actions.onRetryChannels();
        else if (step.step === "restricted") actions.onDismiss();
        else if (step.step === "draft-list") {
          choosingModel = true;
          findAnchor("models")?.focus();
        } else if (target?.isConnected) target.click();
        else actions.onDismiss();
      });

    const sync = () => {
      if (exit !== undefined || choosingModel) return;
      if (document.querySelector(MODAL)) {
        destroy();
        return;
      }
      const element = findAnchor(anchor);
      if (tour && target === element) return;
      destroy();
      target = element;
      tour = driver({
        animate: false,
        smoothScroll: !motion.matches,
        disableActiveInteraction: true,
        overlayClickBehavior: "none",
        overlayColor: "var(--stage)",
        overlayOpacity: 0.55,
        stagePadding: 6,
        stageRadius: 16,
        popoverClass: "admin-onboarding-popover",
        showButtons: ["next", "close"],
        closeBtnLabel: "稍后继续",
        showProgress: true,
        progressText: step.step === "assistant" ? "2 / 2" : "1 / 2",
        onCloseClick: dismiss,
        onDestroyStarted: (_element, _step, { reason }) => {
          if (reason === "escape") dismiss();
          else destroy();
        },
        onPopoverRender: ({ wrapper }) => {
          wrapper.style.setProperty("--onboarding-in", ms(DURATION.base));
          wrapper.style.setProperty("--onboarding-out", ms(DURATION.exit));
          wrapper.style.setProperty("--onboarding-fast", ms(DURATION.fast));
          wrapper.style.setProperty("--onboarding-ease", EASE_OUT_CSS);
        },
        steps: [
          {
            element,
            popover: {
              title,
              description,
              nextBtnText: label,
              doneBtnText: label,
              side: "bottom",
              align: "end",
              onNextClick: next,
            },
          },
        ],
      });
      root.setAttribute("data-admin-tour-running", "");
      tour.drive();
    };
    const schedule = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(sync);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true });
    schedule();

    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(frame);
      window.clearTimeout(exit);
      destroy();
    };
  }, [anchor, channel, description, label, model, step.step, title]);

  return null;
}
