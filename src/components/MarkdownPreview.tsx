import rehypeShikiFromHighlighter from "@shikijs/rehype/core";
import {
  isValidElement,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import ReactMarkdown, { type UrlTransform } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeSlug from "rehype-slug";
import remarkGfm from "remark-gfm";
import type { PluggableList } from "unified";
import { visit } from "unist-util-visit";
import { rehypeProxyImages } from "../lib/rehypeProxyImages";
import { isDarkThemeResolved, onThemeChange } from "../lib/theme";
import { cn } from "../lib/utils";
import { CodeWrapToggleButton, useCodeWrapToggle } from "./CodeWrapToggle";

interface MarkdownPreviewProps {
  children: string;
  className?: string;
  /** Compact typography for Markdown embedded in scanner findings. */
  variant?: "document" | "report";
  /** Enable Shiki syntax highlighting for fenced code blocks. Default: true. */
  highlight?: boolean;
  /** Parse raw HTML before sanitizing. Literal source excerpts can keep the Markdown tree as-is. */
  parseRawHtml?: boolean;
  urlTransform?: UrlTransform;
  /** Opt-in, page-scoped heading anchors. Other Markdown surfaces keep their current IDs. */
  headingIdPrefix?: string;
  /**
   * Base URL used to resolve relative <img src> values inside the README
   * (e.g. `./images/foo.png`). When set, relative sources are resolved
   * against this base and then routed through the standard image proxy.
   * Typical value: a `raw.githubusercontent.com/<repo>/<commit>/<dir>/` URL
   * derived from the package release's `verification.sourceRepo` +
   * `verification.sourceCommit`. Must end with `/`.
   */
  assetBaseUrl?: string;
}

const schema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), "picture", "source"],
  attributes: {
    ...defaultSchema.attributes,
    "*": [...(defaultSchema.attributes?.["*"] ?? []), "align"],
    img: [...(defaultSchema.attributes?.img ?? []), "width", "height"],
    source: ["media", "srcSet", "srcset", "type"],
    picture: [],
  },
};

type MarkdownHtmlTree = Parameters<ReturnType<typeof rehypeRaw>>[0];

function visitMarkdownCodeText(
  tree: MarkdownHtmlTree,
  onText: (offset: number, node: { value: string }) => void,
) {
  visit(tree, "element", (node) => {
    if (node.tagName !== "pre") return;
    const code = node.children[0];
    const offset = node.position?.start.offset;
    if (offset === undefined || code?.type !== "element" || code.tagName !== "code") return;
    const text = code.children[0];
    if (code.children.length === 1 && text?.type === "text") onText(offset, text);
  });
}

function rehypeRawPreservingCodeWhitespace() {
  const parse = rehypeRaw();
  return (...args: Parameters<typeof parse>) => {
    const leadingCodeText = new Map<number, string>();
    visitMarkdownCodeText(args[0], (offset, text) => {
      if (text.value.startsWith("\n")) leadingCodeText.set(offset, text.value);
    });

    const tree = parse(...args);
    if (leadingCodeText.size > 0) {
      // Only restore the newline that raw reparsing drops from a Markdown code block.
      // Literal HTML is still a raw node when the original text is collected.
      visitMarkdownCodeText(tree, (offset, text) => {
        const original = leadingCodeText.get(offset);
        if (original?.slice(1) === text.value) text.value = original;
      });
    }
    return tree;
  };
}

// Order matters: rehype-sanitize runs BEFORE rehype-shiki so sanitize only
// sees user-authored HTML; shiki's trusted styled output flows through after.
// rehypeProxyImages rewrites after sanitize so we rewrite only already-safe
// image URLs (sanitize strips event handlers, javascript: URLs).
function buildBaseRehype(
  assetBaseUrl: string | undefined,
  headingIdPrefix: string | undefined,
  parseRawHtml: boolean,
): PluggableList {
  const plugins: PluggableList = [
    ...(parseRawHtml ? [rehypeRawPreservingCodeWhitespace] : []),
    [rehypeSanitize, schema],
    [rehypeProxyImages, { assetBaseUrl }],
  ];
  if (headingIdPrefix) plugins.push([rehypeSlug, { prefix: headingIdPrefix }]);
  return plugins;
}

