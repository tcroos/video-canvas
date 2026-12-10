import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { Check, Download, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { projectKey, runProjectBatch, type ProjectIdentity } from "@/utils/home/project-batch";

export type ProjectActionItem = ProjectIdentity & {
  title: string;
  remove: () => Promise<void>;
  export?: () => Promise<void>;
};
type Selection = {
  active: boolean;
  busy: boolean;
  selected: Set<string>;
  toggle: (item: ProjectActionItem) => void;
};
const SelectionContext = createContext<Selection | null>(null);

/** 卡片选择层只在批量模式截获导航，普通模式保留原菜单与打开方式。 */
export function SelectableProject({
  item,
  children,
}: {
  item: ProjectActionItem;
  children: ReactNode;
}) {
  const selection = useContext(SelectionContext);
  const checked = selection?.selected.has(projectKey(item));
  return (
    <div
      className="project-selectable relative min-w-0"
      data-selecting={selection?.active || undefined}
    >
      <div inert={selection?.active || undefined}>{children}</div>
      {selection?.active && (
        <button
          type="button"
          aria-label={`选择 ${item.title}`}
          aria-pressed={checked}
          disabled={selection.busy}
          onClick={() => selection.toggle(item)}
          className="absolute inset-0 z-20 rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span
            className={`bg-cover-scrim text-cover-foreground absolute right-2 top-2 grid size-6 place-items-center rounded-md ${checked ? "ring-2 ring-ring" : ""}`}
          >
            {checked && <Check className="size-4" />}
          </span>
        </button>
      )}
    </div>
  );
}

/** 批量操作限制在当前结果，部分失败的项目保留选择。 */
export function ProjectSelection({
  items,
  children,
}: {
  items: ProjectActionItem[];
  children: ReactNode;
}) {
  const operation = useRef(false);
  const [active, setActive] = useState(false);
  const [selected, setSelected] = useState(new Set<string>());
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState("");
  const available = items.filter((item) => selected.has(projectKey(item)));
  const exit = () => {
    if (!busy) {
      setActive(false);
      setSelected(new Set());
      setMessage("");
    }
  };
  const perform = async (action: "remove" | "export") => {
    if (operation.current || !available.length) return;
    operation.current = true;
    setBusy(true);
    setConfirm(false);
    setMessage("");
    const result = await runProjectBatch(available, async (item) => {
      if (action === "remove") await item.remove();
      else if (item.export) await item.export();
      else throw new Error("不支持导出");
    });
    setSelected(new Set(result.failed.map(projectKey)));
    setMessage(
      `已${action === "remove" ? "删除" : "导出"} ${result.succeeded.length} 项${result.failed.length ? `，${result.failed.length} 项失败，可重试` : ""}`,
    );
    operation.current = false;
    setBusy(false);
  };
  return (
    <SelectionContext.Provider
      value={{
        active,
        busy,
        selected,
        toggle: (item) => {
          setSelected((previous) => {
            const next = new Set(previous);
            const key = projectKey(item);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
          });
        },
      }}
    >
      <header className="project-heading flex items-center gap-2">
        <h1>项目</h1>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={active ? "退出批量操作" : "批量操作"}
          title="批量操作"
          aria-pressed={active}
          disabled={busy}
          onClick={() => (active ? exit() : setActive(true))}
        >
          <svg
            viewBox="0 0 22 16"
            fill="currentColor"
            className="project-batch-icon"
            aria-hidden="true"
          >
            <circle cx="2" cy="2" r="1.4" />
            <circle cx="2" cy="8" r="1.4" />
            <circle cx="2" cy="14" r="1.4" />
            <path
              d="M7 2h13M7 8h13M7 14h13"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
            />
          </svg>
        </Button>
      </header>
      {children}
      {active && (
        <div className="project-batch-dock" role="group" aria-label="批量操作">
          <Button
            variant="ghost"
            disabled={busy || !items.length}
            onClick={() =>
              setSelected(
                available.length === items.length ? new Set() : new Set(items.map(projectKey)),
              )
            }
          >
            {available.length > 0 && available.length === items.length ? "取消全选" : "全选"}
          </Button>
          <span className="text-muted-foreground px-2 text-sm tabular-nums" role="status">
            {busy ? "处理中…" : message || `已选 ${available.length} 项`}
          </span>
          <span title={available.some((item) => !item.export) ? "仅支持导出画布" : undefined}>
            <Button
              variant="ghost"
              disabled={busy || !available.length || available.some((item) => !item.export)}
              onClick={() => void perform("export")}
            >
              <Download />
              导出
            </Button>
          </span>
          <Button
            variant="ghost"
            className="text-destructive"
            disabled={busy || !available.length}
            onClick={() => setConfirm(true)}
          >
            <Trash2 />
            删除
          </Button>
          <Button variant="ghost" disabled={busy} onClick={exit}>
            取消
          </Button>
        </div>
      )}
      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent>
          <DialogTitle>删除选中的 {available.length} 个项目？</DialogTitle>
          <DialogDescription>
            项目及关联内容将按原有删除规则处理，删除后无法恢复。
          </DialogDescription>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirm(false)}>
              取消
            </Button>
            <Button variant="destructive" onClick={() => void perform("remove")}>
              删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SelectionContext.Provider>
  );
}
