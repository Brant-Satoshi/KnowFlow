/**
 * Public knowledge bases (ADR-016): anonymous catalog, site-admin-only
 * publishing, clone-before-asking with reuse of an existing clone, and the
 * guest "Clone" → login → auto-clone → chat flow.
 *
 * Needs the showcase KBs from `pnpm seed:demo`; skips when the catalog is
 * empty. The shared e2e user is not in SITE_ADMIN_EMAILS.
 */
import { expect, test, type APIRequestContext } from "@playwright/test"

const E2E_EMAIL = "e2e-playwright@knowflow.test"
const E2E_PASSWORD = "playwright-e2e-pass"
const ANONYMOUS = { cookies: [], origins: [] }

type CatalogEntry = { id: string; name: string }

async function firstPublicKb(request: APIRequestContext): Promise<CatalogEntry | undefined> {
  const res = await request.get("/api/knowledge-bases/public")
  const body = await res.json()
  return body.data?.knowledgeBases?.[0]
}

async function ownWorkspaceId(request: APIRequestContext): Promise<string> {
  const body = await (await request.get("/api/workspaces")).json()
  const own = body.data.workspaces.find((w: { role: string }) => w.role === "owner")
  expect(own, "e2e user owns a workspace").toBeTruthy()
  return own.id
}

test.describe("anonymous visitor", () => {
  test.use({ storageState: ANONYMOUS })

  test("can list the catalog without exposing owner data", async ({ request }) => {
    const res = await request.get("/api/knowledge-bases/public")
    expect(res.status()).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(Array.isArray(body.data.knowledgeBases)).toBe(true)
    const serialized = JSON.stringify(body)
    expect(serialized).not.toContain("userId")
    expect(serialized).not.toContain("@")
  })

  test("cannot publish or clone", async ({ request }) => {
    const kb = await firstPublicKb(request)
    test.skip(!kb, "no public KBs — run pnpm seed:demo")
    const visibility = await request.patch(`/api/knowledge-bases/${kb!.id}/visibility`, {
      data: { visibility: "private" },
    })
    expect(visibility.status()).toBe(401)
    const clone = await request.post(`/api/knowledge-bases/${kb!.id}/clone`, {
      data: { workspaceId: kb!.id },
    })
    expect(clone.status()).toBe(401)
  })

  test("sees the guest home, and Clone → sign in → lands in the cloned chat", async ({ page, request }) => {
    const kb = await firstPublicKb(request)
    test.skip(!kb, "no public KBs — run pnpm seed:demo")

    await page.goto("/")
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByRole("heading", { name: "Ask your documents, get cited answers" })).toBeVisible()
    await expect(page.getByText("Official").first()).toBeVisible()

    const card = page.locator("div.rounded-2xl", { hasText: kb!.name }).first()
    await card.getByRole("button", { name: "Clone" }).click()
    await expect(page).toHaveURL(/\/login\?next=/)

    await page.getByLabel("Email").fill(E2E_EMAIL)
    await page.getByLabel("Password").fill(E2E_PASSWORD)
    await page.getByRole("button", { name: "Sign in" }).click()

    await expect(page).toHaveURL(/\/knowledge-bases\/[0-9a-f-]+\/chat/, { timeout: 30_000 })
  })
})

test.describe("signed-in non-admin", () => {
  test("cannot publish their own knowledge base", async ({ request }) => {
    const created = await request.post("/api/knowledge-bases", {
      data: { name: `E2E Publish ${Date.now()}`, description: "" },
    })
    const kbId = (await created.json()).data?.knowledgeBase?.id
    expect(kbId).toBeTruthy()
    try {
      const res = await request.patch(`/api/knowledge-bases/${kbId}/visibility`, {
        data: { visibility: "public" },
      })
      expect(res.status()).toBe(403)
      expect((await res.json()).data).toMatchObject({ code: "SITE_ADMIN_REQUIRED" })
    } finally {
      await request.delete(`/api/knowledge-bases/${kbId}`)
    }
  })

  test("a repeat clone returns the existing copy", async ({ request }) => {
    const kb = await firstPublicKb(request)
    test.skip(!kb, "no public KBs — run pnpm seed:demo")
    const workspaceId = await ownWorkspaceId(request)

    const first = await request.post(`/api/knowledge-bases/${kb!.id}/clone`, { data: { workspaceId } })
    expect([200, 201]).toContain(first.status())
    const firstBody = await first.json()

    const second = await request.post(`/api/knowledge-bases/${kb!.id}/clone`, { data: { workspaceId } })
    expect(second.status()).toBe(200)
    const secondBody = await second.json()
    expect(secondBody.data.existing).toBe(true)
    expect(secondBody.data.knowledgeBase.id).toBe(firstBody.data.knowledgeBase.id)
  })
})
