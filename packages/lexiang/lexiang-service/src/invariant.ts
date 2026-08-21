/** Package-owned invariant companion. @module @deepseek-ai/dsh-lexiang-service/invariant */

/* jscpd:ignore-start */
import type { Context } from '@deepseek-ai/cordis'
import type { InvariantInstaller } from '@deepseek-ai/dsh-invariants'

const PACKAGE_NAME = '@deepseek-ai/dsh-lexiang-service'

/** Cordis companion plugin name. */
export const name = 'lexiang-service-invariant'
/** Services required before the companion can reserve and check package ownership. */
export const inject = ['invariants']

/**
 * No runtime invariant: the service is a read-only projection of the MCP
 * bridge, and the mcp-client instance owns the tool registrations it reads.
 */
const install: InvariantInstaller = Object.assign(() => {}, { inject: ['lexiang'] })

/**
 * Register this package's invariant companion.
 * @param ctx - Cordis context carrying the invariant service.
 * @returns the installed registration's disposer after setup succeeds.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
/* jscpd:ignore-end */
