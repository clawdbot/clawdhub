import { useAuthActions } from "@convex-dev/auth/react";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import {
  ArrowRight,
  Bookmark,
  ExternalLink,
  ChevronDown,
  Command,
  LayoutDashboard,
  Loader2,
  Menu,
  Monitor,
  Moon,
  MoreHorizontal,
  Plus,
  Search,
  Settings,
  Sun,
  UserRound,
  X,
} from "lucide-react";
import {
  type ComponentPropsWithRef,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { api } from "../../convex/_generated/api";
import {
  emitPublicSearchSubmission,
  emitAnalytics,
  publicAnalyticsContentId,
} from "../lib/analyticsEvents";
import { hasOfficialBadge, isSkillOfficial } from "../lib/badges";
import { gravatarUrl } from "../lib/gravatar";
import {
  navigateWithManualCatalogSearch,
  type ManualCatalogSearch,
} from "../lib/manualCatalogSearch";
import { PRIMARY_NAV_ITEMS, SECONDARY_NAV_ITEMS } from "../lib/nav-items";
import { buildPublisherProfileHref, buildSkillDetailHref } from "../lib/ownerRoute";
import { displayPluginPackageName } from "../lib/pluginRoutes";
import { presentationTitle } from "../lib/presentationTitle";
import { handleSignInError } from "../lib/signInError";
import { SITE_NAME } from "../lib/site";
import { buildTemplateDetailHref } from "../lib/templateRoutes";
import { applyTheme, useThemeMode } from "../lib/theme";
import { clearAuthError, setAuthError } from "../lib/useAuthError";
import { useAuthStatus } from "../lib/useAuthStatus";
import { usePluginRouteLinks } from "../lib/usePluginRouteLinks";
import {
  isUnifiedNativeSkillResult,
  useUnifiedSearch,
  type UnifiedCreatorResult,
  type UnifiedPluginResult,
  type UnifiedTemplateResult,
  type UnifiedSkillResult,
} from "../lib/useUnifiedSearch";
import { GitHubIcon as GitHubLogo } from "./BrandIcons";
import { MarketplaceIcon } from "./MarketplaceIcon";
import { OfficialBadge } from "./OfficialBadge";
import { Button } from "./ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "./ui/sheet";

const THEME_MODE_ITEMS = [
  { mode: "system", label: "System theme", Icon: Monitor },
  { mode: "light", label: "Light theme", Icon: Sun },
  { mode: "dark", label: "Dark theme", Icon: Moon },
] as const;
const CLAWHUB_BRAND_MARK_SRC = "/logo-transparent.png";

function subscribeToWindowScroll(onScroll: () => void) {
  window.addEventListener("scroll", onScroll, { passive: true });
  return () => window.removeEventListener("scroll", onScroll);
}

function isPageScrolled() {
  return window.scrollY > 0;
}

function useAppleSearchShortcut() {
  const [isApple, setIsApple] = useState(true);

  useEffect(() => {
    setIsApple(/Mac|iPhone|iPad|iPod/.test(navigator.userAgent));
  }, []);

  return isApple;
}

function NavSearchShortcutKbd({ isApple }: { isApple: boolean }) {
  return (
    <kbd className="navbar-search-kbd" aria-hidden="true">
      {isApple ? (
        <>
          <Command className="navbar-search-kbd-icon" aria-hidden="true" />
          <span className="navbar-search-kbd-key">K</span>
        </>
      ) : (
        <>
          <span className="navbar-search-kbd-key">Ctrl</span>
          <span className="navbar-search-kbd-plus">+</span>
          <span className="navbar-search-kbd-key">K</span>
        </>
      )}
    </kbd>
  );
}

type TypeaheadSection = "skills" | "plugins" | "templates" | "creators";

type TypeaheadItem =
  | {
      kind: "skill";
      key: string;
      result: UnifiedSkillResult;
    }
  | {
      kind: "plugin";
      key: string;
      result: UnifiedPluginResult;
    }
  | {
      kind: "template";
      key: string;
      result: UnifiedTemplateResult;
    }
  | {
      kind: "creator";
      key: string;
      result: UnifiedCreatorResult;
    }
  | {
      kind: "footer";
      key: string;
      section: TypeaheadSection;
      label: string;
    };

type TypeaheadGroup = {
  section: TypeaheadSection;
  label: string;
  items: TypeaheadItem[];
  startIndex: number;
};

type TypeaheadSnapshot = {
  query: string;
  groups: TypeaheadGroup[];
  items: TypeaheadItem[];
};

export default function Header() {
  const { isAuthenticated, isLoading, me } = useAuthStatus();
  const { signIn, signOut } = useAuthActions();
  const { theme, mode, setMode } = useThemeMode();
  const navigate = useNavigate();
  const location = useLocation();
  const isScrolled = useSyncExternalStore(subscribeToWindowScroll, isPageScrolled, () => false);

  const avatar = me?.image ?? (me?.email ? gravatarUrl(me.email) : undefined);
  const rawHandle = me?.handle ?? me?.displayName ?? "user";
  const handle = rawHandle.length > 25 ? `${rawHandle.slice(0, 25)}…` : rawHandle;
  const initial = (me?.displayName ?? me?.name ?? rawHandle).charAt(0).toUpperCase();
  const isAuthResolving = isLoading || (isAuthenticated && me === undefined);
  const profileHandle = useQuery(
    api.publishers.getMyProfileHandle,
    isAuthenticated && me ? {} : "skip",
  );
  const [navSearchQuery, setNavSearchQuery] = useState("");
  const manualCatalogSearchRef = useRef<ManualCatalogSearch | null>(null);
  const [typeaheadOpen, setTypeaheadOpen] = useState(false);
  const [typeaheadActiveKey, setTypeaheadActiveKey] = useState<string | null>(null);
  const [hoveredTypeahead, setHoveredTypeahead] = useState<TypeaheadSnapshot | null>(null);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);
  const mobileSearchWrapRef = useRef<HTMLDivElement | null>(null);
  const mobileSearchTriggerRef = useRef<HTMLButtonElement | null>(null);
  const navSearchInputRef = useRef<HTMLInputElement | null>(null);
  const mobileSearchInputRef = useRef<HTMLInputElement | null>(null);
  const isAppleSearchShortcut = useAppleSearchShortcut();
  const trimmedNavSearchQuery = navSearchQuery.trim();
  const hasNavSearchQuery = trimmedNavSearchQuery.length > 0;
  const showTypeahead = typeaheadOpen;
  const showMobileTypeahead = showTypeahead && hasNavSearchQuery;
  const {
    skillResults,
    pluginResults,
    templateResults,
    creatorResults,
    isSearching: typeaheadSearching,
    pluginSearchError,
    skillSearchError,
    templateSearchError,
  } = useUnifiedSearch(navSearchQuery, {
    manualCatalogSearch: manualCatalogSearchRef.current,
    detectPluginHasMore: false,
    publishPartialResults: true,
    debounceMs: 180,
    enabled: typeaheadOpen && hasNavSearchQuery,
    limits: { skills: 4, plugins: 4, templates: 4, creators: 4 },
  });
  const typeaheadSkillItems = useMemo<TypeaheadItem[]>(() => {
    if (!hasNavSearchQuery) return [];
    const items: TypeaheadItem[] = [];
    for (const result of skillResults) {
      const key = isUnifiedNativeSkillResult(result)
        ? `skill-${result.skill._id}`
        : `skills-sh-${result.result.externalId}`;
      items.push({ kind: "skill", key, result });
    }
    if (skillResults.length > 0) {
      items.push({
        kind: "footer",
        key: "footer-skills",
        section: "skills",
        label: `See skill results for "${trimmedNavSearchQuery}"`,
      });
    }
    return items;
  }, [hasNavSearchQuery, skillResults, trimmedNavSearchQuery]);

  const typeaheadPluginItems = useMemo<TypeaheadItem[]>(() => {
    if (!hasNavSearchQuery) return [];
    const items: TypeaheadItem[] = [];
    for (const result of pluginResults) {
      items.push({ kind: "plugin", key: `plugin-${result.plugin.name}`, result });
    }
    if (pluginResults.length > 0) {
      items.push({
        kind: "footer",
        key: "footer-plugins",
        section: "plugins",
        label: `See plugin results for "${trimmedNavSearchQuery}"`,
      });
    }
    return items;
  }, [hasNavSearchQuery, pluginResults, trimmedNavSearchQuery]);

  const typeaheadTemplateItems = useMemo<TypeaheadItem[]>(() => {
    if (!hasNavSearchQuery) return [];
    const items: TypeaheadItem[] = [];
    for (const result of templateResults) {
      items.push({ kind: "template", key: `template-${result.template.name}`, result });
    }
    if (templateResults.length > 0) {
      items.push({
        kind: "footer",
        key: "footer-templates",
        section: "templates",
        label: `See template results for "${trimmedNavSearchQuery}"`,
      });
    }
    return items;
  }, [hasNavSearchQuery, templateResults, trimmedNavSearchQuery]);

  const typeaheadCreatorItems = useMemo<TypeaheadItem[]>(() => {
    if (!hasNavSearchQuery) return [];
    const items: TypeaheadItem[] = [];
    for (const result of creatorResults) {
      items.push({ kind: "creator", key: `creator-${result.creator._id}`, result });
    }
    if (creatorResults.length > 0) {
      items.push({
        kind: "footer",
        key: "footer-creators",
        section: "creators",
        label: `See creator results for "${trimmedNavSearchQuery}"`,
      });
    }
    return items;
  }, [creatorResults, hasNavSearchQuery, trimmedNavSearchQuery]);

  const availableTypeahead = useMemo<TypeaheadSnapshot>(() => {
    const groups: TypeaheadGroup[] = [];
    const items: TypeaheadItem[] = [];
    for (const group of [
      { section: "plugins" as const, label: "Plugins", items: typeaheadPluginItems },
      { section: "skills" as const, label: "Skills", items: typeaheadSkillItems },
      { section: "templates" as const, label: "Templates", items: typeaheadTemplateItems },
      { section: "creators" as const, label: "Creators", items: typeaheadCreatorItems },
    ]) {
      if (group.items.length === 0) continue;
      groups.push({ ...group, startIndex: items.length });
      items.push(...group.items);
    }
    return { query: trimmedNavSearchQuery, groups, items };
  }, [
    typeaheadCreatorItems,
    typeaheadPluginItems,
    typeaheadSkillItems,
    typeaheadTemplateItems,
    trimmedNavSearchQuery,
  ]);
  const hoveredSnapshot =
    hoveredTypeahead?.query === trimmedNavSearchQuery ? hoveredTypeahead : null;
  const visibleTypeahead = hoveredSnapshot ?? availableTypeahead;
  const typeaheadItems = visibleTypeahead.items;
  const getPluginHref = usePluginRouteLinks(
    showTypeahead
      ? typeaheadItems.flatMap((item) => (item.kind === "plugin" ? [item.result.plugin] : []))
      : [],
  );
  const hasTypeaheadUpdates = Boolean(
    hoveredSnapshot &&
    (availableTypeahead.items.length !== typeaheadItems.length ||
      availableTypeahead.items.some((item, index) => item.key !== typeaheadItems[index]?.key) ||
      pluginSearchError ||
      skillSearchError ||
      templateSearchError),
  );
  // Later result groups can be inserted before a suggestion being used. Track
  // its identity so keyboard and pointer selection cannot jump to another row.
  const typeaheadActiveIndex = Math.max(
    0,
    typeaheadItems.findIndex((item) => item.key === typeaheadActiveKey),
  );
  const selectTypeaheadIndex = (index: number) => {
    setTypeaheadActiveKey(typeaheadItems[index]?.key ?? null);
  };
  const holdHoveredTypeahead = (index: number) => {
    selectTypeaheadIndex(index);
    // Keep click targets still beneath the pointer. New groups are applied on
    // mouse leave or an explicit update, rather than moving a different link under it.
    if (typeaheadSearching && !hoveredSnapshot) {
      setHoveredTypeahead(visibleTypeahead);
    }
  };
  const releaseHoveredTypeahead = () => setHoveredTypeahead(null);
  const updateTypeaheadResults = () => {
    releaseHoveredTypeahead();
    (mobileSearchOpen ? mobileSearchInputRef.current : navSearchInputRef.current)?.focus();
  };
  const activeTypeaheadItem = showTypeahead ? typeaheadItems[typeaheadActiveIndex] : undefined;
  const activeTypeaheadId = activeTypeaheadItem
    ? getTypeaheadOptionId(activeTypeaheadItem)
    : undefined;

  useEffect(() => {
    setTypeaheadActiveKey(null);
    setHoveredTypeahead(null);
  }, [trimmedNavSearchQuery]);

  useEffect(() => {
    if (!typeaheadOpen) setHoveredTypeahead(null);
  }, [typeaheadOpen]);

  useEffect(() => {
    if (!typeaheadOpen && !mobileSearchOpen) return () => {};
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (searchWrapRef.current?.contains(target)) return;
      if (mobileSearchWrapRef.current?.contains(target)) return;
      if (mobileSearchTriggerRef.current?.contains(target)) return;
      setTypeaheadOpen(false);
      setMobileSearchOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [typeaheadOpen, mobileSearchOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
      if (event.defaultPrevented) return;

      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT")
      ) {
        return;
      }

      event.preventDefault();
      // Use the rendered control so the shortcut follows the responsive layout.
      if (mobileSearchTriggerRef.current?.getClientRects().length) {
        setMobileSearchOpen(true);
        mobileSearchInputRef.current?.focus();
      } else {
        navSearchInputRef.current?.focus();
      }
      setTypeaheadOpen(true);
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const setThemeMode = (next: "system" | "light" | "dark") => {
    applyTheme(next, theme);
    setMode(next);
  };

  const handleNavSearchChange = (value: string) => {
    const query = value.trim();
    if (query !== trimmedNavSearchQuery) {
      manualCatalogSearchRef.current = { query, consumed: {} };
    }
    setNavSearchQuery(value);
    setTypeaheadOpen(true);
  };

  const openSearchResults = (type?: TypeaheadSection) => {
    // Search analytics describe skill and plugin catalog searches only.
    if (type !== "creators" && type !== "templates")
      emitPublicSearchSubmission(trimmedNavSearchQuery, type ?? "all", "header");
    void navigateWithManualCatalogSearch(manualCatalogSearchRef.current, () =>
      navigate({ to: "/search", search: { q: trimmedNavSearchQuery, type } }),
    );
  };

  const handleNavSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmedNavSearchQuery) return;
    openSearchResults();
    setNavSearchQuery("");
    setTypeaheadOpen(false);
    setMobileSearchOpen(false);
  };

  const navigateToTypeaheadItem = (item: TypeaheadItem) => {
    if (item.kind === "skill") {
      if (!isUnifiedNativeSkillResult(item.result)) {
        emitAnalytics("select_content", {
          content_type: "catalog_skill",
          content_id: publicAnalyticsContentId("catalog_skill", item.result.result.externalId),
          ui_location: "header",
        });
        void navigate({ to: item.result.result.route });
        setNavSearchQuery("");
        setTypeaheadOpen(false);
        setMobileSearchOpen(false);
        return;
      }
      const resultOwnerHandle = item.result.ownerHandle?.trim();
      if (!resultOwnerHandle) {
        openSearchResults("skills");
        setNavSearchQuery("");
        setTypeaheadOpen(false);
        setMobileSearchOpen(false);
        return;
      }
      emitAnalytics("select_content", {
        content_type: "skill",
        content_id: publicAnalyticsContentId("skill", item.result.skill._id),
        ui_location: "header",
      });
      void navigate({
        to: buildSkillDetailHref(resultOwnerHandle, item.result.skill.slug),
      });
    } else if (item.kind === "plugin") {
      emitAnalytics("select_content", {
        content_type: "plugin",
        content_id: publicAnalyticsContentId("plugin", item.result.plugin.name),
        ui_location: "header",
      });
      void navigate({
        to: getPluginHref(item.result.plugin),
      });
    } else if (item.kind === "template") {
      const templateHref = buildTemplateDetailHref(
        item.result.template.name,
        item.result.template.ownerHandle,
      );
      if (!templateHref) {
        openSearchResults("templates");
        setNavSearchQuery("");
        setTypeaheadOpen(false);
        setMobileSearchOpen(false);
        return;
      }
      void navigate({ to: templateHref });
    } else if (item.kind === "creator") {
      const publisherHandle = item.result.creator.handle.trim();
      if (!publisherHandle) {
        openSearchResults("creators");
        setNavSearchQuery("");
        setTypeaheadOpen(false);
        setMobileSearchOpen(false);
        return;
      }
      void navigate({
        to: buildPublisherProfileHref(publisherHandle),
      });
    } else {
      openSearchResults(item.section);
    }
    setNavSearchQuery("");
    setTypeaheadOpen(false);
    setMobileSearchOpen(false);
  };

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      // Native search clearing would fire onChange and reopen the typeahead.
      event.preventDefault();
      setTypeaheadOpen(false);
      setMobileSearchOpen(false);
      return;
    }
    // Leave composition keys to the IME, but prevent Enter from submitting the form.
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      if (event.key === "Enter") event.preventDefault();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Enter") {
      return;
    }
    if (!showTypeahead) {
      if (event.key === "ArrowDown" && trimmedNavSearchQuery) {
        setTypeaheadOpen(true);
        event.preventDefault();
      }
      return;
    }
    if (typeaheadItems.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      selectTypeaheadIndex((typeaheadActiveIndex + 1) % typeaheadItems.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      selectTypeaheadIndex(
        (typeaheadActiveIndex - 1 + typeaheadItems.length) % typeaheadItems.length,
      );
    } else if (event.key === "Enter") {
      const activeItem = typeaheadItems[typeaheadActiveIndex];
      if (!activeItem) return;
      event.preventDefault();
      navigateToTypeaheadItem(activeItem);
    }
  };

  return (
    <header className="navbar navbar-calm" data-scrolled={isScrolled ? "true" : undefined}>
      <div className="navbar-inner">
        <div className="navbar-top">
          <div className="navbar-calm-start">
            <div className="nav-mobile">
              <Sheet>
                <SheetTrigger asChild>
                  <button className="nav-mobile-trigger" type="button" aria-label="Open menu">
                    <Menu className="h-4 w-4" aria-hidden="true" />
                  </button>
                </SheetTrigger>
                <SheetContent side="left" className="mobile-nav-sheet">
                  <SheetHeader className="pr-10">
                    <SheetTitle>
                      <span className="mobile-nav-brand">
                        <img
                          src={CLAWHUB_BRAND_MARK_SRC}
                          alt=""
                          aria-hidden="true"
                          className="mobile-nav-brand-mark-image"
                        />
                        <span className="mobile-nav-brand-name">{SITE_NAME}</span>
                      </span>
                    </SheetTitle>
                  </SheetHeader>
                  <div className="mobile-nav-section">
                    <SheetClose asChild>
                      <Link to="/" className="mobile-nav-link">
                        Home
                      </Link>
                    </SheetClose>
                    {PRIMARY_NAV_ITEMS.map((item) => (
                      <SheetClose key={item.to + item.label} asChild>
                        <Link
                          to={item.to}
                          search={(item.search ?? {}) as never}
                          className="mobile-nav-link"
                        >
                          {item.label}
                        </Link>
                      </SheetClose>
                    ))}
                    {SECONDARY_NAV_ITEMS.map((item) => (
                      <SheetClose key={(item.href ?? item.to ?? "") + item.label} asChild>
                        {item.href ? (
                          <a
                            href={item.href}
                            className="mobile-nav-link"
                            target="_blank"
                            rel="noreferrer"
                          >
                            <span>{item.label}</span>
                            <ExternalLink
                              size={16}
                              className="mobile-nav-link-external"
                              aria-hidden="true"
                            />
                          </a>
                        ) : (
                          <Link
                            to={item.to}
                            search={(item.search ?? {}) as never}
                            className="mobile-nav-link"
                          >
                            {item.label}
                          </Link>
                        )}
                      </SheetClose>
                    ))}
                  </div>
                  {!isAuthResolving && !isAuthenticated ? (
                    <div className="mobile-nav-section mobile-nav-appearance-section">
                      <span className="mobile-nav-section-title">Appearance</span>
                      <NavbarThemeSwitcher mode={mode} onSetMode={setThemeMode} />
                    </div>
                  ) : null}
                </SheetContent>
              </Sheet>
            </div>

            <Link to="/" search={{}} className="brand">
              <span className="brand-mark">
                <img
                  src={CLAWHUB_BRAND_MARK_SRC}
                  alt=""
                  aria-hidden="true"
                  className="brand-mark-image"
                />
              </span>
              <span className="brand-name brand-name-responsive">{SITE_NAME}</span>
            </Link>

            <nav className="navbar-calm-rail" aria-label="Primary navigation">
              {PRIMARY_NAV_ITEMS.map((item) => (
                <HeaderNavTab
                  key={item.to + item.label}
                  className="navbar-calm-rail-link"
                  item={item}
                  pathname={location.pathname}
                />
              ))}
              {SECONDARY_NAV_ITEMS.map((item) => (
                <HeaderNavTab
                  key={(item.href ?? item.to ?? "") + item.label}
                  className="navbar-calm-rail-link navbar-calm-rail-link-secondary"
                  item={item}
                  pathname={location.pathname}
                />
              ))}
              {SECONDARY_NAV_ITEMS.length > 0 ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      className="navbar-calm-more-trigger"
                      type="button"
                      aria-label="More navigation"
                    >
                      <MoreHorizontal size={16} aria-hidden="true" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="navbar-calm-more-menu">
                    {SECONDARY_NAV_ITEMS.map((item) => (
                      <DropdownMenuItem key={(item.href ?? item.to ?? "") + item.label} asChild>
                        <HeaderNavTab
                          className="navbar-calm-more-link"
                          item={item}
                          pathname={location.pathname}
                        />
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </nav>
          </div>

          <div className="navbar-calm-center">
            <div className="navbar-search-wrap" ref={searchWrapRef}>
              <form
                className="navbar-search"
                onSubmit={handleNavSearch}
                role="search"
                aria-label="Site search"
              >
                <Search size={16} className="navbar-search-icon" aria-hidden="true" />
                <input
                  ref={navSearchInputRef}
                  className="navbar-search-input"
                  type="search"
                  role="combobox"
                  placeholder="Search skills, plugins, templates, and creators"
                  value={navSearchQuery}
                  onChange={(e) => handleNavSearchChange(e.target.value)}
                  onFocus={() => setTypeaheadOpen(true)}
                  onKeyDown={handleSearchKeyDown}
                  aria-label="Search"
                  aria-autocomplete="list"
                  aria-expanded={showTypeahead}
                  aria-controls="navbar-search-typeahead"
                  aria-activedescendant={activeTypeaheadId}
                  autoComplete="off"
                />
                <NavSearchShortcutKbd isApple={isAppleSearchShortcut} />
              </form>
              {showTypeahead && !mobileSearchOpen ? (
                <SearchTypeahead
                  activeIndex={typeaheadActiveIndex}
                  loading={typeaheadSearching}
                  hasUpdates={hasTypeaheadUpdates}
                  onLeave={releaseHoveredTypeahead}
                  onUpdate={updateTypeaheadResults}
                  pluginSearchError={hoveredSnapshot ? false : pluginSearchError}
                  skillSearchError={hoveredSnapshot ? false : skillSearchError}
                  templateSearchError={hoveredSnapshot ? false : templateSearchError}
                  onHoverItem={holdHoveredTypeahead}
                  onSelectItem={navigateToTypeaheadItem}
                  snapshot={visibleTypeahead}
                />
              ) : null}
            </div>
          </div>

          <div className="navbar-calm-actions nav-actions">
            <button
              ref={mobileSearchTriggerRef}
              className="navbar-search-mobile-trigger"
              type="button"
              aria-label={mobileSearchOpen ? "Close search" : "Search"}
              aria-expanded={mobileSearchOpen}
              onClick={() => {
                const nextOpen = !mobileSearchOpen;
                setMobileSearchOpen(nextOpen);
                setTypeaheadOpen(nextOpen && hasNavSearchQuery);
              }}
            >
              {mobileSearchOpen ? (
                <X size={18} aria-hidden="true" />
              ) : (
                <Search size={18} aria-hidden="true" />
              )}
            </button>
            {isAuthResolving ? (
              <div className="navbar-theme-switcher-skeleton" aria-hidden="true" />
            ) : !isAuthenticated ? (
              <NavbarThemeSwitcher mode={mode} onSetMode={setThemeMode} />
            ) : null}
            {isAuthenticated && me ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button className="user-trigger" type="button">
                    {avatar ? (
                      <img src={avatar} alt={me.displayName ?? me.name ?? "User avatar"} />
                    ) : (
                      <span className="user-menu-fallback">{initial}</span>
                    )}
                    <span className="user-trigger-handle truncate">@{handle}</span>
                    <ChevronDown className="user-menu-chevron" size={16} />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="user-dropdown-content">
                  {profileHandle ? (
                    <DropdownMenuItem asChild>
                      <Link
                        to="/$slug"
                        params={{ slug: profileHandle }}
                        className="flex items-center gap-2"
                      >
                        <UserRound size={14} aria-hidden="true" />
                        Profile
                      </Link>
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem asChild>
                    <Link to="/dashboard" className="flex items-center gap-2">
                      <LayoutDashboard size={14} aria-hidden="true" />
                      Dashboard
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link
                      to="/add"
                      search={{ kind: "skill", ownerHandle: undefined, method: undefined }}
                      className="flex items-center gap-2"
                    >
                      <Plus size={14} aria-hidden="true" />
                      Add skill or plugin
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link to="/stars" className="flex items-center gap-2">
                      <Bookmark size={14} aria-hidden="true" />
                      Bookmarks
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link to="/settings" className="flex items-center gap-2">
                      <Settings size={14} aria-hidden="true" />
                      Settings
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <div className="user-dropdown-theme-row" role="group" aria-label="Theme">
                    {THEME_MODE_ITEMS.map(({ mode: themeMode, label, Icon }) => (
                      <DropdownMenuItem
                        key={themeMode}
                        aria-label={label}
                        aria-current={mode === themeMode ? "true" : undefined}
                        className="user-dropdown-theme-button"
                        data-status={mode === themeMode ? "active" : undefined}
                        title={label}
                        onClick={() => setThemeMode(themeMode)}
                      >
                        <Icon size={15} aria-hidden="true" />
                        <span className="sr-only">{label}</span>
                      </DropdownMenuItem>
                    ))}
                  </div>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => void signOut()}>Sign out</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : isAuthResolving ? (
              <div className="github-sign-in-button auth-loading-placeholder" aria-hidden="true" />
            ) : (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  aria-label="Sign in with GitHub"
                  className="github-sign-in-button"
                  disabled={isLoading}
                  onClick={() => {
                    clearAuthError();
                    void signIn("github", { redirectTo: "/dashboard" })
                      .then((result) => {
                        if (result?.signingIn === false && !result.redirect) {
                          setAuthError("Sign in failed. Please try again.");
                        }
                      })
                      .catch(handleSignInError);
                  }}
                >
                  <GitHubLogo className="github-sign-in-logo" />
                  <span className="sign-in-full-copy" aria-hidden="true">
                    Sign in with GitHub
                  </span>
                  <span className="sign-in-compact-copy" aria-hidden="true">
                    Sign in
                  </span>
                </Button>
              </>
            )}
          </div>
        </div>

        {mobileSearchOpen ? (
          <button
            className="navbar-search-mobile-overlay"
            type="button"
            aria-label="Close search"
            tabIndex={-1}
            onPointerDown={() => {
              setTypeaheadOpen(false);
              setMobileSearchOpen(false);
            }}
          />
        ) : null}

        {/* Mobile search bar (expandable) */}
        {mobileSearchOpen ? (
          <div className="navbar-search-mobile-wrap" ref={mobileSearchWrapRef}>
            <form className="navbar-search-mobile" onSubmit={handleNavSearch}>
              <Search size={16} className="navbar-search-icon" aria-hidden="true" />
              <input
                ref={mobileSearchInputRef}
                className="navbar-search-input"
                type="search"
                role="combobox"
                placeholder="Search skills, plugins, templates, and creators"
                value={navSearchQuery}
                onChange={(e) => handleNavSearchChange(e.target.value)}
                onFocus={() => setTypeaheadOpen(true)}
                onKeyDown={handleSearchKeyDown}
                aria-label="Search"
                aria-autocomplete="list"
                aria-expanded={showMobileTypeahead}
                aria-controls="navbar-search-typeahead"
                aria-activedescendant={activeTypeaheadId}
                autoComplete="off"
                autoFocus
              />
              {hasNavSearchQuery ? (
                <button
                  className="navbar-search-mobile-clear"
                  type="button"
                  aria-label="Clear search"
                  onClick={() => {
                    setNavSearchQuery("");
                    setTypeaheadOpen(false);
                    mobileSearchInputRef.current?.focus();
                  }}
                >
                  Clear
                </button>
              ) : null}
            </form>
            {showMobileTypeahead ? (
              <SearchTypeahead
                activeIndex={typeaheadActiveIndex}
                loading={typeaheadSearching}
                hasUpdates={hasTypeaheadUpdates}
                onLeave={releaseHoveredTypeahead}
                onUpdate={updateTypeaheadResults}
                pluginSearchError={hoveredSnapshot ? false : pluginSearchError}
                skillSearchError={hoveredSnapshot ? false : skillSearchError}
                templateSearchError={hoveredSnapshot ? false : templateSearchError}
                onHoverItem={holdHoveredTypeahead}
                onSelectItem={navigateToTypeaheadItem}
                snapshot={visibleTypeahead}
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </header>
  );
}

type HeaderNavItem = (typeof PRIMARY_NAV_ITEMS)[number];

function HeaderNavTab({
  className,
  item,
  pathname,
  ...anchorProps
}: Omit<ComponentPropsWithRef<"a">, "href" | "children"> & {
  className: string;
  item: HeaderNavItem;
  pathname: string;
}) {
  const isActiveByPrefix = item.activePathPrefixes?.some((prefix) => pathname.startsWith(prefix));

  if (item.href) {
    return (
      <a
        {...anchorProps}
        href={item.href}
        className={className}
        data-status={isActiveByPrefix ? "active" : undefined}
      >
        {item.label}
      </a>
    );
  }

  return (
    <Link
      {...anchorProps}
      to={item.to}
      className={className}
      search={(item.search ?? {}) as never}
      data-status={isActiveByPrefix ? "active" : undefined}
    >
      {item.label}
    </Link>
  );
}

function SearchTypeahead({
  activeIndex,
  loading,
  hasUpdates,
  onLeave,
  onUpdate,
  pluginSearchError,
  skillSearchError,
  templateSearchError,
  onHoverItem,
  onSelectItem,
  snapshot,
}: {
  activeIndex: number;
  loading: boolean;
  hasUpdates: boolean;
  onLeave: () => void;
  onUpdate: () => void;
  pluginSearchError?: boolean;
  skillSearchError?: boolean;
  templateSearchError?: boolean;
  onHoverItem: (index: number) => void;
  onSelectItem: (item: TypeaheadItem) => void;
  snapshot: TypeaheadSnapshot;
}) {
  const { query, groups } = snapshot;
  const hasQuery = query.length > 0;
  const hasMatches = groups.length > 0;

  return (
    <div className="navbar-search-typeahead" id="navbar-search-typeahead" onMouseLeave={onLeave}>
      <div className="navbar-search-typeahead-panel">
        {!hasQuery ? (
          <div className="navbar-search-typeahead-status is-empty">
            <span className="navbar-search-typeahead-status-icon" aria-hidden="true">
              <Search size={17} />
            </span>
            <span>Start typing to search skills, plugins, templates, and creators</span>
          </div>
        ) : null}
        {hasQuery && loading && !hasMatches ? (
          <div className="navbar-search-typeahead-status is-loading">
            <span className="navbar-search-typeahead-status-icon" aria-hidden="true">
              <Loader2 className="navbar-search-typeahead-status-spinner" size={17} />
            </span>
            <span>Searching…</span>
          </div>
        ) : null}
        {hasQuery && !loading && skillSearchError ? (
          <div role="alert">Unable to search skills. Please try again later.</div>
        ) : null}
        {hasQuery && !loading && pluginSearchError ? (
          <div role="alert" className="navbar-search-typeahead-status">
            Unable to search plugins. Please try again later.
          </div>
        ) : null}
        {hasQuery && !loading && templateSearchError ? (
          <div role="alert" className="navbar-search-typeahead-status">
            Unable to search templates. Please try again later.
          </div>
        ) : null}
        {hasQuery &&
        !loading &&
        !hasMatches &&
        !pluginSearchError &&
        !skillSearchError &&
        !templateSearchError ? (
          <div className="navbar-search-typeahead-status">
            No skills, plugins, templates, or creators found for "{query}"
          </div>
        ) : null}
        {hasMatches ? (
          <div
            className="navbar-search-typeahead-results"
            role="listbox"
            aria-label="Search suggestions"
          >
            {groups.map((group) => (
              <div
                key={group.section}
                className="navbar-search-typeahead-section"
                role="group"
                aria-labelledby={`navbar-search-typeahead-${group.section}-heading`}
              >
                <div
                  id={`navbar-search-typeahead-${group.section}-heading`}
                  className="navbar-search-typeahead-heading"
                >
                  {group.label}
                </div>
                {group.items.map((item, index) => (
                  <TypeaheadRow
                    key={item.key}
                    active={activeIndex === group.startIndex + index}
                    item={item}
                    index={group.startIndex + index}
                    onHoverItem={onHoverItem}
                    onSelectItem={onSelectItem}
                  />
                ))}
              </div>
            ))}
          </div>
        ) : null}
        {hasQuery && hasUpdates ? (
          <div className="navbar-search-typeahead-status">
            <Button
              variant="ghost"
              size="sm"
              onMouseDown={(event) => event.preventDefault()}
              onClick={onUpdate}
            >
              Update results
            </Button>
          </div>
        ) : null}
        {hasQuery && loading && hasMatches ? (
          <div
            className="navbar-search-typeahead-status is-loading"
            role="status"
            aria-label="Searching"
          >
            <Loader2
              className="navbar-search-typeahead-status-spinner"
              size={17}
              aria-hidden="true"
            />
            <span>Searching…</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function TypeaheadRow({
  active,
  index,
  item,
  onHoverItem,
  onSelectItem,
}: {
  active: boolean;
  index: number;
  item: TypeaheadItem;
  onHoverItem: (index: number) => void;
  onSelectItem: (item: TypeaheadItem) => void;
}) {
  const rowRef = useRef<HTMLButtonElement | null>(null);
  const body = getTypeaheadRowBody(item);

  useEffect(() => {
    if (!active) return;
    rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [active, index]);

  return (
    <button
      ref={rowRef}
      id={getTypeaheadOptionId(item)}
      className={`navbar-search-typeahead-row${active ? " is-active" : ""}${item.kind === "footer" ? " is-footer" : ""}`}
      type="button"
      role="option"
      aria-selected={active}
      onMouseEnter={() => onHoverItem(index)}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onSelectItem(item)}
    >
      <TypeaheadRowIcon item={item} />
      <span className="navbar-search-typeahead-copy">
        <span className="navbar-search-typeahead-title">{body.title}</span>
        {body.meta ? <span className="navbar-search-typeahead-meta">{body.meta}</span> : null}
      </span>
      {item.kind === "footer" ? <ArrowRight size={14} aria-hidden="true" /> : null}
    </button>
  );
}

function getTypeaheadOptionId(item: TypeaheadItem) {
  return `navbar-search-typeahead-${item.key.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

function TypeaheadRowIcon({ item }: { item: TypeaheadItem }) {
  if (item.kind === "skill") {
    if (!isUnifiedNativeSkillResult(item.result)) {
      return (
        <span className="navbar-search-typeahead-icon" aria-hidden="true">
          <MarketplaceIcon kind="skill" label={item.result.result.displayName} size="xs" />
        </span>
      );
    }
    const label = presentationTitle(item.result.skill.displayName, item.result.skill.slug);
    return (
      <span className="navbar-search-typeahead-icon" aria-hidden="true">
        <MarketplaceIcon
          kind="skill"
          label={label}
          imageUrl={item.result.skill.icon}
          skill={item.result.skill}
          size="xs"
        />
      </span>
    );
  }

  if (item.kind === "plugin") {
    const label = presentationTitle(item.result.plugin.displayName, item.result.plugin.name);
    return (
      <span className="navbar-search-typeahead-icon" aria-hidden="true">
        <MarketplaceIcon
          kind="plugin"
          label={label}
          imageUrl={item.result.plugin.icon}
          rasterAssetUrl={item.result.plugin.iconAssetUrl}
          size="xs"
        />
      </span>
    );
  }

  if (item.kind === "template") {
    const label = presentationTitle(item.result.template.displayName, item.result.template.name);
    return (
      <span className="navbar-search-typeahead-icon" aria-hidden="true">
        <MarketplaceIcon
          kind="template"
          label={label}
          imageUrl={item.result.template.icon}
          rasterAssetUrl={item.result.template.iconAssetUrl}
          size="xs"
        />
      </span>
    );
  }

  if (item.kind === "creator") {
    const publisher = item.result.creator;
    return (
      <span className="navbar-search-typeahead-icon" aria-hidden="true">
        <MarketplaceIcon
          kind={publisher.kind === "org" ? "org" : "user"}
          label={publisher.displayName}
          imageUrl={publisher.image}
          size="xs"
        />
      </span>
    );
  }

  return null;
}

function getTypeaheadRowBody(item: TypeaheadItem) {
  if (item.kind === "skill") {
    if (!isUnifiedNativeSkillResult(item.result)) {
      const external = item.result.result;
      const owner =
        external.owner && external.repo ? `${external.owner}/${external.repo}` : "skills.sh";
      return {
        title: external.displayName,
        meta: <TypeaheadPublisherMeta owner={owner} official={false} packageName={external.slug} />,
      };
    }
    const owner = item.result.ownerHandle ? `@${item.result.ownerHandle}` : "Skill";
    return {
      title: presentationTitle(item.result.skill.displayName, item.result.skill.slug),
      meta: (
        <TypeaheadPublisherMeta
          owner={owner}
          official={hasOfficialBadge(
            isSkillOfficial(item.result.skill),
            item.result.owner?.official,
          )}
          packageName={item.result.skill.slug}
        />
      ),
    };
  }
  if (item.kind === "plugin") {
    const packageName = displayPluginPackageName(item.result.plugin.name);
    const owner = item.result.plugin.ownerHandle ? `@${item.result.plugin.ownerHandle}` : null;
    return {
      title: presentationTitle(item.result.plugin.displayName, item.result.plugin.name),
      meta: (
        <TypeaheadPublisherMeta
          owner={owner}
          official={hasOfficialBadge(
            item.result.plugin.isOfficial,
            item.result.plugin.ownerOfficial,
          )}
          packageName={packageName}
        />
      ),
    };
  }
  if (item.kind === "template") {
    const template = item.result.template;
    return {
      title: presentationTitle(template.displayName, template.name),
      meta: (
        <TypeaheadPublisherMeta
          owner={template.ownerHandle ? `@${template.ownerHandle}` : null}
          official={hasOfficialBadge(template.isOfficial, template.ownerOfficial)}
          packageName={displayPluginPackageName(template.name)}
        />
      ),
    };
  }
  if (item.kind === "creator") {
    const publisher = item.result.creator;
    return {
      title: publisher.displayName,
      meta: (
        <TypeaheadCreatorMeta
          handle={`@${publisher.handle}`}
          official={publisher.official === true}
        />
      ),
    };
  }
  return {
    title: item.label,
    meta: null,
  };
}

function TypeaheadPublisherMeta({
  owner,
  official,
  packageName,
}: {
  owner: string | null;
  official: boolean;
  packageName: string;
}) {
  return (
    <>
      {owner ? <span className="navbar-search-typeahead-publisher">{owner}</span> : null}
      {official ? <OfficialBadge /> : null}
      {owner ? <span className="navbar-search-typeahead-separator"> / </span> : null}
      <span className="navbar-search-typeahead-package">{packageName}</span>
    </>
  );
}

function TypeaheadCreatorMeta({ handle, official }: { handle: string; official: boolean }) {
  return (
    <>
      <span className="navbar-search-typeahead-publisher">{handle}</span>
      {official ? <OfficialBadge /> : null}
    </>
  );
}
function NavbarThemeSwitcher({
  mode,
  onSetMode,
}: {
  mode: (typeof THEME_MODE_ITEMS)[number]["mode"];
  onSetMode: (mode: (typeof THEME_MODE_ITEMS)[number]["mode"]) => void;
}) {
  return (
    <div className="navbar-theme-switcher" role="group" aria-label="Theme mode">
      {THEME_MODE_ITEMS.map(({ mode: themeMode, label, Icon }) => (
        <button
          key={themeMode}
          type="button"
          className={`navbar-theme-switcher-btn${mode === themeMode ? " is-active" : ""}`}
          aria-label={label}
          aria-pressed={mode === themeMode}
          title={label}
          onClick={(event) => {
            onSetMode(themeMode);
            event.currentTarget.blur();
          }}
        >
          <Icon size={16} aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
