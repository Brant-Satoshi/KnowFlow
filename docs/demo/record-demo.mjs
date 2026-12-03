// Records the README demo video against local `pnpm dev` (Docker DB up,
// `pnpm seed:demo` run so the `olympus` eval dataset exists).
// Signs in as a throwaway local account (registered on first run) and
// deletes its knowledge bases before recording.
//
// Usage (from the repo root):
//   mkdir -p /tmp/rec && NO_PROXY=localhost node docs/demo/record-demo.mjs /tmp/rec
// Writes raw.webm plus marks.json (segment timestamps; the video starts
// ~1.6s after the "start" clock). Then speed up the eval wait 10x, where A/B
// are the eval-wait / eval-done marks converted to video time:
//   ffmpeg -i raw.webm -filter_complex "[0:v]trim=0.3:A,setpts=PTS-STARTPTS[a];
//     [0:v]trim=A:B,setpts=(PTS-STARTPTS)/10[b];[0:v]trim=B,setpts=PTS-STARTPTS[c];
//     [a][b][c]concat=n=3:v=1[v]" -map "[v]" -c:v libx264 -crf 22 -pix_fmt yuv420p
//     -r 30 -movflags +faststart demo.mp4
// Upload demo.mp4 through a GitHub comment box and put the user-attachments
// URL on its own line in both READMEs.
import path from "node:path"
import fs from "node:fs"
import { fileURLToPath } from "node:url"
import { chromium } from "@playwright/test"

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const outDir = process.argv[2]

const BASE = "http://localhost:3000"
const EMAIL = "readme-video@knowflow.test"
const PASSWORD = "readme-video-pass-2026"
const FIXTURE = path.join(projectDir, "tests/fixtures/sample.txt")
const SIZE = { width: 1280, height: 800 }

const t0 = Date.now()
const marks = []
const mark = (label) => {
  const t = (Date.now() - t0) / 1000
  marks.push({ t, label })
  console.log(`[${t.toFixed(1)}s] ${label}`)
}

// Fake cursor: Playwright's video does not draw the mouse.
const CURSOR = `
window.addEventListener('DOMContentLoaded', () => {
  const c = document.createElement('div')
  c.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;width:18px;height:18px;border-radius:50%;background:rgba(255,255,255,.85);border:2px solid rgba(0,0,0,.6);transform:translate(-50%,-50%);transition:width .1s,height .1s;left:-50px;top:-50px'
  document.body.appendChild(c)
  addEventListener('mousemove', e => { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px' }, true)
  addEventListener('mousedown', () => { c.style.width = c.style.height = '12px' }, true)
  addEventListener('mouseup', () => { c.style.width = c.style.height = '18px' }, true)
})`

async function main() {
  const browser = await chromium.launch()
  // Sign in and clean up outside the recording.
  const setup = await browser.newContext()
  let r = await setup.request.post(`${BASE}/api/auth/login`, { data: { email: EMAIL, password: PASSWORD } })
  if (r.status() !== 200) {
    r = await setup.request.post(`${BASE}/api/auth/register`, { data: { email: EMAIL, password: PASSWORD } })
  }
  const kbs = (await (await setup.request.get(`${BASE}/api/knowledge-bases`)).json()).data
  for (const kb of kbs?.knowledgeBases ?? kbs ?? []) {
    await setup.request.delete(`${BASE}/api/knowledge-bases/${kb.id}`)
  }
  const storageState = await setup.storageState()
  await setup.close()

  const ctx = await browser.newContext({
    viewport: SIZE,
    storageState,
    locale: "en-US",
    colorScheme: "dark",
    recordVideo: { dir: outDir, size: SIZE },
  })
  await ctx.addInitScript(CURSOR)
  const page = await ctx.newPage()
  let mx = 640, my = 400
  async function click(locator) {
    await locator.waitFor({ state: "visible" })
    const b = await locator.boundingBox()
    const x = b.x + b.width / 2, y = b.y + b.height / 2
    await page.mouse.move(x, y, { steps: 25 })
    mx = x; my = y
    await page.waitForTimeout(250)
    await page.mouse.down(); await page.mouse.up()
  }
  const pause = (ms) => page.waitForTimeout(ms)

  mark("start")
  await page.goto(BASE)
  await page.mouse.move(mx, my)
  await pause(1500)

  // 1. Create KB
  mark("create-kb")
  await click(page.getByRole("button", { name: /create knowledge base/i }).last())
  const dialog = page.getByRole("dialog")
  await dialog.getByPlaceholder(/name/i).pressSequentially("Olympus Demo", { delay: 60 })
  await dialog.getByRole("textbox").nth(1).pressSequentially("Internal docs about the Olympus Initiative", { delay: 30 })
  await pause(400)
  await click(dialog.getByRole("button", { name: /^create$/i }))
  await page.waitForURL(/\/knowledge-bases\/.+\/chat/)
  await pause(1500)

  // 2. Upload + indexing
  mark("upload")
  await page.locator("#panel-file-upload").setInputFiles(FIXTURE)
  const sendBtn = page.getByRole("button", { name: "Send", exact: true })
  const box = page.getByRole("textbox")
  mark("indexing-wait")
  await page.getByText("indexed", { exact: true }).first().waitFor({ timeout: 180_000 })
  mark("indexed")
  await pause(1500)

  // 3. Grounded answer + citation
  mark("ask")
  await click(box)
  await box.pressSequentially("Who is the lead researcher of the Olympus Initiative?", { delay: 45 })
  await pause(400)
  await click(sendBtn)
  mark("answer-wait")
  await page.getByText(/^Thought for/).first().waitFor({ timeout: 240_000 })
  mark("answered")
  await pause(2500)
  const citation = page.locator('[data-testid="citation"]').first()
  if (await citation.count()) {
    mark("citation")
    await click(citation)
    await pause(4000)
    await page.keyboard.press("Escape")
    await pause(800)
  } else {
    console.log("WARN: no citation rendered")
  }

  // 4. Refusal
  mark("refusal")
  await click(box)
  await box.pressSequentially("What is the weather in Paris today?", { delay: 45 })
  await pause(400)
  await click(sendBtn)
  mark("refusal-wait")
  await page.getByText(/^Thought for/).nth(1).waitFor({ timeout: 240_000 }).catch(() => {})
  mark("refused")
  await pause(3500)

  // 5. Eval
  mark("eval")
  await page.goto(`${BASE}/eval`)
  await pause(1500)
  const kbSelect = page.getByRole("combobox").filter({ hasText: "Olympus Demo" })
  const b = await kbSelect.boundingBox()
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 25 })
  await pause(300)
  await kbSelect.selectOption({ label: /Olympus Demo/ }).catch(async () => {
    const v = await kbSelect.locator("option", { hasText: "Olympus Demo" }).getAttribute("value")
    await kbSelect.selectOption(v)
  })
  await pause(1200)
  await click(page.getByRole("button", { name: /run evaluation/i }))
  mark("eval-wait")
  await page.waitForResponse((res) => res.url().includes("/api/eval/run") && res.request().method() === "POST", { timeout: 600_000 })
  mark("eval-done")
  await pause(3000)
  await page.mouse.wheel(0, 500)
  await pause(3000)
  mark("end")

  const video = page.video()
  await ctx.close()
  const out = path.join(outDir, "raw.webm")
  await video.saveAs(out)
  fs.writeFileSync(path.join(outDir, "marks.json"), JSON.stringify(marks, null, 2))
  await browser.close()
  console.log("saved", out)
}

main().catch((e) => { console.error(e); process.exit(1) })
