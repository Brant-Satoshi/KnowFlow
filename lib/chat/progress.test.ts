import assert from "node:assert/strict"
import { test } from "node:test"
import { addStep, completeProgress, failProgress, startProgress, stopProgress, toProgressStep, type ProgressData } from "./progress"

function step(data: Omit<ProgressData, "messageId">, at = 2) {
  const result = toProgressStep({ messageId: "m1", ...data }, at)
  assert.ok(result)
  return result
}

test("a server step carries its count", () => {
  assert.deepEqual(step({ stage: "searched", recalledCount: 20 }), { stage: "searched", at: 2, meta: { count: 20 } })
  assert.deepEqual(step({ stage: "reranked", finalCount: 0 }).meta, { count: 0 })
  assert.equal(step({ stage: "searching" }).meta, undefined)
})

test("an unknown stage is ignored", () => {
  assert.equal(toProgressStep({ messageId: "m1", stage: "future" }, 2), null)
})

test("steps are appended after the seeded one, and a skipped rerank is remembered", () => {
  let progress = addStep(startProgress(1), step({ stage: "reranked", finalCount: 1, rerankSkipped: true }))
  progress = addStep(progress, step({ stage: "generating" }, 3))
  assert.deepEqual(progress.steps.map((s) => s.stage), ["understanding", "reranked", "generating"])
  assert.equal(progress.currentStage, "generating")
  assert.equal(progress.rerankSkipped, true)
})

test("completing a turn records no failed stage", () => {
  const done = completeProgress(startProgress(1), 9)
  assert.equal(done.currentStage, "done")
  assert.equal(done.completedAt, 9)
  assert.equal(done.failedStage, undefined)
})

test("a stopped turn points at the stage that was under way", () => {
  const stopped = stopProgress(addStep(startProgress(1), step({ stage: "searched" })), 9)
  assert.equal(stopped.currentStage, "stopped")
  assert.equal(stopped.failedStage, "searching")
  assert.equal(stopProgress(startProgress(1), 9).failedStage, "understanding")
})

test("a failure exposes a code only when the error text is one", () => {
  const coded = failProgress(startProgress(1), new Error("llm_error"), 9)
  assert.equal(coded.currentStage, "error")
  assert.equal(coded.errorCode, "llm_error")
  const raw = failProgress(startProgress(1), new Error("boom"), 9)
  assert.equal(raw.errorCode, undefined)
  assert.equal(raw.errorMessage, "boom")
})
