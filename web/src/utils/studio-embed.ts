type EmbedSession = { token: string; expire_at: number; role: string; external_user_id: string };

const configuredParent = import.meta.env.VITE_STUDIO_PARENT_ORIGIN as string | undefined;
const parentOrigin = (() => {
  try {
    if (!configuredParent || typeof window === "undefined" || window.parent === window) return null;
    const url = new URL(configuredParent);
    if (
      url.origin !== configuredParent ||
      (url.protocol !== "https:" &&
        !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
    )
      return null;
    const key = "lianjing:studio-embed";
    if (new URLSearchParams(location.search).get("embed") === "1") {
      try {
        sessionStorage.setItem(key, "1");
      } catch {
        /* memory mode */
      }
      return configuredParent;
    }
    return sessionStorage.getItem(key) === "1" ? configuredParent : null;
  } catch {
    return null;
  }
})();

export const studioEmbed = parentOrigin !== null;
let session: EmbedSession | null = null;
let blocked = false;
let pending: {
  id: string;
  controller: AbortController;
  finish: (value: boolean) => void;
  promise: Promise<boolean>;
} | null = null;
let usedTicket = false;

export const studioSession = () => session;
export function studioMessage(type: string, data = {}) {
  if (parentOrigin) window.parent.postMessage({ v: 1, type, ...data }, parentOrigin);
}
export function studioPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    /^\/(?:canvases|canvas\/[a-zA-Z0-9_-]{1,128}(?:\/(?:reader|collaboration))?|drama(?:\/[a-zA-Z0-9_-]{1,128}(?:\/reader|\/ep\/[1-9][0-9]{0,5})?)?|marketing(?:\/[a-zA-Z0-9_-]{1,128})?|assets)$/.test(
      path,
    )
  );
}
export function studioRefresh(initial = false): Promise<boolean> {
  if (!studioEmbed || blocked) return Promise.resolve(false);
  if (pending) return pending.promise;
  const id = crypto.randomUUID();
  const controller = new AbortController();
  let resolve!: (value: boolean) => void;
  const promise = new Promise<boolean>((done) => {
    resolve = done;
  });
  const timer = setTimeout(() => {
    controller.abort();
    finish(false);
  }, 8000);
  const finish = (ok: boolean) => {
    if (pending?.id !== id) return;
    clearTimeout(timer);
    pending = null;
    usedTicket = false;
    resolve(ok);
  };
  pending = { id, controller, finish, promise };
  studioMessage(initial ? "REQUEST_LOGIN" : "AUTH_EXPIRED", { requestId: id });
  return promise;
}

export function studioClear() {
  session = null;
  blocked = true;
  pending?.controller.abort();
  pending?.finish(false);
}

export function trustedStudioEvent(event: MessageEvent) {
  return (
    studioEmbed &&
    event.origin === parentOrigin &&
    event.source === window.parent &&
    event.data?.v === 1
  );
}

export async function exchangeStudioTicket(data: Record<string, unknown>) {
  const request = pending;
  if (
    !request ||
    usedTicket ||
    data.requestId !== request.id ||
    typeof data.ticket !== "string" ||
    data.ticket.length > 4096 ||
    typeof data.externalUserId !== "string" ||
    data.externalUserId.length > 128
  )
    return;
  if (session && session.external_user_id !== data.externalUserId) {
    // Reset the complete JS realm (including stores, caches and sockets) before loading another user.
    studioClear();
    location.replace("/canvases?embed=1");
    return;
  }
  usedTicket = true;
  try {
    const response = await fetch("/api/v1/auth/sso-exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      credentials: "omit",
      signal: request.controller.signal,
      body: JSON.stringify({ ticket: data.ticket }),
    });
    if (!response.ok) throw new Error("SSO exchange failed");
    const result = (await response.json()).data as EmbedSession;
    if (
      pending !== request ||
      request.controller.signal.aborted ||
      !result ||
      result.external_user_id !== data.externalUserId ||
      result.role !== "user" ||
      typeof result.token !== "string" ||
      !Number.isSafeInteger(result.expire_at) ||
      result.expire_at <= Date.now() / 1000
    )
      return request.finish(false);
    session = result;
    request.finish(true);
  } catch {
    request.finish(false);
  }
}

/** 双画布切换：请求宿主（RainMind）跳转到指定站内路由（如经典画布 /canvas）。 */
export function studioRequestRoute(path: string) {
  studioMessage("REQUEST_ROUTE", { path });
  // 兜底：非嵌入模式（直接访问连镜）时 postMessage 无效果，直接跳转宿主地址
  if (!studioEmbed && configuredParent) {
    try {
      location.assign(new URL(path, configuredParent).toString());
    } catch {
      /* 忽略非法地址 */
    }
  }
}
