"use client"

import { useCallback, useRef, useState } from "react"
import {
  ChevronLeft,
  ChevronRight,
  FileCode,
  Loader2,
  Trash2,
  Upload,
  X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { formatBytes } from "@/lib/format"
import type { UploadBatchProgress } from "@/lib/hooks/use-file-state"
import { useLanguage } from "@/lib/i18n/LanguageContext"
import { useOpenPreview } from "@/lib/preview-context"
import { FileListItem } from "@/lib/types"
import { cn } from "@/lib/utils"
import {
  MAX_UPLOAD_BATCH_FILES,
  MAX_UPLOAD_FILE_MB,
  UPLOAD_ACCEPT,
  UPLOAD_FILE_EXTENSIONS,
} from "@/lib/validation"

interface KnowledgePanelProps {
  files: FileListItem[]
  onUpload: (files: File[]) => void
  onRetryUpload: (id: string) => void
  onDiscardUpload: (id: string) => void
  onParse: (id: string) => void
  onDelete: (id: string) => void
  parsingIds: Set<string>
  /** Non-null while a batch upload is running. */
  batchProgress: UploadBatchProgress | null
  collapsed: boolean
  initialLoading?: boolean
  onToggle: () => void
  fullWidth?: boolean
  side?: "left" | "right"
  className?: string
}

// "MD · TXT · PDF · DOC · DOCX" — format names, the same in every language.
const UPLOAD_FORMATS_LABEL = UPLOAD_FILE_EXTENSIONS.map((ext) => ext.slice(1).toUpperCase()).join(" · ")

// File extension → accent color token (values in globals.css)
const EXT_COLORS: Record<string, string> = {
  md:   "var(--file-md-accent)",
  pdf:  "var(--file-pdf-accent)",
  doc:  "var(--file-doc-accent)",
  docx: "var(--file-doc-accent)",
  txt:  "var(--file-generic-accent)",
  csv:  "var(--file-csv-accent)",
}

function FileExtBadge({ name, size = "sm" }: { name: string; size?: "sm" | "md" }) {
  const ext = name.split(".").pop()?.toLowerCase() ?? ""
  const color = EXT_COLORS[ext] ?? "var(--file-generic-accent)"
  const sizeClass = size === "md" ? "h-9 w-9 rounded-[9px]" : "h-[30px] w-[30px] rounded-[7px]"
  return (
    <div
      className={cn("flex shrink-0 items-center justify-center", sizeClass)}
      style={{
        background: `color-mix(in srgb, ${color} 10%, transparent)`,
        border: `1px solid color-mix(in srgb, ${color} 16%, transparent)`,
      }}
    >
      <span
        className="font-mono text-[9px] font-semibold tracking-tight"
        style={{ color }}
      >
        {ext.toUpperCase().slice(0, 4) || "—"}
      </span>
    </div>
  )
}

const statusStyles: Record<string, string> = {
  queued:    "bg-muted text-muted-foreground",
  uploading: "bg-info/10 text-info-ink",
  uploaded:  "bg-info/10 text-info-ink",
  parsing:   "bg-warning/10 text-warning-ink",
  indexed:   "bg-success/10 text-success-ink",
  deleting:  "bg-warning/10 text-warning-ink",
  failed:    "bg-destructive/10 text-destructive-ink",
}

function StatusBadge({ status, label }: { status: string; label: string }) {
  const isPulsing = status === "parsing" || status === "uploading"
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-[5px] px-1.75 py-0.5 font-sans text-[10px] font-medium tracking-wider",
        statusStyles[status] ?? statusStyles.indexed,
      )}
    >
      {isPulsing && (
        <span className="inline-block h-1.25 w-1.25 animate-pulse rounded-full bg-current" />
      )}
      {label}
    </span>
  )
}

