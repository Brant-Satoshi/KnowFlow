import { isChatErrorCode, type ChatErrorCode } from "@/lib/llm/errors"

/**
 * The timeline shown above an answer: which pipeline stage it reached, when, and
 * how the turn ended. Pure updates; the chat hook decides when to apply them.
 */

export type ActiveProgressStage =
  | "understanding"
  | "searching"
  | "reranking"
  | "generating"

export type ProgressStage =
  | ActiveProgressStage
  | "searched"
  | "reranked"
  | "done"
  | "error"
  | "stopped"

export interface ProgressStep {
  stage: ProgressStage
  at: number
  meta?: { count?: number; skipped?: boolean }
}

export interface AssistantProgress {
  startedAt: number
  completedAt?: number
  steps: ProgressStep[]
  currentStage: ProgressStage
  failedStage?: ActiveProgressStage
  rerankSkipped?: boolean
  /** Raw server/network text. Kept for debugging; the UI prefers `errorCode`. */
  errorMessage?: string
  /** What the UI actually renders, via t.errors[code]. */
  errorCode?: ChatErrorCode
}

/** The stream's `data-progress` payload (ADR-014). */
export interface ProgressData {
  messageId: string
  stage: string
  recalledCount?: number
  finalCount?: number
  rerankSkipped?: boolean
}

/** "understanding" is seeded here: it covers everything before the first server step. */
export function startProgress(startedAt: number): AssistantProgress {
  return {
    startedAt,
    steps: [{ stage: "understanding", at: startedAt }],
    currentStage: "understanding",
  }
}

/** Null for a stage this client doesn't know. */
export function toProgressStep(data: ProgressData, at: number): ProgressStep | null {
  if (!isProgressStage(data.stage)) return null
  const meta: ProgressStep["meta"] = {}
  if (typeof data.recalledCount === "number") meta.count = data.recalledCount
  if (typeof data.finalCount === "number") meta.count = data.finalCount
  if (data.rerankSkipped === true) meta.skipped = true
  return { stage: data.stage, at, meta: Object.keys(meta).length > 0 ? meta : undefined }
}

export function addStep(progress: AssistantProgress, step: ProgressStep): AssistantProgress {
  return {
    ...progress,
    steps: [...progress.steps, step],
    currentStage: step.stage,
    rerankSkipped: step.stage === "reranked" && step.meta?.skipped ? true : progress.rerankSkipped,
  }
}

export function completeProgress(progress: AssistantProgress, at: number): AssistantProgress {
  return { ...progress, completedAt: at, currentStage: "done" }
}

export function stopProgress(progress: AssistantProgress, at: number): AssistantProgress {
  return {
    ...progress,
    completedAt: at,
    currentStage: "stopped",
    failedStage: getLastActiveStage(progress),
  }
}

export function failProgress(progress: AssistantProgress, error: Error | null, at: number): AssistantProgress {
  return {
    ...progress,
    completedAt: at,
    currentStage: "error",
    failedStage: getLastActiveStage(progress),
    errorMessage: error?.message,
    // Stream errors carry only a ChatErrorCode as their text (ADR-014).
    errorCode: error && isChatErrorCode(error.message) ? error.message : undefined,
  }
}

function isProgressStage(stage: string): stage is ProgressStage {
  return (
    stage === "understanding" ||
    stage === "searching" ||
    stage === "searched" ||
    stage === "reranking" ||
    stage === "reranked" ||
    stage === "generating" ||
    stage === "done" ||
    stage === "error" ||
    stage === "stopped"
  )
}

function getLastActiveStage(progress: AssistantProgress): ActiveProgressStage {
  for (let i = progress.steps.length - 1; i >= 0; i--) {
    const stage = progress.steps[i].stage
    if (stage === "searched") return "searching"
    if (stage === "reranked") return "reranking"
    if (
      stage === "understanding" ||
      stage === "searching" ||
      stage === "reranking" ||
      stage === "generating"
    ) {
      return stage
    }
  }
  return "understanding"
}
