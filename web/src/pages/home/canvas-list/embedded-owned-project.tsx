import type { ReactNode } from "react";
import { getCanvas, updateCanvas, deleteCanvas, exportCanvas } from "@/api/canvas";
import { getDrama, updateDrama, deleteDrama } from "@/api/drama";
import {
  getMarketingProject,
  updateMarketingProject,
  deleteMarketingProject,
} from "@/api/marketing";
import { ProjectItemActions } from "@/components/home/project-item-actions";
import { SelectableProject, type ProjectActionItem } from "@/components/home/project-selection";
import { downloadJson, exportFileName } from "@/utils/canvas/transfer-file";
import { classicProjectRequest } from "@/utils/home/classic-project-request";
import { toast } from "sonner";

/** 使用各自系统的版本检查与导出格式，保留两套画布的数据边界。 */
export function ownedProjectActions(
  kind: ProjectActionItem["kind"],
  id: string,
  title: string,
  reload: () => void,
): ProjectActionItem & { rename: (title: string) => Promise<void> } {
  return {
    kind,
    id,
    title,
    rename: async (name) => {
      if (kind === "classic") await classicProjectRequest("rename", { id, title: name });
      else if (kind === "canvas") {
        const latest = await getCanvas(id);
        await updateCanvas(id, { title: name, revision: latest.version });
      } else if (kind === "drama") {
        const latest = await getDrama(id);
        await updateDrama(id, { title: name, revision: latest.revision });
      } else {
        const latest = await getMarketingProject(id);
        await updateMarketingProject(id, { title: name, revision: latest.revision });
      }
      reload();
    },
    remove: async () => {
      if (kind === "classic") await classicProjectRequest("delete", { ids: [id] });
      else if (kind === "canvas") await deleteCanvas(id);
      else if (kind === "drama") await deleteDrama(id);
      else await deleteMarketingProject(id);
      reload();
    },
    export:
      kind === "classic"
        ? async () => {
            await classicProjectRequest("export", { ids: [id] });
          }
        : kind === "canvas"
          ? async () => {
              const result = await exportCanvas(id);
              downloadJson(exportFileName(title), result.document);
              if (result.skippedAssets)
                toast.warning(`${result.skippedAssets} 个素材未包含在导出中`);
            }
          : undefined,
  };
}

export function EmbeddedOwnedProject({
  item,
  children,
  onShare,
  shareLabel,
}: {
  item: ReturnType<typeof ownedProjectActions>;
  children: ReactNode;
  onShare?: () => void;
  shareLabel?: string;
}) {
  return (
    <SelectableProject item={item}>
      <div className="project-owned group/card">
        {children}
        <ProjectItemActions
          title={item.title}
          onRename={item.rename}
          onDelete={item.remove}
          onShare={onShare}
          shareLabel={shareLabel}
        />
      </div>
    </SelectableProject>
  );
}
