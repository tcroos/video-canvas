import { Link, useSearchParams } from "react-router";
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";

import type { CanvasListItemDto } from "@/api/canvas/type";
import type { DramaSummary } from "@/api/drama/type";
import type { ProjectSummary } from "@/api/marketing/type";
import { AssetSearch } from "@/components/assets/asset-search";
import { AssetsToolbar } from "@/components/assets/assets-toolbar";
import { TransferProgressDialog } from "@/components/canvas/transfer-progress-dialog";
import {
  CanvasCard,
  CanvasCardSkeleton,
  CardListNote,
  NewCanvasCard,
} from "@/components/home/canvas-card";
import { ImportCanvasButton } from "@/components/home/import-canvas-button";
import { ImportResultDialog } from "@/components/home/import-result-dialog";
import { Segmented } from "@/components/home/segmented";
import { studioEmbed, studioMessage, trustedStudioEvent } from "@/utils/studio-embed";
import { Button } from "@/components/ui/button";
import { RECENT_CANVAS_LIMIT } from "@/constants/creation";
import { useCanvasImport } from "@/hooks/use-canvas-import";
import { useCanvasList } from "@/hooks/use-canvas-list";
import { useDramaList } from "@/hooks/use-drama-list";
import { useMarketingList } from "@/hooks/use-marketing-list";
import { DramaCard } from "@/pages/drama/drama-grid";
import { SharedDramaList } from "@/pages/drama/shared-list";
import { ProjectCard } from "@/pages/marketing/project-grid";
import {
  mixWorks,
  parseWorksScope,
  worksScopeSearchParams,
  type WorksScope,
} from "@/utils/home/works";
import { PendingDeliveries } from "./pending-deliveries";
import { ProjectSelection, type ProjectActionItem } from "@/components/home/project-selection";
import { EmbeddedOwnedProject, ownedProjectActions } from "./embedded-owned-project";
import { classicProjectRequest } from "@/utils/home/classic-project-request";
import { openDialog } from "@/store/dialog";
import { DramaShareDialog } from "@/pages/drama/share-dialog";
import { toast } from "sonner";
import type { ReactNode } from "react";
import "./embedded-projects.css";
import { ProjectGridEntrance } from "@/components/home/project-grid";
import { ProjectEmptyCover } from "@/components/home/canvas-cover";

/** 画布还没有分页控件，先一次拉够 */
const PAGE_SIZE = 60;
/** 短剧每次加载的条数 */
const DRAMA_PAGE_SIZE = 24;
/** 营销片每次加载的条数 */
const MARKETING_PAGE_SIZE = 24;
const EMBEDDED_WORKS_SCOPE = "lianjing:embedded-works-scope";

/** 作品网格：和短剧工作室首页的短剧网格同一套列数和间距 */
const GRID = studioEmbed
  ? "embedded-project-grid"
  : "grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5";

function EmbeddedCreateCard({ label, create }: { label: string; create: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="project-create focus-visible:ring-2 focus-visible:ring-ring outline-none"
      disabled={busy}
      onClick={async () => {
        if (busy) return;
        setBusy(true);
        try {
          await create();
        } catch (error) {
          toast.error(error instanceof Error ? error.message : "创建失败");
        } finally {
          setBusy(false);
        }
      }}
    >
      <Plus />
      <span className="font-medium">{busy ? "正在创建…" : label}</span>
    </button>
  );
}

function ProjectsContent({
  items,
  children,
  resetKey,
}: {
  items: ProjectActionItem[];
  children: ReactNode;
  resetKey: string;
}) {
  return studioEmbed ? (
    <div className="embedded-projects">
      <div className="embedded-projects-main">
        <ProjectSelection key={resetKey} items={items}>
          {children}
        </ProjectSelection>
      </div>
    </div>
  ) : (
    <>{children}</>
  );
}

type ClassicCover = { kind: "image" | "video"; url: string };

