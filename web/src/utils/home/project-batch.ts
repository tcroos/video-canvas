/** 项目类型与 ID 共同确定身份，避免两套画布 ID 相撞。 */
export type ProjectIdentity = { kind: "canvas" | "classic" | "drama" | "marketing"; id: string };

export function projectKey(item: ProjectIdentity) {
  return `${item.kind}:${item.id}`;
}

/** 逐项执行并保留失败项，避免部分成功后整批重试。 */
export async function runProjectBatch<T>(
  items: readonly T[],
  perform: (item: T) => Promise<unknown>,
) {
  const succeeded: T[] = [];
  const failed: T[] = [];
  for (const item of items) {
    try {
      await perform(item);
      succeeded.push(item);
    } catch {
      failed.push(item);
    }
  }
  return { succeeded, failed };
}
