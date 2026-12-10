import { studioEmbed, studioSession } from "@/utils/studio-embed";

const tokenKey = "video_design_token";
const expireAtKey = "video_design_token_expire_at";
const roleKey = "video_design_role";

/** RainMind 嵌入页由宿主 SSO 确定身份，独立连镜页面使用本地登录。 */
export const getToken = () => {
  if (studioEmbed) return studioSession()?.token ?? null;

  const expireAt = Number(localStorage.getItem(expireAtKey));
  if (expireAt && Date.now() >= expireAt * 1000) {
    removeToken();
    return null;
  }
  return localStorage.getItem(tokenKey);
};

/**
 * 读取登录时保存的账号角色（user / admin / super_admin）。
 * 令牌里没有角色，所以登录响应里的 role 单独存；老会话没存过时返回 null。
 * 只用来决定菜单入口显不显示，权限以后端为准。token 过期时一并失效。
 */
export const getRole = () => {
  if (studioEmbed) return studioSession()?.role ?? null;

  const expireAt = Number(localStorage.getItem(expireAtKey));
  if (expireAt && Date.now() < expireAt * 1000 && localStorage.getItem(tokenKey)) {
    return localStorage.getItem(roleKey);
  }
  return null;
};

/** 补存角色：老会话登录时没存过，进入后台确认身份后补上；没登录时不写 */
export const saveRole = (role: string) => {
  if (!studioEmbed && getToken()) localStorage.setItem(roleKey, role);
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
