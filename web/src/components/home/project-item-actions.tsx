import { useState } from "react";
import { MoreHorizontal, Pencil, Share2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** 项目页复用的操作菜单，重命名失败时保留输入。 */
export function ProjectItemActions({
  title,
  onRename,
  onDelete,
  onShare,
  shareLabel = "分享",
}: {
  title: string;
  onRename: (title: string) => Promise<void>;
  onDelete: () => Promise<void>;
  onShare?: () => void;
  shareLabel?: string;
}) {
  const [mode, setMode] = useState<"rename" | "delete" | null>(null);
  const [name, setName] = useState(title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const open = (next: "rename" | "delete") => {
    setName(title);
    setError("");
    setMode(next);
  };
  const submit = async () => {
    if (busy || !mode) return;
    setBusy(true);
    setError("");
    try {
      if (mode === "rename") await onRename(name.trim());
      else await onDelete();
      toast.success(mode === "rename" ? "已重命名" : "已删除");
      setMode(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败，请重试");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger
          aria-label={`${title}的更多操作`}
          className="project-more bg-cover-scrim text-cover-foreground absolute right-2 top-2 z-10 grid size-8 place-items-center rounded-full opacity-0 outline-none group-hover/card:opacity-100 group-focus-within/card:opacity-100 focus-visible:ring-2 focus-visible:ring-ring data-popup-open:opacity-100 max-md:opacity-100"
        >
          <MoreHorizontal className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-36">
          {onShare && (
            <DropdownMenuItem onClick={onShare}>
              <Share2 />
              {shareLabel}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => open("rename")}>
            <Pencil />
            重命名
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onClick={() => open("delete")}>
            <Trash2 />
            删除
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog
        open={mode !== null}
        onOpenChange={(value) => {
          if (!value && !busy) setMode(null);
        }}
      >
        <DialogContent>
          <DialogTitle>{mode === "delete" ? `删除「${title}」？` : "重命名"}</DialogTitle>
          <DialogDescription>
            {mode === "delete"
              ? "项目及关联内容将按原有删除规则处理，删除后无法恢复。"
              : "修改项目名称"}
          </DialogDescription>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            {mode !== "delete" && (
              <Input
                aria-label="项目名称"
                value={name}
                disabled={busy}
                onChange={(event) => setName(event.target.value)}
                onFocus={(event) => event.target.select()}
                autoFocus
              />
            )}
            {error && (
              <p role="alert" className="text-destructive mt-3 text-sm">
                {error}
              </p>
            )}
            <DialogFooter className="mt-5">
              <Button type="button" variant="ghost" disabled={busy} onClick={() => setMode(null)}>
                取消
              </Button>
              <Button
                type="submit"
                variant={mode === "delete" ? "destructive" : "default"}
                disabled={busy || (mode === "rename" && !name.trim())}
              >
                {busy ? "处理中…" : mode === "delete" ? "删除" : "保存"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