export function KnowledgePanel({
  files,
  onUpload,
  onRetryUpload,
  onDiscardUpload,
  onParse,
  onDelete,
  parsingIds,
  batchProgress,
  collapsed,
  initialLoading = false,
  onToggle,
  fullWidth = false,
  side = "left",
  className,
}: KnowledgePanelProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [isDragOver, setIsDragOver] = useState(false)
  const [deleteFileId, setDeleteFileId] = useState<string | null>(null)
  const [deleteFileName, setDeleteFileName] = useState("")
  const { t } = useLanguage()
  const openPreview = useOpenPreview()

  const widthClass = fullWidth ? "w-full" : collapsed ? "w-[64px]" : "w-[17rem] xl:w-[18.5rem]"
  const CollapseIcon = side === "right" ? ChevronRight : ChevronLeft
  const ExpandIcon = side === "right" ? ChevronLeft : ChevronRight

  const isBatchRunning = batchProgress !== null
  const batchProgressText = batchProgress
    ? t.uploadBatchProgress
        .replace("{completed}", String(batchProgress.completed))
        .replace("{total}", String(batchProgress.total))
    : ""

  const handleFileSelect = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const selected = Array.from(event.target.files ?? [])
      if (selected.length > 0) onUpload(selected)
      if (fileInputRef.current) fileInputRef.current.value = ""
    },
    [onUpload]
  )

  const handleDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault()
      setIsDragOver(false)
      const dropped = Array.from(event.dataTransfer.files)
      if (dropped.length > 0) onUpload(dropped)
    },
    [onUpload]
  )

  const handleConfirmDelete = useCallback(() => {
    if (!deleteFileId) return
    onDelete(deleteFileId)
    setDeleteFileId(null)
    setDeleteFileName("")
  }, [deleteFileId, onDelete])

  const handleCloseDeleteDialog = useCallback(() => {
    setDeleteFileId(null)
    setDeleteFileName("")
  }, [])

  return (
    <>
      <div
        className={cn(
          "relative z-10 flex h-full shrink-0 flex-col overflow-hidden border border-border bg-card",
          widthClass,
          className
        )}
      >
        {/* Stays enabled during a batch: new files join the running queue. */}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={UPLOAD_ACCEPT}
          onChange={handleFileSelect}
          className="hidden"
          id="panel-file-upload"
        />

        {/* —— Collapsed —— */}
        {collapsed && !fullWidth ? (
          <div className="flex min-h-0 flex-1 flex-col items-center gap-3 px-2 py-4">
            <Button
              variant="outline"
              size="icon"
              className="h-9 w-9 rounded-[9px] border-primary/15 bg-primary/8 text-primary shadow-sm hover:bg-primary/12"
              onClick={onToggle}
              aria-label={t.togglePanel}
              aria-expanded={!collapsed}
            >
              <ExpandIcon className="h-4 w-4" />
            </Button>

            <div className="h-px w-7 bg-border" />

            <Button
              onClick={() => fileInputRef.current?.click()}
              variant="outline"
              size="icon"
              className="h-9 w-9 rounded-[9px]"
              aria-label={t.uploadFile}
            >
              {isBatchRunning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            </Button>

            {files.length > 0 && (
              <>
                <div className="h-px w-7 bg-border" />
                <TooltipProvider delayDuration={200}>
                  <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-1.5 overflow-y-auto pb-1">
                    {files.map((file) => (
                      <Tooltip key={file.id}>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            onClick={onToggle}
                            aria-label={file.name}
                            className="cursor-pointer rounded-[9px] transition-transform hover:scale-[1.06]"
                          >
                            <FileExtBadge name={file.name} size="md" />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent
                          side={side === "right" ? "left" : "right"}
                          className="max-w-55 wrap-break-word font-sans text-[12px]"
                        >
                          {file.name}
                        </TooltipContent>
                      </Tooltip>
                    ))}
                  </div>
                </TooltipProvider>
              </>
            )}
          </div>
        ) : (
          /* —— Expanded —— */
          <>
            {/* Panel header */}
            <div className="border-b border-border px-4 py-3.5">
              <div className="flex items-center justify-between">
                <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
                  {t.panelEyebrow}
                </p>
                {!fullWidth && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 rounded-[7px] text-muted-foreground hover:text-foreground"
                    onClick={onToggle}
                    aria-label={t.togglePanel}
                    aria-expanded={!collapsed}
                  >
                    <CollapseIcon className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </div>

            <div className="flex min-h-0 flex-1 flex-col px-3.5 py-3.5">
              {initialLoading ? (
                <div className="flex flex-1 flex-col gap-2.5">
                  <Skeleton className="h-20 w-full rounded-xl" />
                  {Array.from({ length: 3 }).map((_, i) => (
                    <div key={i} className="rounded-xl border border-border p-3">
                      <Skeleton className="h-3.5 w-3/4" />
                      <Skeleton className="mt-2 h-3 w-1/2" />
                    </div>
                  ))}
                </div>
              ) : (
                <>
                  {/* Upload zone */}
                  <label
                    htmlFor="panel-file-upload"
                    onDragOver={e => { e.preventDefault(); setIsDragOver(true) }}
                    onDragLeave={e => { e.preventDefault(); setIsDragOver(false) }}
                    onDrop={handleDrop}
                    className={cn(
                      "block cursor-pointer rounded-xl border border-dashed px-3 py-3.5 text-center transition-all",
                      isDragOver
                        ? "border-primary bg-primary/8 ring-2 ring-primary/20"
                        : "border-border bg-secondary hover:border-primary/40 hover:bg-secondary/80"
                    )}
                  >
                    <div className="flex flex-col items-center gap-2">
                      <div className={cn(
                        "flex h-8 w-8 items-center justify-center rounded-[9px] transition-colors",
                        isDragOver ? "bg-primary/15 text-primary" : "bg-card text-muted-foreground"
                      )}>
                        {isBatchRunning
                          ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          : <Upload className="h-3.5 w-3.5" />}
                      </div>
                      <div>
                        <p className={cn("text-[12px] font-medium", isDragOver ? "text-primary" : "text-foreground")}>
                          {isDragOver ? t.panelDropActive : t.panelDropTitle}
                        </p>
                        <p
                          className={cn(
                            "mt-0.5 text-[10.5px] tracking-wide tabular-nums",
                            isBatchRunning ? "font-medium text-primary" : "text-muted-foreground"
                          )}
                        >
                          {isBatchRunning ? batchProgressText : UPLOAD_FORMATS_LABEL}
                        </p>
                        {/* Announces progress only; the format list swapping back in isn't news. */}
                        <span className="sr-only" aria-live="polite">{batchProgressText}</span>
                        <p className="mt-0.5 text-[10px] text-muted-foreground">
                          {t.panelDropLimits
                            .replace("{maxFiles}", String(MAX_UPLOAD_BATCH_FILES))
                            .replace("{maxMb}", String(MAX_UPLOAD_FILE_MB))}
                        </p>
                      </div>
                    </div>
                  </label>

                  {/* Library */}
                  <div className="mt-3.5">
                    <div className="flex items-center justify-between">
                      <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
                        {t.panelDocumentsLabel}
                      </p>
                      <span className="font-sans tabular-nums text-[10px] text-muted-foreground">
                        {(files.length === 1 ? t.panelFileCount : t.panelFileCountPlural).replace("{count}", String(files.length))}
                      </span>
                    </div>
                  </div>

                  <div className="mt-1 min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
                    {files.length === 0 ? (
                      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border px-4 py-8 text-center">
                        <p className="text-[12.5px] font-medium text-foreground">{t.panelEmptyTitle}</p>
                        <p className="mt-1.5 text-[11.5px]/5 text-muted-foreground">{t.panelEmptyDesc}</p>
                      </div>
                    ) : (
                      files.map((file) => {
                        const isParsing      = parsingIds.has(file.id)
                        const isQueued       = file.clientStatus === "queued"
                        const isUploading    = file.clientStatus === "uploading"
                        const isUploadFailed = file.clientStatus === "upload_failed"
                        const isLoading      = isUploading || isParsing || file.status === "parsing"
                        const displayStatus  = isQueued
                          ? "queued"
                          : isUploading
                            ? "uploading"
                            : isUploadFailed
                              ? "failed"
                              : file.status
                        // Retry parse is for server files only; a failed upload retries the upload.
                        const canRetryParse  = !file.clientStatus && file.status === "failed"
                        const canPreview     = !isLoading && !file.clientStatus && file.status === "indexed" && openPreview != null
                        const handleRowClick = canPreview
                          ? () => openPreview({ fileId: file.id, fileName: file.name })
                          : undefined

                        return (
                          <div
                            key={file.id}
                            data-testid="file-row"
                            role={canPreview ? "button" : undefined}
                            tabIndex={canPreview ? 0 : undefined}
                            onClick={handleRowClick}
                            onKeyDown={
                              canPreview
                                ? (e) => {
                                    // Only activate when the row itself has focus —
                                    // ignore Enter/Space bubbled up from nested
                                    // retry/delete buttons so those keep their own
                                    // activation semantics.
                                    if (e.target !== e.currentTarget) return
                                    if (e.key === "Enter" || e.key === " ") {
                                      e.preventDefault()
                                      handleRowClick?.()
                                    }
                                  }
                                : undefined
                            }
                            className={cn(
                              "group relative overflow-hidden rounded-[10px] border p-2 transition-all hover:-translate-y-px mt-1",
                              isLoading
                                ? "border-primary/25 bg-primary/5"
                                : "border-border bg-card hover:bg-secondary",
                              canPreview && "cursor-pointer",
                            )}
                          >
                            {/* Loading shimmer */}
                            {isLoading && (
                              <span className="file-card-loading-sweep pointer-events-none absolute inset-y-[-18%] left-[-52%] z-1 w-[52%] rounded-full" />
                            )}

                            <div className="relative z-10 flex items-center gap-2.5">
                              <FileExtBadge name={file.name} />
                              <div className="min-w-0 flex-1">
                                <p
                                  className="truncate font-sans text-[12.5px] font-medium text-foreground"
                                  title={file.name}
                                >
                                  {file.name}
                                </p>
                                {/* Wraps so a narrow panel moves the actions onto their own line instead of clipping them. */}
                                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                  {/* A failed row needs the width for its retry button, and the reason below it says more than the size would. */}
                                  {displayStatus !== "failed" && (
                                    <span className="shrink-0 whitespace-nowrap text-[10.5px] text-muted-foreground">{formatBytes(file.size)}</span>
                                  )}
                                  <StatusBadge status={displayStatus} label={t.status[displayStatus as keyof typeof t.status] ?? displayStatus} />

                                  <div className="ml-auto flex items-center gap-1.5">
                                    {canRetryParse && (
                                      <button
                                        onClick={(e) => { e.stopPropagation(); onParse(file.id) }}
                                        disabled={isParsing}
                                        className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-[6px] border border-border bg-card px-2 text-[10.5px] font-medium text-foreground transition-colors hover:bg-secondary disabled:opacity-50"
                                      >
                                        {isParsing ? <Loader2 className="h-3 w-3 animate-spin" /> : <FileCode className="h-3 w-3" />}
                                        {isParsing ? t.retryingParse : t.retryParse}
                                      </button>
                                    )}
                                    {isUploadFailed && (
                                      <button
                                        onClick={(e) => { e.stopPropagation(); onRetryUpload(file.id) }}
                                        className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-[6px] border border-border bg-card px-2 text-[10.5px] font-medium text-foreground transition-colors hover:bg-secondary"
                                      >
                                        <Upload className="size-3" />
                                        {t.retryUpload}
                                      </button>
                                    )}
                                    {isQueued || isUploadFailed ? (
                                      // Nothing is on the server yet, so no confirmation step.
                                      <button
                                        onClick={(e) => { e.stopPropagation(); onDiscardUpload(file.id) }}
                                        className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] border border-border bg-card text-muted-foreground transition-colors hover:text-foreground"
                                        aria-label={isQueued ? t.cancelUpload : t.dismissUpload}
                                      >
                                        <X className="size-3" />
                                      </button>
                                    ) : (
                                      <button
                                        onClick={(e) => { e.stopPropagation(); setDeleteFileId(file.id); setDeleteFileName(file.name) }}
                                        disabled={isUploading}
                                        className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[6px] border border-border bg-card text-muted-foreground transition-colors hover:border-destructive/30 hover:text-destructive disabled:opacity-50"
                                        aria-label={t.deleteFile}
                                      >
                                        <Trash2 className="h-3 w-3" />
                                      </button>
                                    )}
                                  </div>
                                </div>
                                {displayStatus === "failed" && file.errorMessage && (
                                  <p
                                    className="mt-1 line-clamp-2 text-[10.5px]/4 text-destructive-ink"
                                    title={file.errorMessage}
                                  >
                                    {file.errorMessage}
                                  </p>
                                )}
                              </div>
                            </div>
                          </div>
                        )
                      })
                    )}
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </div>

      {/* Delete confirm dialog */}
      <ConfirmDialog
        open={deleteFileId !== null}
        onOpenChange={open => !open && handleCloseDeleteDialog()}
        title={t.confirmDeleteTitle}
        description={t.confirmDeleteDesc.replace("{fileName}", deleteFileName)}
        cancelLabel={t.confirmDeleteCancel}
        confirmLabel={t.confirmDeleteAction}
        onConfirm={handleConfirmDelete}
      />
    </>
  )
}