function ClassicProjectCover({ preview }: { preview?: ClassicCover }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="bg-muted grid aspect-16/10 place-items-center overflow-hidden rounded-2xl">
      {!preview || failed ? (
        <ProjectEmptyCover />
      ) : preview.kind === "video" ? (
        <video
          src={preview.url.includes("#") ? preview.url : `${preview.url}#t=0.1`}
          muted
          playsInline
          preload="metadata"
          className="size-full object-cover"
          onError={() => setFailed(true)}
        />
      ) : (
        <img
          src={preview.url}
          alt=""
          loading="lazy"
          decoding="async"
          className="size-full object-cover"
          onError={() => setFailed(true)}
        />
      )}
    </span>
  );
}

function ClassicProjects({ keyword, toolbar }: { keyword: string; toolbar: ReactNode }) {
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    projects: { id: string; title: string; updatedAt: string; previews?: ClassicCover[] }[];
    total: number;
  } | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let requestId: string;
    let timer: number;
    let loaded = false;
    const request = () => {
      window.clearTimeout(timer);
      requestId = crypto.randomUUID();
      timer = window.setTimeout(() => setError(true), 8000);
      studioMessage("CLASSIC_LIST", { requestId, keyword, page });
    };
    const receive = (event: MessageEvent) => {
      if (!trustedStudioEvent(event)) return;
      const message = event.data;
      if (message.type === "NAVIGATE" && message.path === "/canvases" && !loaded) {
        /** RainMind 只在项目页可见时处理经典画布列表请求。 */
        setError(false);
        request();
      }
      if (message.type !== "CLASSIC_LIST_RESULT" || message.requestId !== requestId) return;
      window.clearTimeout(timer);
      if (message.error || !Array.isArray(message.projects)) setError(true);
      else {
        loaded = true;
        setError(false);
        setResult(message);
      }
    };
    window.addEventListener("message", receive);
    request();
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("message", receive);
    };
  }, [keyword, page, attempt]);

  const classicItems = (result?.projects ?? []).map((project) =>
    ownedProjectActions("classic", project.id, project.title, () =>
      setAttempt((value) => value + 1),
    ),
  );
  const createCard = (
    <EmbeddedCreateCard label="新建经典画布" create={() => classicProjectRequest("create")} />
  );
  if (error)
    return (
      <ProjectsContent items={[]} resetKey={keyword}>
        {toolbar}
        <div className={GRID}>
          {createCard}
          <Button
            variant="outline"
            onClick={() => {
              setError(false);
              setAttempt((value) => value + 1);
            }}
          >
            加载失败，重试
          </Button>
        </div>
      </ProjectsContent>
    );
  if (!result)
    return (
      <ProjectsContent items={[]} resetKey={keyword}>
        {toolbar}
        <div className={GRID}>
          {Array.from({ length: 5 }, (_, index) => (
            <CanvasCardSkeleton key={index} variant="panel" />
          ))}
        </div>
      </ProjectsContent>
    );
  return (
    <ProjectsContent items={classicItems} resetKey={keyword}>
      {toolbar}
      <ProjectGridEntrance className={GRID}>
        {createCard}
        {result.projects.map(({ id, title, updatedAt, previews }, index) => (
          <EmbeddedOwnedProject
            key={id}
            item={classicItems[index]}
            shareLabel="发布作品"
            onShare={() =>
              studioMessage("REQUEST_ROUTE", {
                path: `/works?sourceType=canvas&sourceId=${encodeURIComponent(id)}`,
              })
            }
          >
            <button
              type="button"
              onClick={() => studioMessage("CLASSIC_OPEN", { id })}
              className="block w-full min-w-0 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ClassicProjectCover key={previews?.[0]?.url} preview={previews?.[0]} />
              <span className="mt-2 block truncate text-sm font-semibold">{title}</span>
              <span className="text-muted-foreground mt-0.5 block text-xs tabular-nums">
                {new Date(updatedAt).toLocaleDateString()}
              </span>
            </button>
          </EmbeddedOwnedProject>
        ))}
      </ProjectGridEntrance>
      {(page > 1 || page * 20 < result.total) && (
        <div className="mt-8 flex justify-center gap-3">
          <Button
            variant="outline"
            disabled={page === 1}
            onClick={() => {
              setResult(null);
              setPage(page - 1);
            }}
          >
            上一页
          </Button>
          <Button
            variant="outline"
            disabled={page * 20 >= result.total}
            onClick={() => {
              setResult(null);
              setPage(page + 1);
            }}
          >
            下一页
          </Button>
        </div>
      )}
    </ProjectsContent>
  );
}

