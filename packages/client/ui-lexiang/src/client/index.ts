/**
 * Lexiang knowledge-base browser plugin, browser half. A footer action beside
 * Settings opens a drawer backed by the generated `lexiang` Host Remote. Leaf
 * rows offer "open link" and "ask the agent to read" (the latter prompts the
 * current session through `sessions.binding(id).session.prompt`).
 * @module @deepseek-ai/dsh-client-ui-lexiang/client
 */

import type { ClientContext, SessionId } from '@deepseek-ai/dsh-client-runtime/client'
// Type-only: pulls the generated Remote API and ctx.remote merge through the Client assembly boundary.
import type {} from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Type-only: pulls the ui-sidebar SlotMap merge (the footer-action entry).
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { LexiangNode } from '@deepseek-ai/dsh-lexiang-service/types'
import { LexiangController } from './controller.ts'
import { LexiangAction } from './LexiangAction.tsx'
import { en, zh, type LexiangKey } from './locales.ts'
import type { AskAgentResult, LexiangActionInjected } from './slots.ts'

export type {
  LexiangActionInjected, LexiangActionProps, LexiangPanelInjected, LexiangPanelProps,
} from './slots.ts'
export type {
  LexiangController, LexiangNodeRecord, LexiangRemote, LexiangSearchState, LexiangTreeView,
} from './controller.ts'
export type { LexiangKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** The Lexiang drawer and tree copy. */
    lexiang: LexiangKey
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'lexiang'

/**
 * Required services: slot registry, the generated Remote namespace, sessions
 * (for "ask the agent to read"), and the copy.
 */
export const inject = ['slots', 'remote', 'remote.lexiang', 'locale', 'sessions']

/** Fallback domain when the identity call has not settled yet. */
const FALLBACK_DOMAIN = 'https://lexiangla.com'

/**
 * Resolve a node's canonical absolute URL from the validated company domain
 * and the host-provided relative link. Returns undefined when either side is
 * invalid: the domain must be https, the link must be a plain path (never an
 * absolute URL, scheme, or protocol-relative `//`).
 */
function resolveLink(identity: { readonly companyDomain?: string } | null, node: LexiangNode): string | undefined {
  if (node.link === undefined) return undefined
  let domain = (identity?.companyDomain ?? FALLBACK_DOMAIN).trim()
  if (!/^https:\/\//u.test(domain)) return undefined
  domain = domain.replace(/\/+$/u, '')
  if (!node.link.startsWith('/') || node.link.startsWith('//')) return undefined
  return domain + node.link
}

/**
 * Client plugin body: the footer action and its drawer.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-lexiang: dictionaries')

  const controller = new LexiangController(ctx.remote.lexiang)

  /** Open one node's lexiangla page in a new tab. */
  const openLink = (node: LexiangNode): void => {
    const url = resolveLink(controller.getSnapshot().identity, node)
    if (url === undefined) return
    window.open(url, '_blank', 'noopener')
  }

  /**
   * Ask the current session's agent to read one document. Validates the link,
   * verifies the entry still exists through `describe`, then sends a steer
   * prompt; only an accepted prompt reports success. The whole flow is
   * exception-safe: any transport throw maps to `transport-error`.
   */
  const askAgent = async (node: LexiangNode): Promise<AskAgentResult> => {
    const current: SessionId | undefined = ctx.sessions.list.getSnapshot().current
    const binding = current === undefined ? undefined : ctx.sessions.binding(current)
    if (binding === undefined) return { ok: false, code: 'no-session' }
    const url = resolveLink(controller.getSnapshot().identity, node)
    if (url === undefined) return { ok: false, code: 'invalid-link' }
    // Verify the entry before sending: an invalid id must not surface as
    // success. A transport throw here is a failure, not a rejection.
    let described
    try {
      described = await ctx.remote.lexiang.describe({ entryId: node.id })
    } catch {
      return { ok: false, code: 'transport-error' }
    }
    if (!described.ok || !described.value.ok) return { ok: false, code: 'invalid-link' }
    const text = `请读取乐享文档《${node.name}》（entry_id: ${node.id}）\n链接：${url}，并总结内容要点。`
    let sent
    try {
      sent = await binding.session.prompt([{ type: 'text', text }], 'steer')
    } catch {
      return { ok: false, code: 'transport-error' }
    }
    if (!sent.ok) return { ok: false, code: 'rejected' }
    return { ok: true }
  }

  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register(
    {
      name: 'sidebar.footer.action',
      id: 'lexiang',
      locale: NS,
      inject: (): LexiangActionInjected => ({
        openLink,
        askAgent,
        controller,
      }),
    },
    LexiangAction,
  ))
}
