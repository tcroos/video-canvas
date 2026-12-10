import { useEffect, useState } from "react";
import {
  decideCanvasAgentSuggestion,
  listCanvasAgentSuggestions,
  type CanvasAgentSuggestion,
} from "@/api/canvas/collaboration";
import { DialogSession } from "@/components/dialog-session";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { CanvasVersion } from "@/utils/canvas/collaboration-version";
import { ApiError } from "@/utils/requests/request";

type Props = {
  canvasId: string;
  epoch: CanvasVersion;
  open: boolean;
  setOpen: (open: boolean) => void;
  onApply: () => void;
};

export function CollaborationAgentSuggestions({ canvasId, epoch, open, setOpen, onApply }: Props) {
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        variant="chrome"
        className="flex max-h-[min(88svh,680px)] flex-col sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle>RainMind 协作建议</DialogTitle>
          <DialogDescription>比较当前内容，再选择应用或放弃建议。</DialogDescription>
        </DialogHeader>
        <DialogSession open={open}>
          <SuggestionList
            key={JSON.stringify([canvasId, epoch])}
            canvasId={canvasId}
            epoch={epoch}
            onApply={onApply}
          />
        </DialogSession>
      </DialogContent>
    </Dialog>
  );
}

function SuggestionList({
  canvasId,
  epoch,
  onApply,
}: Pick<Props, "canvasId" | "epoch" | "onApply">) {
  const [items, setItems] = useState<CanvasAgentSuggestion[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const reload = () => setAttempt((current) => current + 1);

  useEffect(() => {
    const request = new AbortController();
    void listCanvasAgentSuggestions(canvasId, epoch, request.signal).then(
      (result) => {
        if (!request.signal.aborted) setItems(result);
      },
      () => {
        if (!request.signal.aborted) {
          setItems(null);
          setMessage("无法读取 RainMind 建议，请刷新后重试。");
        }
      },
    );
    return () => request.abort();
  }, [canvasId, epoch, attempt]);

  const decide = async (item: CanvasAgentSuggestion, apply: boolean) => {
    setBusy(true);
    setMessage("");
    try {
      const result = await decideCanvasAgentSuggestion(canvasId, epoch, item, apply);
      setItems((current) => current?.filter(({ id }) => id !== item.id) ?? null);
      if (result.status === "applied") onApply();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setMessage("相关内容已经变化，请重新比较后确认。");
        setItems(null);
        reload();
      } else if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
        setItems(null);
        setMessage("建议已失效或当前账号无权处理。");
      } else setMessage("处理失败，请重试。");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-0 space-y-3 overflow-y-auto p-px pr-2 text-sm">
      {message && <p role="status">{message}</p>}
      {items === null && !message && <p role="status">正在读取建议…</p>}
      {items?.length === 0 && <p>没有待处理的建议。</p>}
      {items?.map((item) => (
        <section
          key={item.id}
          className="bg-chrome-hover ring-chrome-border space-y-3 rounded-lg p-3 ring-1"
        >
          {!item.available && <p>建议涉及的节点已删除或已恢复到新版本。</p>}
          {item.fields.map(({ recordId, field, current, proposed }) => (
            <div
              key={JSON.stringify([recordId, field])}
              className="grid gap-1 break-words whitespace-pre-wrap"
            >
              <strong>
                {recordId} · {field}
              </strong>
              <p>当前内容　{compareValue(current)}</p>
              <p>RainMind 建议　{compareValue(proposed)}</p>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy || !item.available} onClick={() => void decide(item, true)}>
              应用建议
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => void decide(item, false)}>
              放弃建议
            </Button>
          </div>
        </section>
      ))}
      {message && items === null && (
        <Button variant="outline" disabled={busy} onClick={reload}>
          刷新建议
        </Button>
      )}
    </div>
  );
}

function compareValue(value: unknown) {
  if (value === null || value === undefined || value === "") return "（空）";
  return typeof value === "string" ? value : JSON.stringify(value);
}