/** 「＋ 新建短剧 / 营销片」卡：和画布的新建卡同一个样子，点了去对应工作室首页新建 */
function NewStudioCard({ to, label }: { to: string; label: string }) {
  return (
    <Link
      to={to}
      data-slot="new-studio-card"
      className={
        studioEmbed
          ? "project-create outline-none focus-visible:ring-2 focus-visible:ring-ring"
          : "group/new text-muted-foreground hover:text-foreground focus-visible:ring-ring/60 relative block min-w-0 rounded-[18px] transition-colors duration-150 outline-none focus-visible:ring-3"
      }
    >
      {studioEmbed ? (
        <>
          <Plus />
          <span>{label}</span>
        </>
      ) : (
        <span className="group-hover/new:bg-chrome-hover flex aspect-16/10 flex-col items-center justify-center gap-2.5 rounded-[18px] border border-dashed border-[color-mix(in_oklch,var(--foreground)_18%,transparent)] transition-colors duration-150">
          <span className="bg-chrome-hover ring-chrome-border grid size-12 place-items-center rounded-full ring-1">
            <Plus className="size-5" />
          </span>
          <span className="text-sm">{label}</span>
        </span>
      )}
    </Link>
  );
}

/**
 * 我的作品（原「所有画布」，设计稿 docs/design/首页 4.2）：大标题 + 半透明工具条（范围、导入画布、搜索）+ 作品网格。
 * 范围写在地址栏 ?scope=：全部（画布、短剧和营销片按更新时间混排）、个人画布（默认）、个人短剧、个人营销片；
 * 短剧 / 营销工作室首页的「更多」进来就是 ?scope=drama / ?scope=marketing。搜索同时作用于三类作品。
 */
