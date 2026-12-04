"use client"

import { Loader2, WifiOff } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { useLanguage } from "@/lib/i18n/LanguageContext"
import type { ConnectionState } from "@/lib/hooks/use-chat-stream"
import { MAX_RECONNECT_ATTEMPTS } from "@/lib/llm/reconnect-policy"

interface ConnectionStatusProps {
  connection: ConnectionState
  onReconnect: () => void
  t: ReturnType<typeof useLanguage>["t"]
}

/**
 * Connection to the active run (ADR-015), separate from the answer's own
 * progress: the run may still be generating while this client is offline.
 * Once retries are exhausted, a manual reconnect is offered — not regenerate.
 */
export function ConnectionStatus({ connection, onReconnect, t }: ConnectionStatusProps) {
  if (connection.status === "connected") return null

  if (connection.status === "reconnecting") {
    return (
      <div
        role="status"
        data-testid="chat-reconnecting"
        className="mt-3 inline-flex items-center gap-1.5 rounded-[7px] border border-border bg-muted px-2.5 py-1.5 text-[12.5px] text-muted-foreground"
      >
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
        <span>
          {t.connection.reconnecting
            .replace("{attempt}", String(connection.attempt))
            .replace("{max}", String(MAX_RECONNECT_ATTEMPTS))}
        </span>
      </div>
    )
  }

  return (
    <div
      role="alert"
      data-testid="chat-disconnected"
      className="mt-3 inline-flex items-center gap-2 rounded-[7px] border border-border bg-muted px-2.5 py-1.5 text-[12.5px] text-muted-foreground"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0" />
      <span>{t.connection.disconnected}</span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-6 cursor-pointer px-2 text-[12px]"
        onClick={onReconnect}
      >
        {t.connection.reconnect}
      </Button>
    </div>
  )
}
