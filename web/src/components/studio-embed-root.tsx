import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { resolvedTheme, subscribeTheme } from "@/lib/theme";
import { useSettingsStore } from "@/store/settings";
import {
  exchangeStudioTicket,
  studioClear,
  studioMessage,
  studioPath,
  studioRefresh,
  trustedStudioEvent,
} from "@/utils/studio-embed";

export function StudioEmbedRoot({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const navigation = useRef(navigate);
  const { pathname } = useLocation();
  const currentPath = useRef(pathname);
  const [authenticated, setAuthenticated] = useState(false);
  const [failed, setFailed] = useState(false);
  const target = useRef<string | null>(null);
  const loggedOut = useRef(false);
  useEffect(() => {
    navigation.current = navigate;
    currentPath.current = pathname;
  }, [navigate, pathname]);
  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (!trustedStudioEvent(event)) return;
      const msg = event.data;
      if (msg.type === "AUTH_TICKET") void exchangeStudioTicket(msg);
      if (msg.type === "NAVIGATE" && studioPath(msg.path)) {
        if (msg.path === currentPath.current) return;
        target.current = msg.path;
        void navigation.current(msg.path, { replace: true });
      }
      if (msg.type === "THEME_SYNC" && (msg.theme === "light" || msg.theme === "dark"))
        useSettingsStore.getState().updateSettings("theme", msg.theme);
      if (msg.type === "AUTH_LOGOUT") {
        loggedOut.current = true;
        studioClear();
        setAuthenticated(false);
        // Reload only on logout, not in-workspace navigation. This drops all account memory and sockets.
        location.replace("/canvases?embed=1");
      }
    };
    window.addEventListener("message", listener);
    const reportTheme = (theme: ReturnType<typeof resolvedTheme>) =>
      studioMessage("THEME_CHANGED", { theme });
    const unsubscribeTheme = subscribeTheme(reportTheme);
    studioMessage("READY");
    reportTheme(resolvedTheme());
    void studioRefresh(true).then((ok) => {
      if (loggedOut.current) return;
      setFailed(!ok);
      setAuthenticated(ok);
    });
    return () => {
      unsubscribeTheme();
      window.removeEventListener("message", listener);
    };
  }, []);

  useEffect(() => {
    if (!authenticated || !studioPath(pathname)) return;
    if (target.current && target.current !== pathname) return;
    target.current = null;
    const segment = pathname.split("/")[1];
    studioMessage("ROUTE_CHANGED", {
      path: pathname,
      module: segment === "canvases" ? "canvas" : segment,
      isFullscreenCanvas: segment === "canvas",
    });
  }, [authenticated, pathname]);

  if (!authenticated)
    return <div role="status">{failed ? "无法连接 RainMind 会话" : "正在连接 RainMind…"}</div>;
  return studioPath(pathname) ? (
    children
  ) : (
    <button onClick={() => void navigate("/canvases")} type="button">
      返回画布列表
    </button>
  );
}
