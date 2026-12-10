import { studioMessage, trustedStudioEvent } from "@/utils/studio-embed";

/** 经典画布由 RainMind 宿主执行，回复必须匹配当前请求和受信任窗口。 */
export function classicProjectRequest<T>(action: string, payload: object = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const cleanup = () => {
      window.clearTimeout(timer);
      window.removeEventListener("message", receive);
    };
    const receive = (event: MessageEvent) => {
      if (
        !trustedStudioEvent(event) ||
        event.data.type !== "CLASSIC_ACTION_RESULT" ||
        event.data.requestId !== requestId
      )
        return;
      cleanup();
      if (event.data.error) reject(new Error(event.data.error));
      else resolve(event.data.result as T);
    };
    const timer = window.setTimeout(
      () => {
        cleanup();
        reject(new Error("操作等待超时，请核实项目状态后重试"));
      },
      action === "export" ? 300000 : 30000,
    );
    window.addEventListener("message", receive);
    studioMessage("CLASSIC_ACTION", { requestId, action, ...payload });
  });
}