const SHIKI_THEMES = ["github-light", "github-dark"] as const;
type ShikiTheme = (typeof SHIKI_THEMES)[number];

function resolveShikiTheme(): ShikiTheme {
  return isDarkThemeResolved() ? "github-dark" : "github-light";
}

function subscribeShikiTheme(onStoreChange: () => void) {
  if (typeof document === "undefined") return () => undefined;

  const syncTheme = () => onStoreChange();
  const removeThemeListener = onThemeChange(syncTheme);
  const observer = new MutationObserver(syncTheme);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme-resolved"],
  });

  return () => {
    removeThemeListener();
    observer.disconnect();
  };
}

function getShikiThemeServerSnapshot(): ShikiTheme {
  return "github-light";
}

function useShikiTheme(): ShikiTheme {
  return useSyncExternalStore(subscribeShikiTheme, resolveShikiTheme, getShikiThemeServerSnapshot);
}

const SHIKI_LANGS = [
  "bash",
  "sh",
  "shell",
  "ts",
  "tsx",
  "js",
  "jsx",
  "json",
  "yaml",
  "md",
  "python",
  "nix",
  "http",
  "html",
  "css",
  "toml",
  "rust",
  "go",
  "dockerfile",
  "diff",
];

let highlighterPromise: Promise<unknown> | null = null;

function loadHighlighter(): Promise<unknown> {
  if (!highlighterPromise) {
    highlighterPromise = Promise.all([
      import("shiki/dist/core.mjs"),
      import("shiki/dist/engine-javascript.mjs"),
      import("shiki/dist/langs.mjs"),
      import("shiki/dist/themes.mjs"),
    ]).then(
      ([
        { createBundledHighlighter },
        { createJavaScriptRegexEngine },
        { bundledLanguages },
        { bundledThemes },
      ]) =>
        createBundledHighlighter({
          langs: bundledLanguages,
          themes: bundledThemes,
          engine: () => createJavaScriptRegexEngine(),
        })({
          themes: [...SHIKI_THEMES],
          langs: SHIKI_LANGS,
        }),
    );
  }
  return highlighterPromise;
}

type MermaidApi = (typeof import("mermaid"))["default"];

let mermaidPromise: Promise<MermaidApi> | null = null;

function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then(({ default: mermaid }) => {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme: "neutral",
      });
      return mermaid;
    });
  }
  return mermaidPromise;
}

type MermaidRenderState =
  | { status: "loading" }
  | { status: "rendered"; svg: string }
  | { status: "error"; message: string };

function stringifyReactNode(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(stringifyReactNode).join("");
  if (isValidElement<{ children?: ReactNode }>(node))
    return stringifyReactNode(node.props.children);
  return "";
}

function getCodeLanguage(className: string) {
  const match = /\blanguage-([a-z0-9_+-]+)\b/i.exec(className);
  return match?.[1]?.toLowerCase() ?? "text";
}

function removeMermaidRenderArtifacts(diagramId: string) {
  for (const id of [diagramId, `d${diagramId}`, `i${diagramId}`]) {
    document.getElementById(id)?.remove();
  }
}

