"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { ArrowRight, BookmarkPlus, Edit3, Globe, GlobeLock, Loader2, MoreHorizontal, Plus, Search, Trash2, X } from "lucide-react"
import { PublicKnowledgeBases } from "./_components/home-public-kbs"
import { GuestHome } from "./_components/guest-home"
import { useAppShell } from "./_components/app-shell-context"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import { WorkspaceSwitcher } from "@/components/workspace/workspace-switcher"
import { WorkspaceMembersDialog } from "@/components/workspace/workspace-members-dialog"
import { WorkspaceJoinDialog } from "@/components/workspace/workspace-join-dialog"
import { toast } from "@/components/ui/use-toast"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { useAuth } from "@/lib/auth/AuthContext"
import { formatDate } from "@/lib/format"
import type { Language } from "@/lib/i18n/translations"
import { useErrorToast } from "@/lib/hooks/use-error-toast"
import { useLanguage } from "@/lib/i18n/LanguageContext"
import { displayWorkspaceName } from "@/lib/i18n/workspace-name"
import { KnowledgeBase, WorkspaceSummary } from "@/lib/types"
import { httpClient, HttpError } from "@/lib/http/client"
import { isValidUuid } from "@/lib/validation"
import { cn } from "@/lib/utils"

// ── Constants ──────────────────────────────────────────────────────────────────
const RECENTS_KEY = "rag-studio-recent-kbs"
const MAX_RECENTS = 4
const ACTIVE_WORKSPACE_KEY = "knowflow-active-workspace"

// ── Types ──────────────────────────────────────────────────────────────────────
type KnowledgeBaseErrorData = {
  code?: string
  failedKeys?: string[]
}

// ── Helpers ────────────────────────────────────────────────────────────────────
function sortKnowledgeBases(items: KnowledgeBase[]) {
  return [...items].sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  )
}

function getRecentIds(): string[] {
  if (typeof window === "undefined") return []
  try {
    return JSON.parse(localStorage.getItem(RECENTS_KEY) || "[]")
  } catch {
    return []
  }
}

function pushRecentId(id: string) {
  const ids = getRecentIds().filter((r) => r !== id)
  localStorage.setItem(RECENTS_KEY, JSON.stringify([id, ...ids].slice(0, MAX_RECENTS)))
}

function removeRecentId(id: string) {
  const ids = getRecentIds().filter((r) => r !== id)
  localStorage.setItem(RECENTS_KEY, JSON.stringify(ids))
}

function getStoredWorkspaceId(): string | null {
  if (typeof window === "undefined") return null
  return localStorage.getItem(ACTIVE_WORKSPACE_KEY)
}

function setStoredWorkspaceId(id: string | null) {
  if (id) {
    localStorage.setItem(ACTIVE_WORKSPACE_KEY, id)
  } else {
    localStorage.removeItem(ACTIVE_WORKSPACE_KEY)
  }
}

