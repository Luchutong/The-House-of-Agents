/*
 * T3 Code-inspired Markdown renderer with interactive local file hyperlinks,
 * inline-code artifact chips (e.g. `/home/user/out.md`, `~/.config/app/token`, `src/app.ts:42`),
 * right-click file actions (Preview / Reveal in Explorer / Open in OS / Copy / @Mention),
 * and safe external http(s) link handling.
 */
import DOMPurify from "dompurify";
import { Copy, ExternalLink, FileCode, FolderOpen } from "lucide-react";
import { marked, Renderer } from "marked";
import { useMemo, type MouseEvent as ReactMouseEvent } from "react";
import {
  classifyMarkdownHref,
  inlineCodeFilePathCandidate,
  resolveFileLinkTarget,
  workspaceRelativePathOf,
} from "../lib/fileLinks";
import { useWorkbench } from "../state";

function escapeAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

const FILE_ICON_SVG =
  '<svg class="hoa-file-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M9.5 2H4.5A1.5 1.5 0 0 0 3 3.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V5.5L9.5 2Z"/>' +
  '<path d="M9.5 2v3.5H13"/>' +
  "</svg>";

const FOLDER_ICON_SVG =
  '<svg class="hoa-file-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.3 1.5h4.7A1.5 1.5 0 0 1 14 6v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12V4.5Z"/>' +
  "</svg>";

function buildFileAttrs(link: {
  resolvedPath: string;
  line?: number;
  endLine?: number;
  isDirectoryHint: boolean;
}): string {
  const attrs = [
    `data-hoa-file-path="${escapeAttr(link.resolvedPath)}"`,
    ...(link.line !== undefined ? [`data-hoa-file-line="${link.line}"`] : []),
    ...(link.endLine !== undefined ? [`data-hoa-file-end-line="${link.endLine}"`] : []),
    ...(link.isDirectoryHint ? ['data-hoa-file-dir="1"'] : []),
    `title="${escapeAttr(link.line ? `${link.resolvedPath}:${link.line}` : link.resolvedPath)}"`,
  ];
  return attrs.join(" ");
}

function renderMarkdownHtml(
  content: string,
  options: { workspaceRoot?: string; homeDir?: string },
): string {
  const renderer = new Renderer();

  renderer.codespan = ({ text }) => {
    const candidate = inlineCodeFilePathCandidate(text);
    if (candidate) {
      const resolved = resolveFileLinkTarget(candidate, options);
      if (resolved) {
        const icon = resolved.isDirectoryHint ? FOLDER_ICON_SVG : FILE_ICON_SVG;
        return `<a href="#" class="hoa-file-chip" ${buildFileAttrs(resolved)}>${icon}<span>${escapeHtml(text)}</span></a>`;
      }
    }
    return `<code>${escapeHtml(text)}</code>`;
  };

  renderer.link = function ({ href, title, tokens }) {
    const innerHtml = this.parser.parseInline(tokens);
    const classified = classifyMarkdownHref(href ?? "", options);
    if (classified?.kind === "file") {
      const icon = classified.link.isDirectoryHint ? FOLDER_ICON_SVG : FILE_ICON_SVG;
      return `<a href="#" class="hoa-file-link" ${buildFileAttrs(classified.link)}>${icon}<span>${innerHtml}</span></a>`;
    }
    if (classified?.kind === "external") {
      const titleAttr = title ? ` title="${escapeAttr(title)}"` : ` title="${escapeAttr(classified.url)}"`;
      return `<a href="${escapeAttr(classified.url)}" class="hoa-ext-link" data-hoa-external-url="${escapeAttr(classified.url)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${innerHtml}</a>`;
    }
    if (href && href.startsWith("#")) {
      return `<a href="${escapeAttr(href)}">${innerHtml}</a>`;
    }
    return innerHtml;
  };

  const raw = marked.parse(content, {
    async: false,
    gfm: true,
    breaks: true,
    renderer,
  });

  return DOMPurify.sanitize(typeof raw === "string" ? raw : "", {
    ADD_ATTR: [
      "target",
      "rel",
      "data-hoa-file-path",
      "data-hoa-file-line",
      "data-hoa-file-end-line",
      "data-hoa-file-dir",
      "data-hoa-external-url",
    ],
    ADD_TAGS: ["svg", "path"],
  });
}

