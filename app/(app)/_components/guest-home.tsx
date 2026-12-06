"use client"

import Link from "next/link"
import { BrandLogo } from "@/components/brand-logo"
import { SettingsMenu } from "@/components/settings-menu"
import { Button } from "@/components/ui/button"
import { BRAND_NAME } from "@/lib/brand"
import { useLanguage } from "@/lib/i18n/LanguageContext"
import { PublicKnowledgeBases } from "./home-public-kbs"

const noop = () => {}

/** `/` for anonymous visitors: the public catalog only (ADR-016). */
export function GuestHome() {
  const { home: t, language } = useLanguage()

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <header className="sticky top-0 z-20 flex h-13 items-center justify-between gap-3 border-b border-border bg-background px-5">
        <BrandLogo
          name={BRAND_NAME}
          wordmarkAccent
          textClassName="truncate text-lg font-semibold tracking-[-0.04em] text-foreground"
        />
        <div className="flex items-center gap-2">
          <Button asChild variant="ghost" size="sm" className="cursor-pointer">
            <Link href="/login">{t.guestSignIn}</Link>
          </Button>
          <Button asChild size="sm" className="cursor-pointer">
            <Link href="/register">{t.guestRegister}</Link>
          </Button>
          <SettingsMenu />
        </div>
      </header>

      <main className="mx-auto w-full min-w-0 max-w-310 px-4 py-8 sm:px-6 md:py-12 lg:px-8 2xl:max-w-400 2xl:px-12">
        <div className="mb-10 max-w-2xl">
          <h1 className="font-sans text-2xl font-semibold tracking-[-0.02em] text-foreground sm:text-3xl">
            {t.guestHeroTitle}
          </h1>
          <p className="mt-3 text-sm/relaxed text-muted-foreground">{t.guestHeroSubtitle}</p>
        </div>

        <PublicKnowledgeBases
          t={t}
          language={language}
          guest
          workspaces={[]}
          activeWorkspaceId={null}
          refreshToken={0}
          onCloned={noop}
        />
      </main>
    </div>
  )
}
