/**
 * Lexiang knowledge-base browser plugin, host half.
 * @module @deepseek-ai/dsh-client-ui-lexiang
 */

export type {
  LexiangActionInjected, LexiangActionProps, LexiangPanelInjected, LexiangPanelProps,
} from './client/slots.ts'
export type { LexiangKey } from './client/locales.ts'

/** Host plugin body; the browser implementation is loaded from `./client`. */
export function apply(): void {}