export default function CanvasList() {
  const [params, setParams] = useSearchParams();
  let scopeParam = params.get("scope");
  if (scopeParam === null && studioEmbed) {
    try {
      scopeParam = sessionStorage.getItem(EMBEDDED_WORKS_SCOPE);
    } catch {
      /** The list still works with its default scope if storage is unavailable. */
    }
  }
  const parsedScope = parseWorksScope(scopeParam);
  const scope = parsedScope === "classic" && !studioEmbed ? "mine" : parsedScope;
  useEffect(() => {
    if (!studioEmbed) return;
    try {
      sessionStorage.setItem(EMBEDDED_WORKS_SCOPE, scope);
    } catch {
      /** Scope changes still work through the query string. */
    }
  }, [scope]);
  const list = useCanvasList(PAGE_SIZE);
  const dramas = useDramaList(DRAMA_PAGE_SIZE, list.keyword);
  const projects = useMarketingList(MARKETING_PAGE_SIZE, list.keyword);
  const canvasImport = useCanvasImport(list.reload);

  const setScope = (next: WorksScope) =>
    setParams(worksScopeSearchParams(next, studioEmbed), { replace: true });

  const actionItems: ProjectActionItem[] = [];
  const wrapOwned = (
    kind: "canvas" | "drama" | "marketing",
    item: { id: string; title: string },
    child: ReactNode,
    reload: () => void,
    share?: () => void,
  ) => {
    if (!studioEmbed) return child;
    const actions = ownedProjectActions(kind, item.id, item.title, reload);
    actionItems.push(actions);
    return (
      <EmbeddedOwnedProject key={`${kind}-${item.id}`} item={actions} onShare={share}>
        {child}
      </EmbeddedOwnedProject>
    );
  };
  const canvasCard = (canvas: CanvasListItemDto, index: number) =>
    wrapOwned(
      "canvas",
      canvas,
      <CanvasCard
        key={`canvas-${canvas.id}`}
        canvas={canvas}
        variant="panel"
        shared={index < RECENT_CANVAS_LIMIT}
        deleting={list.deleting.has(canvas.id)}
        onTransferred={list.reload}
        onDelete={() => void list.remove(canvas.id)}
      />,
      list.reload,
      () =>
        openDialog(DramaShareDialog, {
          id: canvas.id,
          title: canvas.title,
          revision: canvas.revision,
          transferred: list.reload,
        }),
    );
  const dramaCard = (drama: DramaSummary, index: number) =>
    wrapOwned(
      "drama",
      drama,
      <DramaCard
        key={`drama-${drama.id}`}
        drama={drama}
        index={index}
        instant
        deleting={dramas.deletingId === drama.id}
        onDelete={() => dramas.remove(drama.id)}
        onTransferred={dramas.reload}
      />,
      dramas.reload,
      () =>
        openDialog(DramaShareDialog, {
          id: drama.id,
          title: drama.title,
          transferred: dramas.reload,
        }),
    );

  const projectCard = (project: ProjectSummary, index: number) =>
    wrapOwned(
      "marketing",
      project,
      <ProjectCard
        key={`marketing-${project.id}`}
        project={project}
        index={index}
        instant
        deleting={projects.deletingId === project.id}
        onDelete={() => projects.remove(project.id)}
      />,
      projects.reload,
    );

  const showCanvases = scope === "all" || scope === "mine";
  const showDramas = scope === "all" || scope === "drama";
  const showProjects = scope === "all" || scope === "marketing";
  const loading =
    (showCanvases && list.loading) ||
    (showDramas && dramas.loading && dramas.items.length === 0) ||
    (showProjects && projects.loading && projects.items.length === 0);
  const failed =
    (showCanvases && list.error) ||
    (showDramas && dramas.failed && dramas.items.length === 0) ||
    (showProjects && projects.failed && projects.items.length === 0);
  const dramasMore = showDramas && dramas.hasMore;
  const projectsMore = showProjects && projects.hasMore;
  const empty =
    (!showCanvases || list.items.length === 0) &&
    (!showDramas || dramas.items.length === 0) &&
    (!showProjects || projects.items.length === 0);

  let body;
  if (loading) {
    body = Array.from({ length: studioEmbed ? 8 : 7 }, (_, i) => (
      <CanvasCardSkeleton key={i} variant="panel" />
    ));
  } else if (failed) {
    body = (
      <CardListNote key="note">
        加载失败
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            if (showCanvases) list.reload();
            if (showDramas) dramas.reload();
            if (showProjects) projects.reload();
          }}
        >
          重试
        </Button>
      </CardListNote>
    );
  } else if (empty && studioEmbed && !list.keyword) {
    body = null;
  } else if (empty) {
    body = (
      <CardListNote key="note">
        {list.keyword ? (
          <>
            没有找到“{list.keyword}”
            <Button variant="link" size="sm" onClick={() => list.setQuery("")}>
              清空搜索
            </Button>
          </>
        ) : scope === "drama" ? (
          "还没有短剧"
        ) : scope === "marketing" ? (
          "还没有营销片"
        ) : (
          "还没有作品，从这里开始"
        )}
      </CardListNote>
    );
  } else if (scope === "mine") {
    body = list.items.map(canvasCard);
  } else if (scope === "drama") {
    body = dramas.items.map(dramaCard);
  } else if (scope === "marketing") {
    body = projects.items.map(projectCard);
  } else {
    body = mixWorks(list.items, dramas.items, projects.items).map((work, index) =>
      work.kind === "canvas"
        ? canvasCard(work.item, index)
        : work.kind === "drama"
          ? dramaCard(work.item, index)
          : projectCard(work.item, index),
    );
  }

  const Toolbar = studioEmbed ? "div" : AssetsToolbar;
  const sharedScope = scope === "shared-canvas" || scope === "shared-drama";
  const toolbar = (
    <Toolbar className={studioEmbed ? "project-tools" : "mt-6 mb-7"}>
      <div className={studioEmbed ? "project-scopes" : undefined}>
        <Segmented<WorksScope>
          variant={studioEmbed ? "flat" : "chrome"}
          label="作品范围"
          value={scope === "shared-drama" ? "shared-canvas" : scope}
          onChange={setScope}
          options={[
            { value: "all", label: "全部" },
            { value: "mine", label: studioEmbed ? "高级画布" : "个人画布" },
            ...(studioEmbed ? [{ value: "classic" as const, label: "经典画布" }] : []),
            { value: "drama", label: "个人短剧" },
            { value: "marketing", label: "个人营销片" },
            { value: "shared-canvas", label: "共享给我" },
          ]}
        />
      </div>
      <div className={studioEmbed ? "project-search-tools" : "ml-auto flex items-center gap-1"}>
        {showCanvases && (
          <ImportCanvasButton importing={canvasImport.importing} onPick={canvasImport.pick} />
        )}
        <AssetSearch
          value={list.query}
          onChange={list.setQuery}
          placeholder={studioEmbed ? "搜索项目" : "搜索"}
        />
      </div>
    </Toolbar>
  );
  if (scope === "classic" && studioEmbed)
    return <ClassicProjects key={list.keyword} keyword={list.keyword} toolbar={toolbar} />;
  const content = (
    <>
      {!studioEmbed && (
        <h1 className="pt-6 text-[28px] font-semibold tracking-[-0.025em] md:pt-10 md:text-[34px]">
          我的作品
        </h1>
      )}
      {toolbar}
      {showCanvases && <PendingDeliveries onComplete={list.reload} />}

      {(scope === "shared-canvas" || scope === "shared-drama") && (
        <div className="mb-5">
          <Segmented<WorksScope>
            label="共享作品类型"
            value={scope}
            onChange={setScope}
            options={[
              { value: "shared-canvas", label: "画布" },
              { value: "shared-drama", label: "短剧" },
            ]}
          />
        </div>
      )}
      <ProjectGridEntrance
        enabled={studioEmbed && !sharedScope}
        ready={!loading && !failed}
        className={GRID}
      >
        {scope === "shared-drama" || scope === "shared-canvas" ? (
          <SharedDramaList
            canvas={scope === "shared-canvas"}
            key={scope + list.keyword}
            keyword={list.keyword}
          />
        ) : studioEmbed && loading ? null : scope === "drama" ? (
          <NewStudioCard to="/drama" label="新建短剧" />
        ) : scope === "marketing" ? (
          <NewStudioCard to="/marketing" label="新建营销片" />
        ) : studioEmbed ? (
          <EmbeddedCreateCard label="新建画布" create={list.create} />
        ) : (
          <NewCanvasCard
            variant="panel"
            creating={list.creating}
            onCreate={() => void list.create()}
          />
        )}
        {scope !== "shared-drama" && scope !== "shared-canvas" && body}
      </ProjectGridEntrance>

      {(dramasMore || projectsMore) && !loading && (
        <div className="mt-8 flex justify-center gap-3">
          {dramasMore && (
            <Button
              variant="outline"
              className="rounded-full"
              disabled={dramas.loading}
              onClick={dramas.loadMore}
            >
              {dramas.loading ? "加载中…" : "加载更多短剧"}
            </Button>
          )}
          {projectsMore && (
            <Button
              variant="outline"
              className="rounded-full"
              disabled={projects.loading}
              onClick={projects.loadMore}
            >
              {projects.loading ? "加载中…" : "加载更多营销片"}
            </Button>
          )}
        </div>
      )}

      <ImportResultDialog
        report={canvasImport.pending?.report ?? null}
        onClose={canvasImport.closeReport}
        onOpen={canvasImport.openImported}
      />
      {/* 导入期间把用户锁在进度弹窗里，不能点列表、不能再选文件 */}
      <TransferProgressDialog
        open={canvasImport.importing}
        kind="import"
        cancelling={canvasImport.cancelling}
        onCancel={canvasImport.cancel}
      />
    </>
  );
  if (studioEmbed && sharedScope)
    return (
      <div className="embedded-projects">
        <div className="embedded-projects-main">
          <header>
            <h1>项目</h1>
          </header>
          {content}
        </div>
      </div>
    );
  if (studioEmbed)
    return (
      <ProjectsContent items={actionItems} resetKey={`${scope}:${list.keyword}`}>
        {content}
      </ProjectsContent>
    );
  return <div className="mx-auto w-full max-w-320 px-4 pb-24 md:px-10">{content}</div>;
}
