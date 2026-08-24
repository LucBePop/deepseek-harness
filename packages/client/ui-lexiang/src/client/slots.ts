/**
 * Lexiang drawer slot contract: the footer-action seat's injected face and
 * the panel's props. The footer action is a list seat beside Settings; each
 * entry receives only the column display state plus this package's inject.
 * @module @deepseek-ai/dsh-client-ui-lexiang/client/slots
 */

import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SidebarFooterActionOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { LexiangNode } from '@deepseek-ai/dsh-lexiang-service/types'
import type { LexiangController } from './controller.ts'

/** Result of asking the current session's agent to read one document. */
export type AskAgentResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: 'no-session' | 'invalid-link' | 'rejected' | 'transport-error' }

/**
 * Outcome of opening one node. Pages resolve synchronously to `opened` and
 * open a new tab. File/HTML entries resolve asynchronously then trigger the
 * browser download directly (`download-started`), or fail (`download-error`).
 */
export type OpenLinkResult =
  | { readonly outcome: 'opened' }
  | { readonly outcome: 'download-started' }
  | { readonly outcome: 'download-error'; readonly message: string }

/** Injected callbacks handed to the footer-action row by this plugin. */
export interface LexiangActionInjected {
  /** Open one node: pages open a new tab; file/HTML entries resolve a download. */
  openLink: (node: LexiangNode) => OpenLinkResult | Promise<OpenLinkResult>
  /** Ask the current session's agent to read one node's document. */
  askAgent: (node: LexiangNode) => Promise<AskAgentResult>
  /** The tree controller backing the drawer. */
  controller: LexiangController
}

/** Full props of the footer action: layout owner share + injected callbacks + locale. */
export type LexiangActionProps =
  PropsRuntime<'sidebar.footer.action'>
  & SidebarFooterActionOwnerProps
  & LexiangActionInjected
  & PropsLocale<'lexiang'>

/** Injected callbacks handed to the drawer panel. */
export interface LexiangPanelInjected {
  /** Close the drawer. */
  close: () => void
  /** Open one node: pages open a new tab; file/HTML entries resolve a download. */
  openLink: (node: LexiangNode) => OpenLinkResult | Promise<OpenLinkResult>
  /** Ask the current session's agent to read one node's document. */
  askAgent: (node: LexiangNode) => Promise<AskAgentResult>
  /** The tree controller backing the drawer. */
  controller: LexiangController
}

/** Full props of the drawer panel: injected callbacks + locale. */
export type LexiangPanelProps =
  LexiangPanelInjected
  & PropsLocale<'lexiang'>
