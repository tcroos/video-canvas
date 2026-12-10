import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { TiptapEditorHTMLElement } from "@tiptap/core";
import type { act as ReactAct, createElement as CreateElement } from "react";
import type { Root, createRoot as CreateRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

import type { AgentModelDto } from "@/api/agent/type";
import { AgentEmpty } from "@/pages/canvas/agent/agent-empty";
import { ContextChips } from "@/pages/canvas/agent/context-chips";
import type { AgentComposer as AgentComposerType } from "@/pages/canvas/agent/agent-composer";

/**
 * 画布组件新增的可选 props：缺省值保持画布现状，后台助手用它们关掉画布专属能力、显示页面上下文引用
 */

describe("AgentEmpty：副标题可选", () => {
  const starters = [{ icon: (() => null) as never, text: "核对价格" }];

  test("画布欢迎区显示品牌标识与三个创作入口", () => {
    const html = renderToStaticMarkup(<AgentEmpty onStarter={() => {}} />);
    expect(html).toContain('data-slot="logo"');
    expect(html).toContain("RainMind 助手");
    expect(html).toContain("剧本拆分镜");
    expect(html).toContain("人物资产清单");
    expect(html).toContain("按场景整理画布");
  });

  test("后台助手可以复用品牌欢迎区和自己的快捷入口", () => {
    const html = renderToStaticMarkup(
      <AgentEmpty
        onStarter={() => {}}
        branded
        copy={{
          title: "RainMind 助手",
          starters: [{ ...starters[0], label: "查看配置" }],
          hint: null,
        }}
      />,
    );
    expect(html).toContain('data-slot="logo"');
    expect(html).toContain("查看配置");
  });

  test("subtitle 为 null、hint 为 null：只有标题和起步建议", () => {
    const html = renderToStaticMarkup(
      <AgentEmpty
        onStarter={() => {}}
        copy={{ title: "让助手帮你调整后台配置", subtitle: null, starters, hint: null }}
      />,
    );
    expect(html).toContain("让助手帮你调整后台配置");
    expect(html).toContain("核对价格");
    expect(html).not.toContain("text-muted-foreground mb-4 text-center text-xs");
    expect(html).not.toContain("<kbd");
  });
});

describe("ContextChips", () => {
  const refs = [
    { id: "page", label: "模型渠道", title: "/admin/ai/channels" },
    { id: "model", label: "模型：kling-v2-1" },
  ];

  test("没有引用时什么都不渲染", () => {
    expect(renderToStaticMarkup(<ContextChips refs={[]} />)).toBe("");
  });

  test("只读形态：靠右对齐，没有移除按钮", () => {
    const html = renderToStaticMarkup(<ContextChips refs={refs} />);
    expect(html).toContain("模型：kling-v2-1");
    expect(html).toContain("justify-end");
    expect(html).not.toContain("<button");
  });

  test("可移除形态：每个 chip 有「移除 …」按钮", () => {
    const html = renderToStaticMarkup(<ContextChips refs={refs} onRemove={() => {}} />);
    expect(html).toContain('aria-label="移除 模型渠道"');
    expect(html).toContain('aria-label="移除 模型：kling-v2-1"');
  });
});

describe("AgentComposer：画布能力开关", () => {
  const GLOBALS = [
    "window",
    "document",
    "navigator",
    "localStorage",
    "Node",
    "Element",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLButtonElement",
    "DocumentFragment",
    "MutationObserver",
    "Event",
    "MouseEvent",
    "KeyboardEvent",
    "FocusEvent",
    "InputEvent",
    "CustomEvent",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ];
  const saved: Record<string, unknown> = {};
  let win: Window & typeof globalThis;
  let act: typeof ReactAct;
  let createRoot: typeof CreateRoot;
  let createElement: typeof CreateElement;
  let container: HTMLDivElement;
  let root: Root;
  let AgentComposer: typeof AgentComposerType;
  let useAgentAttachments: typeof import("@/hooks/use-agent-attachments").useAgentAttachments;

  const models = [{ key: "m1", name: "助手模型", vision: true }] as AgentModelDto[];

  beforeAll(async () => {
    const { JSDOM } = await import("jsdom");
    const jsdom = new JSDOM("<!doctype html><html><body></body></html>", {
      pretendToBeVisual: true,
      url: "http://localhost/",
    });
    win = jsdom.window as unknown as Window & typeof globalThis;
    const g = globalThis as unknown as Record<string, unknown>;
    for (const key of GLOBALS) {
      saved[key] = g[key];
      Object.defineProperty(g, key, {
        value: (jsdom.window as unknown as Record<string, unknown>)[key],
        configurable: true,
        writable: true,
      });
    }
    g.IS_REACT_ACT_ENVIRONMENT = true;
    const react = await import("react");
    act = react.act;
    createElement = react.createElement;
    createRoot = (await import("react-dom/client")).createRoot;
    AgentComposer = (await import("@/pages/canvas/agent/agent-composer")).AgentComposer;
    useAgentAttachments = (await import("@/hooks/use-agent-attachments")).useAgentAttachments;
  });

  beforeEach(() => {
    container = win.document.createElement("div");
    win.document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    const editor = container.querySelector<TiptapEditorHTMLElement>('[role="textbox"]')?.editor;
    const unmounted =
      editor && !editor.isDestroyed
        ? new Promise<void>((resolve) => editor.once("unmount", () => resolve()))
        : undefined;
    await act(async () => root.unmount());
    await unmounted;
    container.remove();
    expect(win.document.querySelectorAll("style[data-tiptap-style]").length).toBe(0);
  });

  afterAll(() => {
    const g = globalThis as unknown as Record<string, unknown>;
    for (const key of GLOBALS) {
      Object.defineProperty(g, key, { value: saved[key], configurable: true, writable: true });
    }
    delete g.IS_REACT_ACT_ENVIRONMENT;
  });

  async function mount(extra: Partial<Parameters<typeof AgentComposerType>[0]> = {}) {
    function Host() {
      const attachments = useAgentAttachments();
      return createElement(AgentComposer, {
        text: "",
        onTextChange: () => {},
        onSend: () => {},
        onStop: () => {},
        busy: false,
        sending: false,
        models,
        modelKey: "m1",
        context: { tokens: 0, window: 1000 },
        selection: [],
        refNodes: [],
        editorRef: { current: null },
        nodes: [],
        attachments,
        vision: true,
        ...extra,
      });
    }
    await act(async () => {
      root.render(createElement(Host));
    });
  }

  const has = (container: HTMLElement, label: string) =>
    container.querySelector(`[aria-label="${label}"]`) !== null;

  test("缺省：附件、插入模型、插入技能都在（画布现状），占位文字是画布的", async () => {
    await mount();
    expect(has(container, "添加附件")).toBe(true);
    expect(has(container, "插入模型")).toBe(true);
    const tools = container.querySelector('[role="group"][aria-label="插入工具"]');
    expect(tools?.querySelector('[aria-label="插入模型"] svg')).not.toBeNull();
    expect(tools?.querySelector('[aria-label="插入技能"] svg')).not.toBeNull();
    expect(container.textContent).toContain("描述你的想法，@ 引用节点，/ 插入技能");
  });

  test("输入框底栏保留完整的当前 Agent 模型名", async () => {
    const name = "gpt-6-sol-long-context";
    await mount({ models: [{ ...models[0], name }] });
    const trigger = container.querySelector('[aria-label="Agent 模型"]');
    const modelName = [...(trigger?.querySelectorAll("span") ?? [])].find(
      (part) => part.textContent === name,
    );
    expect(modelName?.className).toContain("wrap-anywhere");
    expect(modelName?.className).not.toContain("truncate");
    expect(modelName?.className).not.toContain("hidden");
  });

  test("后台只提供图片选择，粘贴截图后可以单独发送", async () => {
    const files: File[] = [];
    let sent = 0;
    const screenshot = new File(["png"], "截图.png", { type: "image/png" });
    await mount({
      features: { attachments: "images", mentions: false, models: false, skills: false },
      onSend: () => sent++,
      attachments: {
        items: [
          {
            id: "screenshot",
            name: screenshot.name,
            status: "done",
            previewUrl: "/files/screenshot.png",
            progress: 100,
          },
        ],
        add: (images) => {
          files.push(...Array.from(images ?? []));
        },
        addDocuments: () => {},
        retry: () => {},
        remove: () => {},
        clear: () => {},
      },
    });
    const picker = container.querySelector<HTMLInputElement>(
      'input[type="file"][accept="image/*"]',
    );
    expect(picker).not.toBeNull();
    expect(container.querySelectorAll('input[type="file"]')).toHaveLength(1);
    let opened = false;
    picker!.addEventListener("click", () => {
      opened = true;
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="添加图片"]')?.click();
    });
    expect(opened).toBe(true);
    const editor = container.querySelector('[role="textbox"]') as HTMLElement;
    const paste = new win.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: {
        files: [],
        items: [{ kind: "file", getAsFile: () => screenshot }],
        getData: () => "",
      },
    });
    await act(async () => {
      editor.dispatchEvent(paste);
    });
    expect(files).toEqual([screenshot]);
    expect(paste.defaultPrevented).toBe(true);
    const send = container.querySelector<HTMLButtonElement>('[aria-label="发送"]');
    expect(send?.disabled).toBe(false);
    await act(async () => {
      send?.click();
    });
    expect(sent).toBe(1);
  });

  test("features 全关：没有附件、插入模型、插入技能；占位文字、页面上下文引用换成后台的", async () => {
    const removed: string[] = [];
    await mount({
      features: { attachments: false, mentions: false, models: false, skills: false },
      placeholder: "描述要调整的配置",
      contextRefs: [{ id: "model", label: "模型：kling-v2-1" }],
      onRemoveContextRef: (id) => removed.push(id),
    });
    expect(has(container, "添加附件")).toBe(false);
    expect(has(container, "插入模型")).toBe(false);
    expect(has(container, "插入技能")).toBe(false);
    // 模型选择和发送仍在
    expect(has(container, "Agent 模型")).toBe(true);
    expect(container.textContent).toContain("描述要调整的配置");
    expect(container.textContent).toContain("模型：kling-v2-1");
    await act(async () => {
      (container.querySelector('[aria-label="移除 模型：kling-v2-1"]') as HTMLElement).click();
    });
    expect(removed).toEqual(["model"]);
  });
});
