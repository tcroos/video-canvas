import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { setToken } from "@/utils/storage/token";

// The fragment never reaches either server's request URL or access log.
const ticket = location.pathname === "/studio-admin" ? location.hash.slice(1) : "";
let exchange: Promise<{ token: string; expire_at: number; role: string }> | undefined;

export default function StudioAdminLogin() {
  const navigate = useNavigate();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    history.replaceState(history.state, "", location.pathname);
    exchange ??= (async () => {
      if (!ticket || ticket.length > 4096 || window.top !== window.self)
        throw new Error("Missing admin ticket");
      const response = await fetch("/api/v1/auth/studio-admin-exchange", {
        method: "POST",
        credentials: "omit",
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticket: decodeURIComponent(ticket) }),
      });
      if (!response.ok) throw new Error("Admin exchange failed");
      const { data } = await response.json();
      if (
        !data ||
        typeof data.token !== "string" ||
        !Number.isSafeInteger(data.expire_at) ||
        !["admin", "super_admin"].includes(data.role)
      )
        throw new Error("Invalid admin session");
      return data;
    })();
    let live = true;
    void exchange.then(
      (result) => {
        if (!live) return;
        setToken(result.token, result.expire_at, result.role);
        void navigate("/admin", { replace: true });
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [navigate]);

  return (
    <main role="status">
      {failed ? "连镜后台自动认证失败，请关闭本页并从 RainMind 重试。" : "正在登录连镜后台…"}
    </main>
  );
}