function MermaidDiagram({ source }: { source: string }) {
  const rawId = useId();
  const diagramId = useMemo(
    () => `clawhub-mermaid-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`,
    [rawId],
  );
  const [state, setState] = useState<MermaidRenderState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });

    loadMermaid()
      .then(async (mermaid) => {
        let svg: string;
        try {
          ({ svg } = await mermaid.render(diagramId, source));
        } finally {
          removeMermaidRenderArtifacts(diagramId);
        }
        if (!cancelled) setState({ status: "rendered", svg });
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState({
            status: "error",
            message: error instanceof Error ? error.message : "Unable to render Mermaid diagram",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [diagramId, source]);

  if (state.status === "error") {
    return (
      <pre className="mermaid-diagram-error" data-mermaid-error={state.message}>
        <code className="language-mermaid">{source}</code>
      </pre>
    );
  }

  return (
    <div className="mermaid-diagram" data-mermaid-diagram="" data-state={state.status}>
      {state.status === "rendered" ? (
        <div className="mermaid-diagram__svg" dangerouslySetInnerHTML={{ __html: state.svg }} />
      ) : (
        <span className="mermaid-diagram__loading">Rendering diagram...</span>
      )}
    </div>
  );
}

function MarkdownPre({ children, ...props }: ComponentPropsWithoutRef<"pre">) {
  const child = Array.isArray(children) ? children[0] : children;

  if (isValidElement<{ className?: string; children?: ReactNode }>(child)) {
    const className = child.props.className ?? "";
    if (/\blanguage-mermaid\b/i.test(className)) {
      const source = stringifyReactNode(child.props.children).replace(/\n$/, "");
      return <MermaidDiagram source={source} />;
    }
  }

  return <MarkdownCodeBlock {...props}>{children}</MarkdownCodeBlock>;
}

function MarkdownCodeBlock({ children, className, ...props }: ComponentPropsWithoutRef<"pre">) {
  const child = Array.isArray(children) ? children[0] : children;
  const childClassName = isValidElement<{ className?: string }>(child)
    ? (child.props.className ?? "")
    : "";
  const language = getCodeLanguage(`${className ?? ""} ${childClassName}`);
  const source = stringifyReactNode(children).replace(/\n$/, "");
  const { preRef, isWrapped, canWrap, toggleWrap } = useCodeWrapToggle(source);

  return (
    <figure className={cn("markdown-code-block", isWrapped && "is-wrapped")}>
      <figcaption className="markdown-code-block-toolbar">
        <span className="markdown-code-block-language">{language}</span>
        {canWrap ? (
          <span className="markdown-code-block-actions">
            <CodeWrapToggleButton isWrapped={isWrapped} onToggle={toggleWrap} />
          </span>
        ) : null}
      </figcaption>
      <pre
        {...props}
        ref={preRef}
        className={cn("markdown-code-block-pre", className)}
        data-wrap={isWrapped}
      >
        {children}
      </pre>
    </figure>
  );
}

const MARKDOWN_COMPONENTS = {
  pre: MarkdownPre,
};

export function MarkdownPreview({
  children,
  className,
  variant = "document",
  highlight = true,
  parseRawHtml = true,
  urlTransform,
  assetBaseUrl,
  headingIdPrefix,
}: MarkdownPreviewProps) {
  const [highlighter, setHighlighter] = useState<unknown>(null);
  const shikiTheme = useShikiTheme();
  const preview = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    // Inspect the rendered document, not the source: inline code needs no grammar,
    // and nested Markdown or sanitized HTML can produce a block without a fence.
    if (highlight && !highlighter && preview.current?.querySelector("pre code")) {
      loadHighlighter()
        .then((h) => {
          if (!cancelled) setHighlighter(h);
        })
        .catch(() => {
          // Shiki failed to initialize — keep plain rendering.
        });
    }
    return () => {
      cancelled = true;
    };
  }, [children, highlight, highlighter]);

  const rehypePlugins = useMemo<PluggableList>(() => {
    const baseRehype = buildBaseRehype(assetBaseUrl, headingIdPrefix, parseRawHtml);
    if (highlight && highlighter) {
      return [
        ...baseRehype,
        [
          rehypeShikiFromHighlighter,
          highlighter,
          { theme: shikiTheme, addLanguageClass: true, fallbackLanguage: "text" },
        ],
      ];
    }
    return baseRehype;
  }, [highlight, highlighter, assetBaseUrl, headingIdPrefix, parseRawHtml, shikiTheme]);

  return (
    <div
      ref={preview}
      className={cn("markdown", variant === "report" && "markdown-report", className)}
    >
      <ReactMarkdown
        key={shikiTheme}
        remarkPlugins={[remarkGfm]}
        rehypePlugins={rehypePlugins}
        components={MARKDOWN_COMPONENTS}
        urlTransform={urlTransform}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
