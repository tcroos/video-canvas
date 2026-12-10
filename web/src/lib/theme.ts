/** 主题偏好："system" 跟随系统，其余两个是手动锁定 */
export type ThemeSetting = "system" | "light" | "dark";

type ResolvedTheme = Exclude<ThemeSetting, "system">;

const query = window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<(theme: ResolvedTheme) => void>();

let current: ThemeSetting = "dark";

export function resolvedTheme(): ResolvedTheme {
  return (current === "system" ? query.matches : current === "dark") ? "dark" : "light";
}

export function subscribeTheme(listener: (theme: ResolvedTheme) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function sync() {
  const theme = resolvedTheme();
  document.documentElement.classList.toggle("dark", theme === "dark");
  for (const listener of listeners) listener(theme);
}

// 锁定深浅色时系统怎么变都不跟，只有 system 才转播这个事件
query.addEventListener("change", () => {
  if (current === "system") sync();
});

/** 应用主题偏好，index.css 认的是 <html> 上的 .dark */
export function applyTheme(theme: ThemeSetting) {
  current = theme;
  sync();
}