// ── Recents Strip ──────────────────────────────────────────────────────────────
function RecentsStrip({
  kbs,
  recentIds,
  onRemove,
  t,
}: {
  kbs: KnowledgeBase[]
  recentIds: string[]
  onRemove: (id: string) => void
  t: ReturnType<typeof useLanguage>["home"]
}) {
  const recents = recentIds
    .map((id) => kbs.find((k) => k.id === id))
    .filter((k): k is KnowledgeBase => Boolean(k))

  if (!recents.length) return null

  return (
    <div className="mb-8">
      <p className="mb-3 font-sans text-[10px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
        {t.recentlyOpened}
      </p>
      <div className="flex flex-wrap gap-2">
        {recents.map((kb) => (
          <div key={kb.id} className="group/chip flex items-center rounded-lg border border-border bg-card transition-colors hover:bg-secondary">
            <Link
              href={`/knowledge-bases/${kb.id}/chat`}
              onClick={() => pushRecentId(kb.id)}
              className="flex cursor-pointer items-center gap-2 px-3.5 py-2"
            >
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-(--card-accent-0)" />
              <span className="max-w-40 truncate font-sans text-xs font-medium text-foreground">{kb.name}</span>
            </Link>
            <button
              onClick={() => onRemove(kb.id)}
              className="mr-1.5 cursor-pointer rounded-full p-0.5 text-muted-foreground transition-opacity hover:text-foreground md:opacity-0 md:group-hover/chip:opacity-100"
              aria-label={t.removeFromRecents}
            >
              <X className="size-3 " />
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}

// ── KB Card ────────────────────────────────────────────────────────────────────
function KBCard({
  kb,
  index,
  onEdit,
  onDelete,
  onAddToRecent,
  onToggleVisibility,
  canPublish,
  isRecent,
  t,
  language,
}: {
  kb: KnowledgeBase
  index: number
  onEdit: (kb: KnowledgeBase) => void
  onDelete: (kb: KnowledgeBase) => void
  onAddToRecent: (kb: KnowledgeBase) => void
  onToggleVisibility: (kb: KnowledgeBase) => void
  /** Site admins only (ADR-016). */
  canPublish: boolean
  isRecent: boolean
  t: ReturnType<typeof useLanguage>["home"]
  language: Language
}) {
  const volNum = String(index + 1).padStart(2, "0")
  const accentVar = `var(--card-accent-${index % 5})`

  return (
    <div className="group relative">
      {/* Context menu */}
      <div className="absolute right-2 top-2 z-10">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 rounded-full transition-opacity hover:bg-foreground/8 md:opacity-0 md:group-hover:opacity-100 dark:hover:bg-foreground/10"
              aria-label={t.actions}
            >
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44 rounded-xl p-1.5">
            <DropdownMenuItem onSelect={() => onEdit(kb)}>
              <Edit3 className="size-4" />
              {t.edit}
            </DropdownMenuItem>
            {!isRecent && (
              <DropdownMenuItem onSelect={() => onAddToRecent(kb)}>
                <BookmarkPlus className="size-4" />
                {t.addToRecent}
              </DropdownMenuItem>
            )}
            {canPublish && (
              <DropdownMenuItem onSelect={() => onToggleVisibility(kb)}>
                {kb.visibility === "public" ? (
                  <GlobeLock className="size-4" />
                ) : (
                  <Globe className="size-4" />
                )}
                {kb.visibility === "public" ? t.unpublishAction : t.publishAction}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              onSelect={() => onDelete(kb)}
              className="text-destructive focus:text-destructive"
            >
              <Trash2 className="size-4" />
              {t.delete}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <Link
        href={`/knowledge-bases/${kb.id}/chat`}
        onClick={() => pushRecentId(kb.id)}
        className={cn(
          "home-card-enter flex h-40 cursor-pointer flex-col justify-between rounded-2xl bg-card p-4 sm:h-55",
          "transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-[0_8px_28px_rgba(0,0,0,0.10)] dark:hover:shadow-[0_8px_28px_rgba(0,0,0,0.35)]"
        )}
        style={{
          borderTop: `4px solid ${accentVar}`,
          animationDelay: `${index * 55}ms`,
        }}
      >
        {/* pr-7 keeps the public badge clear of the absolutely-positioned menu button */}
        <span className="flex items-center justify-between pr-7 font-mono text-[11px] font-medium text-muted-foreground">
          {volNum}
          {kb.visibility === "public" && (
            <span className="flex items-center gap-1 font-sans text-[10px] text-primary">
              <Globe className="size-3" />
              {t.publicBadge}
            </span>
          )}
        </span>
        <div>
          <p className="font-sans line-clamp-2 text-[18px] font-semibold leading-snug tracking-[-0.015em] text-foreground">
            {kb.name}
          </p>
          <div className="mt-2.5 flex items-center justify-between">
            <p className="font-sans tabular-nums text-[11px] text-muted-foreground">{formatDate(kb.updatedAt, language)}</p>
            <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
          </div>
        </div>
      </Link>
    </div>
  )
}

// ── New KB card ────────────────────────────────────────────────────────────────
function NewKBCard({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button
      onClick={onClick}
      className="flex h-40 w-full cursor-pointer flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-foreground/15 bg-transparent text-muted-foreground transition-colors hover:border-foreground/25 hover:bg-card/60 sm:h-55 dark:border-foreground/10 dark:hover:border-foreground/20 dark:hover:bg-card/60"
    >
      <span className="font-display text-[44px] font-light italic leading-none text-muted-foreground/50">+</span>
      <span className="font-sans text-[10px] font-medium uppercase tracking-widest text-muted-foreground/70">
        {label}
      </span>
    </button>
  )
}

// ── Empty State ────────────────────────────────────────────────────────────────
function EmptyState({ onCreate, t }: { onCreate: () => void; t: ReturnType<typeof useLanguage>["home"] }) {
  return (
    <div className="flex flex-col items-center gap-6 py-24 text-center">
      <p className="text-[38px] font-bold leading-none tracking-[-0.01em] text-foreground/50 sm:text-[48px]">
        {t.emptyCollectionTitle}
      </p>
      <p className="text-sm text-muted-foreground">{t.noKnowledgeBasesHint}</p>
      <Button onClick={onCreate} className="mt-1 h-9 rounded-full px-6 text-sm font-medium tracking-wide">
        <Plus className="h-3.5 w-3.5" />
        {t.createKnowledgeBase}
      </Button>
    </div>
  )
}

// ── Page ───────────────────────────────────────────────────────────────────────
export default function HomePage() {
  const { user, isLoading } = useAuth()
  if (isLoading) return null
  return user ? <MemberHome /> : <GuestHome />
}

function MemberHome() {
  const [knowledgeBases, setKnowledgeBases] = useState<KnowledgeBase[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [isCreating, setIsCreating] = useState(false)
  const [newKbName, setNewKbName] = useState("")
  const [newKbDesc, setNewKbDesc] = useState("")
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [editingKnowledgeBase, setEditingKnowledgeBase] = useState<KnowledgeBase | null>(null)
  const [editName, setEditName] = useState("")
  const [editDescription, setEditDescription] = useState("")
  const [isUpdating, setIsUpdating] = useState(false)
  const [deletingKnowledgeBase, setDeletingKnowledgeBase] = useState<KnowledgeBase | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [visibilityKnowledgeBase, setVisibilityKnowledgeBase] = useState<KnowledgeBase | null>(null)
  const [isTogglingVisibility, setIsTogglingVisibility] = useState(false)
  const [publicRefreshToken, setPublicRefreshToken] = useState(0)
  const [searchQuery, setSearchQuery] = useState("")
  const [recentIds, setRecentIds] = useState<string[]>([])
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([])
  const [workspacesLoaded, setWorkspacesLoaded] = useState(false)
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null)
  const [isMembersOpen, setIsMembersOpen] = useState(false)
  const [isJoinOpen, setIsJoinOpen] = useState(false)
  const router = useRouter()
  const { home: t, language } = useLanguage()
  const { user } = useAuth()
  const { setWorkspaceLabel, intent, clearIntent } = useAppShell()
  const showErrorToast = useErrorToast()

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) ?? null,
    [workspaces, activeWorkspaceId]
  )

  // Read recents from localStorage on mount
  useEffect(() => {
    setRecentIds(getRecentIds())
  }, [])

  const fetchWorkspaces = useCallback(async () => {
    try {
      const data = await httpClient.get<{ workspaces: WorkspaceSummary[] }>("/api/workspaces")
      setWorkspaces(data.workspaces)
      // Drop a stale selection (workspace left, removed from, or deleted).
      setActiveWorkspaceId((prev) => {
        if (prev && !data.workspaces.some((w) => w.id === prev)) {
          setStoredWorkspaceId(null)
          return null
        }
        return prev
      })
    } catch (error) {
      console.error("Failed to fetch workspaces:", error)
    } finally {
      setWorkspacesLoaded(true)
    }
  }, [])

  useEffect(() => {
    setActiveWorkspaceId(getStoredWorkspaceId())
    void fetchWorkspaces()
  }, [fetchWorkspaces])

  const handleSelectWorkspace = useCallback((id: string | null) => {
    setActiveWorkspaceId(id)
    setStoredWorkspaceId(id)
  }, [])

  // Keep the shared sidebar footer's workspace subtitle in sync.
  useEffect(() => {
    setWorkspaceLabel(
      activeWorkspace ? displayWorkspaceName(activeWorkspace.name, t) : t.allWorkspaces
    )
  }, [activeWorkspace, t, setWorkspaceLabel])

  // Consume one-shot intents raised by the shared sidebar (which owns the nav but
  // not this page's create dialog / scrollable sections). Cleared after handling,
  // so arriving fresh from /eval fires exactly once.
  useEffect(() => {
    if (!intent) return
    if (intent.kind === "create") {
      setIsCreating(true)
    } else {
      // Clearing search re-mounts the public section (hidden during search) so the
      // active nav item always points at visible content; scroll after that render.
      setSearchQuery("")
      const id = intent.section === "workspace" ? "my-knowledge-bases" : "public-knowledge-bases"
      requestAnimationFrame(() =>
        document.getElementById(id)?.scrollIntoView({ behavior: "smooth" })
      )
    }
    clearIntent()
  }, [intent, clearIntent])

  const fetchKnowledgeBases = useCallback(async (workspaceId: string | null) => {
    try {
      const data = await httpClient.get<{ knowledgeBases: KnowledgeBase[] }>(
        workspaceId ? `/api/knowledge-bases?workspaceId=${workspaceId}` : "/api/knowledge-bases"
      )
      setKnowledgeBases(sortKnowledgeBases(data.knowledgeBases))
    } catch (error) {
      if (workspaceId && error instanceof HttpError && error.status === 404) {
        // Scoped fetch hit a workspace we no longer belong to: reset to All;
        // the effect below refetches unscoped.
        showErrorToast(t.workspaceNotFoundToast)
        setStoredWorkspaceId(null)
        setActiveWorkspaceId(null)
        void fetchWorkspaces()
        return
      }
      console.error("Failed to fetch knowledge bases:", error)
    } finally {
      setIsLoading(false)
    }
  }, [fetchWorkspaces, showErrorToast, t])

  // Gate on workspacesLoaded so a stale stored id is validated before the
  // first scoped fetch (avoids a guaranteed 404 + double fetch).
  useEffect(() => {
    if (!workspacesLoaded) return
    setIsLoading(true)
    void fetchKnowledgeBases(activeWorkspaceId)
  }, [workspacesLoaded, activeWorkspaceId, fetchKnowledgeBases])

  // `/?clone=<id>` arrives from a guest's "Clone" click after login/register:
  // clone into the workspace this user owns (every user owns exactly one),
  // or open the copy they already have, then go straight to its chat (ADR-016).
  const autoCloneStartedRef = useRef(false)
  useEffect(() => {
    if (!workspacesLoaded || autoCloneStartedRef.current) return
    const sourceId = new URLSearchParams(window.location.search).get("clone")
    if (!sourceId) return
    autoCloneStartedRef.current = true
    const ownWorkspace = workspaces.find((w) => w.role === "owner")
    if (!isValidUuid(sourceId) || !ownWorkspace) {
      router.replace("/")
      return
    }
    toast({ title: t.autoCloning })
    httpClient
      .post<{ knowledgeBase: KnowledgeBase; existing: boolean }>(
        `/api/knowledge-bases/${sourceId}/clone`,
        { workspaceId: ownWorkspace.id },
      )
      .then((data) => {
        toast({
          title: data.existing ? t.cloneExistingTitle : t.cloneSuccessTitle,
          description: (data.existing ? t.cloneExistingDesc : t.cloneSuccessDesc).replace(
            "{name}",
            data.knowledgeBase.name,
          ),
        })
        router.replace(`/knowledge-bases/${data.knowledgeBase.id}/chat`)
      })
      .catch((error) => {
        showErrorToast(error instanceof Error ? error.message : t.cloneFailed)
        router.replace("/")
      })
  }, [workspacesLoaded, workspaces, router, showErrorToast, t])

  const resetCreateState = () => {
    setNewKbName("")
    setNewKbDesc("")
    setIsCreating(false)
  }

  const resetEditState = () => {
    setEditingKnowledgeBase(null)
    setEditName("")
    setEditDescription("")
  }

  const resetDeleteState = () => {
    setDeletingKnowledgeBase(null)
  }

  const handleCreateKnowledgeBase = async () => {
    if (!newKbName.trim()) {
      showErrorToast(t.nameRequired)
      return
    }
    setIsSubmitting(true)
    try {
      const data = await httpClient.post<{ knowledgeBase: KnowledgeBase }>(
        "/api/knowledge-bases",
        {
          name: newKbName.trim(),
          description: newKbDesc.trim(),
          // Scoped view → create in that workspace; All → server default.
          ...(activeWorkspaceId ? { workspaceId: activeWorkspaceId } : {}),
        },
      )
      const knowledgeBase = data.knowledgeBase
      setKnowledgeBases((prev) => sortKnowledgeBases([knowledgeBase, ...prev]))
      resetCreateState()
      pushRecentId(knowledgeBase.id)
      router.push(`/knowledge-bases/${knowledgeBase.id}/chat`)
    } catch (error) {
      showErrorToast(error instanceof Error ? error.message : t.createFailed)
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleUpdateKnowledgeBase = async () => {
    if (!editingKnowledgeBase || !editName.trim()) {
      if (!editName.trim()) showErrorToast(t.nameRequired)
      return
    }
    setIsUpdating(true)
    try {
      const data = await httpClient.put<{ knowledgeBase: KnowledgeBase } & KnowledgeBaseErrorData>(
        `/api/knowledge-bases/${editingKnowledgeBase.id}`,
        { name: editName.trim(), description: editDescription.trim() },
      )
      setKnowledgeBases((prev) =>
        sortKnowledgeBases(prev.map((kb) => kb.id === data.knowledgeBase.id ? data.knowledgeBase : kb))
      )
      resetEditState()
      toast({ title: t.updateSuccessTitle, description: t.updateSuccessDesc })
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) {
        showErrorToast(error.message || t.updateFailed)
        await fetchKnowledgeBases(activeWorkspaceId)
        return
      }
      showErrorToast(error instanceof Error ? error.message : t.updateFailed)
    } finally {
      setIsUpdating(false)
    }
  }

  const handleDeleteKnowledgeBase = async () => {
    if (!deletingKnowledgeBase) return
    setIsDeleting(true)
    try {
      await httpClient.delete<KnowledgeBaseErrorData>(`/api/knowledge-bases/${deletingKnowledgeBase.id}`)
      setKnowledgeBases((prev) => prev.filter((kb) => kb.id !== deletingKnowledgeBase.id))
      removeRecentId(deletingKnowledgeBase.id)
      setRecentIds((prev) => prev.filter((id) => id !== deletingKnowledgeBase.id))
      resetDeleteState()
      toast({ title: t.deleteSuccessTitle, description: t.deleteSuccessDesc })
    } catch (error) {
      if (error instanceof HttpError) {
        if (error.status === 404) {
          showErrorToast(error.message || t.deleteFailed)
          await fetchKnowledgeBases(activeWorkspaceId)
          return
        }
        const code = (error.data as KnowledgeBaseErrorData | undefined)?.code
        const message =
          code === "KB_DELETE_FORBIDDEN"
            ? t.defaultKnowledgeBaseDeleteForbidden
            : error.message || t.deleteFailed
        showErrorToast(message)
        return
      }
      showErrorToast(error instanceof Error ? error.message : t.deleteFailed)
    } finally {
      setIsDeleting(false)
    }
  }

  const handleToggleVisibility = async () => {
    if (!visibilityKnowledgeBase) return
    const next = visibilityKnowledgeBase.visibility === "public" ? "private" : "public"
    setIsTogglingVisibility(true)
    try {
      const data = await httpClient.patch<{ knowledgeBase: KnowledgeBase }>(
        `/api/knowledge-bases/${visibilityKnowledgeBase.id}/visibility`,
        { visibility: next },
      )
      // The PATCH response carries no chunkCount/role (list-only fields) — merge, don't replace.
      setKnowledgeBases((prev) =>
        sortKnowledgeBases(
          prev.map((kb) =>
            kb.id === data.knowledgeBase.id
              ? { ...data.knowledgeBase, chunkCount: kb.chunkCount, role: kb.role }
              : kb
          )
        )
      )
      setVisibilityKnowledgeBase(null)
      setPublicRefreshToken((n) => n + 1)
      toast({
        title: next === "public" ? t.publishSuccessTitle : t.unpublishSuccessTitle,
        description: (next === "public" ? t.publishSuccessDesc : t.unpublishSuccessDesc).replace(
          "{name}",
          data.knowledgeBase.name
        ),
      })
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) {
        showErrorToast(error.message || t.visibilityUpdateFailed)
        setVisibilityKnowledgeBase(null)
        await fetchKnowledgeBases(activeWorkspaceId)
        return
      }
      showErrorToast(error instanceof Error ? error.message : t.visibilityUpdateFailed)
    } finally {
      setIsTogglingVisibility(false)
    }
  }

  const filteredKnowledgeBases = useMemo(() => {
    const sorted = sortKnowledgeBases(knowledgeBases)
    if (!searchQuery.trim()) return sorted
    const q = searchQuery.toLowerCase()
    return sorted.filter(
      (kb) =>
        kb.name.toLowerCase().includes(q) ||
        (kb.description || "").toLowerCase().includes(q)
    )
  }, [knowledgeBases, searchQuery])

  return (
    <>
      {/* ── Main ───────────────────────────────────────────────────── */}
      <main className="mx-auto w-full min-w-0 max-w-310 px-4 py-6 sm:px-6 md:py-10 lg:px-8 2xl:max-w-400 2xl:px-12">
        {/* Inline editorial search */}
        <div className="mb-9">
          <div className="flex items-center gap-3 border-b border-border pb-3">
            <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t.searchPlaceholder}
              className="flex-1 bg-transparent font-sans text-sm text-foreground outline-none placeholder:text-muted-foreground/60"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery("")}
                className="cursor-pointer text-muted-foreground transition-colors hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Recents */}
        {!isLoading && !searchQuery.trim() && (
          <RecentsStrip
            kbs={knowledgeBases}
            recentIds={recentIds}
            onRemove={(id) => {
              removeRecentId(id)
              setRecentIds((prev) => prev.filter((r) => r !== id))
            }}
            t={t}
          />
        )}

        {/* ── My knowledge bases ─────────────────────────────────── */}
        <section id="my-knowledge-bases" className="mb-12 scroll-mt-10">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="flex items-baseline gap-3.5">
              <h2 className="font-sans text-xl font-semibold tracking-[-0.01em] text-foreground">
                {t.myKnowledgeBases}
              </h2>
              <span className="font-sans tabular-nums text-xs text-muted-foreground">
                {t.kbCountLabel.replace("{count}", String(filteredKnowledgeBases.length))}
              </span>
            </div>
            <WorkspaceSwitcher
              workspaces={workspaces}
              activeWorkspaceId={activeWorkspaceId}
              onSelect={handleSelectWorkspace}
              onManageMembers={() => setIsMembersOpen(true)}
              onJoin={() => setIsJoinOpen(true)}
              t={t}
            />
          </div>

          {isLoading ? (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-4">
              {Array.from({ length: 6 }).map((_, i) => (
                <Skeleton key={i} className="h-40 rounded-2xl sm:h-55" />
              ))}
            </div>
          ) : filteredKnowledgeBases.length === 0 && !searchQuery ? (
            <EmptyState onCreate={() => setIsCreating(true)} t={t} />
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-4">
              <NewKBCard onClick={() => setIsCreating(true)} label={t.newCollection} />
              {filteredKnowledgeBases.map((kb, index) => (
                <KBCard
                  key={kb.id}
                  kb={kb}
                  index={index}
                  onEdit={(kb) => {
                    setEditingKnowledgeBase(kb)
                    setEditName(kb.name)
                    setEditDescription(kb.description || "")
                  }}
                  onDelete={setDeletingKnowledgeBase}
                  onAddToRecent={(kb) => {
                    pushRecentId(kb.id)
                    setRecentIds(getRecentIds())
                  }}
                  onToggleVisibility={setVisibilityKnowledgeBase}
                  canPublish={user?.isSiteAdmin === true}
                  isRecent={recentIds.includes(kb.id)}
                  t={t}
                  language={language}
                />
              ))}
            </div>
          )}

          {!isLoading && filteredKnowledgeBases.length === 0 && searchQuery && (
            <p className="mt-12 text-center font-sans text-sm text-muted-foreground">
              {t.noResults.replace("{query}", searchQuery)}
            </p>
          )}
        </section>

        {/* ── Public knowledge bases ─────────────────────────────── */}
        {/* Gate on !isLoading so this section paints once in its final spot —
            otherwise the collapsing loading skeletons above it shove it upward
            (a large layout shift / CLS hit, worst on a single-column phone). */}
        {!isLoading && !searchQuery.trim() && (
          <PublicKnowledgeBases
            t={t}
            language={language}
            workspaces={workspaces}
            activeWorkspaceId={activeWorkspaceId}
            refreshToken={publicRefreshToken}
            onCloned={() => {
              void fetchKnowledgeBases(activeWorkspaceId)
            }}
          />
        )}
      </main>

      {/* ── Create dialog ───────────────────────────────────────────── */}
      <Dialog
        open={isCreating}
        onOpenChange={(open) => !isSubmitting && (open ? setIsCreating(true) : resetCreateState())}
      >
        <DialogContent className="overflow-hidden rounded-[1.8rem] border-border bg-popover p-0 sm:max-w-xl">
          <div className="dialog-header-tint p-6">
            <DialogHeader className="text-left">
              <DialogTitle className="text-[22px] font-semibold tracking-tight">
                {t.createKnowledgeBase}
              </DialogTitle>
              <DialogDescription className="mt-2 text-sm/6 ">
                {t.dialogDescription}
              </DialogDescription>
            </DialogHeader>
            <div className="mt-7 space-y-5">
              <div className="flex flex-col gap-5">
                <label className="text-sm font-medium text-foreground">{t.name}</label>
                <Input
                  placeholder={t.namePlaceholder}
                  value={newKbName}
                  onChange={(e) => setNewKbName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") handleCreateKnowledgeBase() }}
                  className="h-11 rounded-2xl border-input bg-background/80 focus-visible:ring-offset-0"
                />
              </div>
              <div className="flex flex-col gap-5">
                <label className="text-sm font-medium text-foreground">{t.description}</label>
                <Textarea
                  placeholder={t.descriptionPlaceholder}
                  value={newKbDesc}
                  onChange={(e) => setNewKbDesc(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) handleCreateKnowledgeBase() }}
                  className="min-h-25 resize-none rounded-2xl border-input bg-background/80 focus-visible:ring-offset-0"
                />
              </div>
            </div>
            <DialogFooter className="mt-6 gap-2 sm:justify-end">
              <Button
                variant="outline"
                onClick={resetCreateState}
                disabled={isSubmitting}
                className="rounded-full border-input bg-background/70 px-5"
              >
                {t.cancel}
              </Button>
              <Button
                onClick={handleCreateKnowledgeBase}
                disabled={!newKbName.trim() || isSubmitting}
                className="rounded-full px-5"
              >
                {isSubmitting ? (
                  <><Loader2 className="mr-2 size-4  animate-spin" />{t.creating}</>
                ) : t.create}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Edit dialog ─────────────────────────────────────────────── */}
      <Dialog
        open={editingKnowledgeBase !== null}
        onOpenChange={(open) => !isUpdating && !open && resetEditState()}
      >
        <DialogContent className="overflow-hidden rounded-[1.8rem] border-border bg-popover p-0 sm:max-w-xl">
          <div className="dialog-header-tint p-6">
            <DialogHeader className="text-left">
              <DialogTitle className="text-[22px] font-semibold tracking-tight">
                {t.editKnowledgeBase}
              </DialogTitle>
              <DialogDescription className="mt-2 text-sm/6 ">
                {t.editDialogDescription}
              </DialogDescription>
            </DialogHeader>
            <div className="mt-7 space-y-5">
              <div className="flex flex-col gap-5">
                <label className="text-sm font-medium text-foreground">{t.name}</label>
                <Input
                  placeholder={t.namePlaceholder}
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") handleUpdateKnowledgeBase() }}
                  className="h-11 rounded-2xl border-input bg-background/80 focus-visible:ring-offset-0"
                />
              </div>
              <div className="flex flex-col gap-5">
                <label className="text-sm font-medium text-foreground">{t.description}</label>
                <Textarea
                  placeholder={t.descriptionPlaceholder}
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) handleUpdateKnowledgeBase() }}
                  className="min-h-25 resize-none rounded-2xl border-input bg-background/80 focus-visible:ring-offset-0"
                />
              </div>
            </div>
            <DialogFooter className="mt-6 gap-2 sm:justify-end">
              <Button
                variant="outline"
                onClick={resetEditState}
                disabled={isUpdating}
                className="rounded-full border-input bg-background/70 px-5"
              >
                {t.cancel}
              </Button>
              <Button
                onClick={handleUpdateKnowledgeBase}
                disabled={!editName.trim() || isUpdating}
                className="rounded-full px-5"
              >
                {isUpdating ? (
                  <><Loader2 className="mr-2 size-4  animate-spin" />{t.saving}</>
                ) : t.save}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Delete dialog ───────────────────────────────────────────── */}
      <ConfirmDialog
        open={deletingKnowledgeBase !== null}
        onOpenChange={(open) => !open && resetDeleteState()}
        title={t.confirmDeleteTitle}
        description={t.confirmDeleteDesc.replace("{knowledgeBaseName}", deletingKnowledgeBase?.name || "")}
        cancelLabel={t.confirmDeleteCancel}
        confirmLabel={t.confirmDeleteAction}
        busyLabel={t.deleting}
        busy={isDeleting}
        icon={<Trash2 className="size-4 " />}
        onConfirm={handleDeleteKnowledgeBase}
      />

      {/* ── Publish / unpublish dialog ──────────────────────────────── */}
      <Dialog
        open={visibilityKnowledgeBase !== null}
        onOpenChange={(open) => !isTogglingVisibility && !open && setVisibilityKnowledgeBase(null)}
      >
        <DialogContent className="rounded-[1.1rem] border-black/8 bg-popover dark:border-white/8 dark:bg-popover">
          <DialogHeader>
            <DialogTitle>
              {visibilityKnowledgeBase?.visibility === "public"
                ? t.unpublishConfirmTitle
                : t.publishConfirmTitle}
            </DialogTitle>
            <DialogDescription className="mt-2 text-sm/6 text-muted-foreground">
              {(visibilityKnowledgeBase?.visibility === "public"
                ? t.unpublishConfirmDesc
                : t.publishConfirmDesc
              ).replace("{name}", visibilityKnowledgeBase?.name || "")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setVisibilityKnowledgeBase(null)}
              disabled={isTogglingVisibility}
              className="rounded-lg"
            >
              {t.cancel}
            </Button>
            <Button
              onClick={handleToggleVisibility}
              disabled={isTogglingVisibility}
              className="rounded-lg"
            >
              {isTogglingVisibility ? (
                <Loader2 className="size-4 animate-spin" />
              ) : visibilityKnowledgeBase?.visibility === "public" ? (
                <GlobeLock className="size-4" />
              ) : (
                <Globe className="size-4" />
              )}
              {isTogglingVisibility
                ? visibilityKnowledgeBase?.visibility === "public"
                  ? t.unpublishing
                  : t.publishing
                : visibilityKnowledgeBase?.visibility === "public"
                  ? t.unpublishAction
                  : t.publishAction}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Workspace dialogs ───────────────────────────────────────── */}
      <WorkspaceMembersDialog
        workspace={activeWorkspace}
        open={isMembersOpen}
        onOpenChange={setIsMembersOpen}
        currentUserId={user?.id ?? ""}
        onLeft={(workspaceId) => {
          if (workspaceId === activeWorkspaceId) handleSelectWorkspace(null)
          void fetchWorkspaces()
        }}
        onMembersChanged={fetchWorkspaces}
        t={t}
      />
      <WorkspaceJoinDialog
        open={isJoinOpen}
        onOpenChange={setIsJoinOpen}
        onJoined={(workspace) => {
          void fetchWorkspaces()
          // Auto-switch; the KB effect refetches scoped to the joined workspace.
          handleSelectWorkspace(workspace.id)
        }}
        t={t}
      />
    </>
  )
}