export function RichMarkdown({
  content,
  className,
}: {
  content: string;
  className?: string;
}) {
  const {
    data,
    workspace,
    openFile,
    revealInExplorer,
    openPathInOs,
    openContextMenu,
    insertIntoComposer,
  } = useWorkbench();

  const workspaceRoot = workspace?.rootPath;
  const homeDir = data.environment.homeDir;

  const html = useMemo(
    () => renderMarkdownHtml(content, { workspaceRoot, homeDir }),
    [content, workspaceRoot, homeDir],
  );

  const handleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const anchor = target?.closest<HTMLAnchorElement>("a[data-hoa-file-path], a[data-hoa-external-url]");
    if (!anchor) return;

    const filePath = anchor.dataset.hoaFilePath;
    if (filePath) {
      e.preventDefault();
      e.stopPropagation();
      const line = anchor.dataset.hoaFileLine ? Number.parseInt(anchor.dataset.hoaFileLine, 10) : undefined;
      const endLine = anchor.dataset.hoaFileEndLine ? Number.parseInt(anchor.dataset.hoaFileEndLine, 10) : undefined;
      const isDirectoryHint = anchor.dataset.hoaFileDir === "1";
      if (isDirectoryHint) {
        void revealInExplorer(filePath, { openDirectory: true });
      } else {
        void openFile(filePath, {
          ...(line && Number.isFinite(line) ? { line } : {}),
          ...(endLine && Number.isFinite(endLine) ? { endLine } : {}),
        });
      }
      return;
    }

    const externalUrl = anchor.dataset.hoaExternalUrl;
    if (externalUrl) {
      e.preventDefault();
      e.stopPropagation();
      try {
        const parsed = new URL(externalUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
        const safeUrl = parsed.toString();
        if (window.hoaDesktop?.openExternal) {
          void window.hoaDesktop.openExternal(safeUrl);
        } else {
          window.open(safeUrl, "_blank", "noopener,noreferrer");
        }
      } catch {
        // Ignore malformed external URLs
      }
    }
  };

  const handleContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const anchor = target?.closest<HTMLAnchorElement>("a[data-hoa-file-path]");
    if (!anchor) return;
    const filePath = anchor.dataset.hoaFilePath;
    if (!filePath) return;

    e.preventDefault();
    e.stopPropagation();
    const line = anchor.dataset.hoaFileLine ? Number.parseInt(anchor.dataset.hoaFileLine, 10) : undefined;
    const endLine = anchor.dataset.hoaFileEndLine ? Number.parseInt(anchor.dataset.hoaFileEndLine, 10) : undefined;
    const isDirectoryHint = anchor.dataset.hoaFileDir === "1";
    const relPath = workspaceRelativePathOf(filePath, workspaceRoot);

    openContextMenu(e, [
      ...(!isDirectoryHint
        ? [
            {
              id: "preview-file",
              label: "在右侧面板打开预览",
              icon: FileCode,
              onSelect: () =>
                void openFile(filePath, {
                  ...(line && Number.isFinite(line) ? { line } : {}),
                  ...(endLine && Number.isFinite(endLine) ? { endLine } : {}),
                }),
            },
          ]
        : []),
      {
        id: "reveal-explorer",
        label: isDirectoryHint ? "在资源管理器中打开目录" : "在资源管理器中显示",
        icon: FolderOpen,
        onSelect: () => void revealInExplorer(filePath, { openDirectory: isDirectoryHint }),
      },
      ...(window.hoaDesktop?.openPathInOs
        ? [
            {
              id: "open-os",
              label: "使用系统默认程序打开",
              icon: ExternalLink,
              onSelect: () => void openPathInOs(filePath),
            },
          ]
        : []),
      { type: "separator", id: "sep-copy" },
      {
        id: "copy-abs-path",
        label: "复制完整路径",
        icon: Copy,
        onSelect: () => {
          void navigator.clipboard?.writeText(filePath).catch(() => undefined);
        },
      },
      ...(relPath
        ? [
            {
              id: "copy-rel-path",
              label: "复制工作区相对路径",
              icon: Copy,
              onSelect: () => {
                void navigator.clipboard?.writeText(relPath).catch(() => undefined);
              },
            },
            {
              id: "mention-path",
              label: "引用 @路径 到输入框",
              icon: FileCode,
              onSelect: () => insertIntoComposer(`@${relPath} `),
            },
          ]
        : []),
    ]);
  };

  return (
    <div
      className={className ? `hoa-markdown ${className}` : "hoa-markdown"}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
