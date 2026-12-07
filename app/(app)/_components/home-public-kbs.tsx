"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { BadgeCheck, Copy, Loader2 } from "lucide-react"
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/components/ui/use-toast"
import type { useLanguage } from "@/lib/i18n/LanguageContext"
import type { Language } from "@/lib/i18n/translations"
import { displayWorkspaceName } from "@/lib/i18n/workspace-name"
import { formatDate } from "@/lib/format"
import { useErrorToast } from "@/lib/hooks/use-error-toast"
import { httpClient } from "@/lib/http/client"
import type { KnowledgeBase, PublicKnowledgeBase, WorkspaceSummary } from "@/lib/types"

type HomeT = ReturnType<typeof useLanguage>["home"]

export function PublicKnowledgeBases({
  t,
  language,
  guest = false,
  workspaces,
  activeWorkspaceId,
  refreshToken,
  onCloned,
}: {
  t: HomeT
  language: Language
  /** Anonymous visitor: "Clone" sends them to sign in, then clones automatically. */
  guest?: boolean
  workspaces: WorkspaceSummary[]
  activeWorkspaceId: string | null
  /** Bumped by the page after publish/unpublish so the catalog refetches. */
  refreshToken: number
  onCloned: (kb: KnowledgeBase) => void
}) {
  const [kbs, setKbs] = useState<PublicKnowledgeBase[] | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [cloneTarget, setCloneTarget] = useState<PublicKnowledgeBase | null>(null)
  const [targetWorkspaceId, setTargetWorkspaceId] = useState("")
  const [isCloning, setIsCloning] = useState(false)
  const showErrorToast = useErrorToast()
  const router = useRouter()

  useEffect(() => {
    let cancelled = false
    setLoadFailed(false)
    httpClient
      .get<{ knowledgeBases: PublicKnowledgeBase[] }>("/api/knowledge-bases/public")
      .then((data) => {
        if (!cancelled) setKbs(data.knowledgeBases)
      })
      .catch((error) => {
        console.error("Failed to fetch public knowledge bases:", error)
        if (!cancelled) {
          setKbs([])
          setLoadFailed(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [refreshToken])

  const openClone = (kb: PublicKnowledgeBase) => {
    if (guest) {
      // The signed-in home picks `?clone=` up after login/register (ADR-016).
      router.push(`/login?next=${encodeURIComponent(`/?clone=${kb.id}`)}`)
      return
    }
    setCloneTarget(kb)
    // Scoped view → prefill that workspace; "All workspaces" → force an
    // explicit choice instead of silently picking a default.
    setTargetWorkspaceId(activeWorkspaceId ?? "")
  }

  const handleClone = async () => {
    if (!cloneTarget || !targetWorkspaceId) return
    setIsCloning(true)
    try {
      const data = await httpClient.post<{ knowledgeBase: KnowledgeBase; existing: boolean }>(
        `/api/knowledge-bases/${cloneTarget.id}/clone`,
        { workspaceId: targetWorkspaceId },
      )
      if (data.existing) {
        toast({
          title: t.cloneExistingTitle,
          description: t.cloneExistingDesc.replace("{name}", data.knowledgeBase.name),
        })
        setCloneTarget(null)
        router.push(`/knowledge-bases/${data.knowledgeBase.id}/chat`)
        return
      }
      toast({
        title: t.cloneSuccessTitle,
        description: t.cloneSuccessDesc.replace("{name}", data.knowledgeBase.name),
      })
      setCloneTarget(null)
      onCloned(data.knowledgeBase)
    } catch (error) {
      showErrorToast(error instanceof Error ? error.message : t.cloneFailed)
    } finally {
      setIsCloning(false)
    }
  }

  return (
    <section id="public-knowledge-bases" className="scroll-mt-10">
      <div className="mb-1.5 flex items-baseline gap-3.5">
        <h2 className="font-sans text-xl font-semibold tracking-[-0.01em] text-foreground">
          {t.publicKnowledgeBases}
        </h2>
        {kbs !== null && (
          <span className="font-sans tabular-nums text-xs text-muted-foreground">
            {t.kbCountLabel.replace("{count}", String(kbs.length))}
          </span>
        )}
      </div>
      <p className="mb-4 text-[13px] text-muted-foreground">{t.publicKbSectionDesc}</p>

      {kbs === null ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,330px),1fr))] gap-4">
          {Array.from({ length: 2 }).map((_, i) => (
            <Skeleton key={i} className="h-44 rounded-2xl" />
          ))}
        </div>
      ) : loadFailed ? (
        <p className="py-6 font-sans text-sm text-muted-foreground">{t.publicKbLoadFailed}</p>
      ) : kbs.length === 0 ? (
        <p className="py-6 font-sans text-sm text-muted-foreground">{t.publicKbEmpty}</p>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,330px),1fr))] gap-4">
          {kbs.map((kb, index) => {
            const accentVar = `var(--card-accent-${index % 5})`
            return (
              <div
                key={kb.id}
                className="flex flex-col gap-2.5 rounded-2xl border border-border bg-card p-5 transition-shadow hover:shadow-[0_4px_16px_rgba(0,0,0,0.07)] dark:hover:shadow-[0_4px_16px_rgba(0,0,0,0.3)]"
              >
                <div className="flex items-center gap-2.5">
                  <div
                    className="flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-[9px] text-[15px] font-bold"
                    style={{
                      color: accentVar,
                      background: `color-mix(in srgb, ${accentVar} 14%, transparent)`,
                    }}
                  >
                    {kb.name.charAt(0)}
                  </div>
                  <p className="min-w-0 flex-1 truncate font-sans text-base font-semibold tracking-[-0.01em] text-foreground">
                    {kb.name}
                  </p>
                  {/* Only site admins publish, so every catalog entry is official (ADR-016). */}
                  <span className="flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                    <BadgeCheck className="size-3" />
                    {t.officialBadge}
                  </span>
                </div>

                <p className="flex-1 text-[13px] leading-relaxed text-muted-foreground">
                  {kb.description || " "}
                </p>

                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-sans tabular-nums text-[11px] text-muted-foreground">
                  <span className="truncate">{displayWorkspaceName(kb.workspaceName, t)}</span>
                  <span className="h-0.75 w-0.75 shrink-0 rounded-full bg-border" />
                  <span className="shrink-0">
                    {t.publicKbStats
                      .replace("{files}", String(kb.indexedFileCount))
                      .replace("{chunks}", String(kb.chunkCount))}
                  </span>
                  <span className="h-0.75 w-0.75 shrink-0 rounded-full bg-border" />
                  <span className="shrink-0">{`${t.publishedLabel} ${formatDate(kb.publishedAt, language)}`}</span>
                </div>

                <Button
                  size="sm"
                  className="mt-1 cursor-pointer bg-primary/10 text-primary shadow-none hover:bg-primary/15"
                  onClick={() => openClone(kb)}
                >
                  <Copy className="size-3" />
                  {t.cloneAction}
                </Button>
              </div>
            )
          })}
        </div>
      )}

      {/* ── Clone dialog ─────────────────────────────────────────────── */}
      <Dialog
        open={cloneTarget !== null}
        onOpenChange={(open) => !isCloning && !open && setCloneTarget(null)}
      >
        <DialogContent className="rounded-[1.1rem] border-black/8 bg-popover dark:border-white/8 dark:bg-popover">
          <DialogHeader>
            <DialogTitle>{t.cloneDialogTitle}</DialogTitle>
            <DialogDescription className="mt-2 text-sm/6 text-muted-foreground">
              {t.cloneDialogDesc.replace("{name}", cloneTarget?.name || "")}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2.5">
            <label className="text-sm font-medium text-foreground">{t.cloneTargetLabel}</label>
            <Select
              value={targetWorkspaceId}
              onValueChange={setTargetWorkspaceId}
              disabled={isCloning}
            >
              <SelectTrigger className="w-full cursor-pointer">
                <SelectValue placeholder={t.cloneTargetPlaceholder} />
              </SelectTrigger>
              <SelectContent>
                {workspaces.map((w) => (
                  <SelectItem key={w.id} value={w.id} className="cursor-pointer">
                    {displayWorkspaceName(w.name, t)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setCloneTarget(null)}
              disabled={isCloning}
              className="rounded-lg"
            >
              {t.cancel}
            </Button>
            <Button
              onClick={handleClone}
              disabled={!targetWorkspaceId || isCloning}
              className="rounded-lg"
            >
              {isCloning ? <Loader2 className="size-4 animate-spin" /> : <Copy className="size-4" />}
              {isCloning ? t.cloning : t.cloneAction}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
