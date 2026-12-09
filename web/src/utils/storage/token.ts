const tokenKey = "video_design_token";
const expireAtKey = "video_design_token_expire_at";
const roleKey = "video_design_role";

/**
 * 登录态双通道设计（融合改造）：
 *
 * - 嵌入会话（studioSession，内存）：宿主 SSO 控制的用户身份，优先级低
 * - 本地登录（localStorage）：手动登录的身份（如后台管理员），优先级高
 *
 * 旧设计在嵌入模式下 setToken 静默丢弃、getToken 强制走嵌入会话，
 * 导致「手动登录 admin 后嵌入身份互斥、来回切换必然丢登录态」。
 * 新规则：手动登录的本地 token 永远写入 localStorage 并优先生效；
 * 嵌入会话仅在本地未登录时兜底。登出（AUTH_LOGOUT/手动登出）同时清两个通道。
 */

/** 只读本地登录通道（localStorage），不回退嵌入会话——401 分流用。 */
export const getLocalToken = () => localStorage.getItem(tokenKey);

/** 读取登录 token，未登录时返回 null */
export const getToken = () => {
  const expireAt = Number(localStorage.getItem(expireAtKey));
  if (expireAt && Date.now() >= expireAt * 1000) {
    removeToken();
  } else {
    const local = localStorage.getItem(tokenKey);
    if (local) return local;
  }
  // 本地未登录：回退嵌入会话（iframe 内由宿主 SSO 控制）
  return studioSession()?.token ?? null;
};

/**
 * 读取登录时保存的账号角色（user / admin / super_admin）。
 * 令牌里没有角色，所以登录响应里的 role 单独存；老会话没存过时返回 null。
 * 只用来决定菜单入口显不显示，权限以后端为准。token 过期时一并失效。
 */
export const getRole = () => {
  const expireAt = Number(localStorage.getItem(expireAtKey));
  if (expireAt && Date.now() < expireAt * 1000 && localStorage.getItem(tokenKey)) {
    return localStorage.getItem(roleKey);
  }
  return studioSession()?.role ?? null;
};

/** 补存角色：老会话登录时没存过，进入后台确认身份后补上；没登录时不写 */
export const saveRole = (role: string) => {
  if (getToken()) localStorage.setItem(roleKey, role);
};

/** 写入登录 token 与角色；不传角色会清掉上一个账号留下的角色 */
export const setToken = (token: string, expireAt: number, role?: string) => {
  localStorage.setItem(tokenKey, token);
  localStorage.setItem(expireAtKey, String(expireAt));
  if (role) localStorage.setItem(roleKey, role);
  else localStorage.removeItem(roleKey);
};

/** 清除本地登录 token（嵌入会话由 studioClear 单独清理） */
export const removeToken = () => {
  localStorage.removeItem(tokenKey);
  localStorage.removeItem(expireAtKey);
  localStorage.removeItem(roleKey);
};
import { studioSession } from "@/utils/studio-embed";
