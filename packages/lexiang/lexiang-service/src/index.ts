/**
 * Lexiang knowledge-base browse service.
 *
 * A thin read-only bridge between the browser UI and the `mcp__lexiang__*`
 * tools registered on `ctx.tools`. Each Remote method maps to one or two MCP
 * calls and projects the canonical `{code, message, data}` envelope into the
 * typed vocabulary in `types.ts`. The service never writes to Lexiang — the
 * browser surface is a browse/search/describe view.
 *
 * The Typert generator derives the `./remote` client and the Gateway binding
 * from the `@Remote` markers below at build time.
 * @module @deepseek-ai/dsh-lexiang-service
 */

import { randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm/brand'
// Side-effect type import: declaration-merges `ctx.tools` onto Context.
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {} from '@deepseek-ai/dsh-tools'
import { TypertRemoteService, Remote } from '@deepseek-ai/dsh-typert-protocol'
import type {
  LexiangBrowseRequest,
  LexiangBrowseResult,
  LexiangDescribeRequest,
  LexiangDescribeResult,
  LexiangDownloadRequest,
  LexiangDownloadResult,
  LexiangEntryMeta,
  LexiangNode,
  LexiangNodeKind,
  LexiangSearchHit,
  LexiangSearchRequest,
  LexiangSearchResult,
  LexiangWhoamiResult,
  LexiangWhoamiValue,
} from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    lexiang: LexiangService
  }
}

/** Per-MCP-call timeout (ms); listing calls stay well under this. */
const MCP_CALL_TIMEOUT_MS = 30_000

/** Canonical Lexiang MCP envelope. */
interface LexiangEnvelope {
  code?: number
  message?: string
  data?: unknown
}

/**
 * The canonical result body the executor returns for an MCP tool: a text
 * projection plus optional structured content.
 */
interface McpBody {
  content?: readonly JsonValue[]
  structuredContent?: JsonValue
}

/** Frozen success/rejected helpers, matching the package's branch discipline. */
function success<T>(value: T): { readonly ok: true; readonly value: T } {
  return Object.freeze({ ok: true as const, value })
}

function rejected<E extends { code: string; message: string }>(
  error: E,
): { readonly ok: false; readonly error: E } {
  return Object.freeze({ ok: false as const, error: Object.freeze(error) })
}

/** Map an entry_type string onto the compact node vocabulary. */
function kindOf(entryType: string | undefined): LexiangNodeKind {
  switch (entryType) {
    case 'team': return 'team'
    case 'space': return 'space'
    case 'folder': return 'folder'
    case 'page': return 'page'
    case 'file': return 'file'
    default: return 'unknown'
  }
}

/** Strip `<em>`-style highlight markup from search titles. */
function stripHighlight(title: string | undefined): string | undefined {
  if (title === undefined) return undefined
  return title.replace(/<[^>]+>/g, '')
}

/** Deduplicated failure-code vocabulary shared by every Remote result. */
type LexiangFailureCode = 'invalid-scope' | 'mcp-unavailable' | 'mcp-error'

/** Identity cache TTL (ms): the personal-space root is stable per session. */
const IDENTITY_TTL_MS = 60_000

/** Safe pagination cap: at most this many pages are drained per listing. */
const MAX_LIST_PAGES = 5

/** Safe pagination cap: at most this many items are aggregated per listing. */
const MAX_LIST_ITEMS = 500

/** Per-page listing size passed to MCP calls that accept `limit`. */
const LIST_PAGE_SIZE = 100

/**
 * Only `entry_type === 'file'` is verified as resolvable to a download URL via
 * `target_id` → `file_download_file`. Pages/folders/spaces never resolve a
 * file download; a document/video/attachment also reports `entry_type: "file"`
 * (distinguished only by extension), so this single value covers them.
 */
const DOWNLOADABLE_ENTRY_TYPES = new Set(['file'])

/**
 * Lexiang browsing service. Remote endpoints:
 * - `browse` — one level of the team → space → entry tree (the personal
 *   knowledge base is injected at the root level, above the teams);
 * - `search` — keyword search across knowledge bases;
 * - `describe` — metadata for one entry;
 * - `whoami` — connection identity for the panel header.
 */
export class LexiangService extends TypertRemoteService {
  static inject = ['tools']

  /** Cached identity (whoami), reused by root browsing. */
  private identityCache: { at: number; value: LexiangWhoamiValue } | null = null

  /**
   * @param ctx - Host context carrying the tool registry the MCP bridge
   * registered `mcp__lexiang__*` tools on.
   */
  constructor(ctx: Context) {
    super(ctx, 'lexiang')
  }

  /**
   * Fetch one level of the tree. A `teams` scope lists teams; a `spaces`
   * scope lists the knowledge bases of one team; a `children` scope lists the
   * entries under one space/folder. Every expandable node carries its own
   * `browse` scope so the client can expand without knowing MCP internals.
   * Records without a usable id are skipped; pagination is drained with a
   * safety cap and reported through `truncated`.
   * @param request - the listing scope.
   * @returns the level's nodes, or an explicit failure.
   */
  @Remote('browse')
  async browse(request: LexiangBrowseRequest): Promise<LexiangBrowseResult> {
    try {
      const scope = request.scope
      if (scope.scope === 'teams') {
        const { items, truncated } = await this.listAll(
          'team_list_teams', {}, 'teams', 'next_page_token',
        )
        const teams = items as Array<{ id?: unknown; name?: unknown }>
        const nodes: LexiangNode[] = []
        // The personal knowledge base is not under any team; surface it at the
        // root level, above the teams, so the drawer shows every space. A
        // failing identity must not sink the team tree (handoff P2-1).
        let identity: LexiangWhoamiValue | null = null
        try {
          identity = await this.resolveIdentity()
        } catch {
          identity = null
        }
        if (identity !== null
          && identity.personalSpaceId !== undefined
          && identity.personalSpaceRootEntryId !== undefined) {
          nodes.push({
            id: identity.personalSpaceId,
            name: identity.personalSpaceName ?? '个人知识库',
            kind: 'space',
            hasChildren: true,
            browse: { scope: 'children', parentId: identity.personalSpaceRootEntryId },
          })
        }
        for (const raw of teams) {
          if (typeof raw.id !== 'string' || raw.id.length === 0) continue
          nodes.push({
            id: raw.id,
            name: typeof raw.name === 'string' && raw.name.length > 0 ? raw.name : '(未命名团队)',
            kind: 'team',
            hasChildren: true,
            browse: { scope: 'spaces', teamId: raw.id },
          })
        }
        return success({ nodes, truncated })
      }
      if (scope.scope === 'spaces') {
        const { items, truncated } = await this.listAll(
          'space_list_spaces', { team_id: scope.teamId }, 'spaces', 'next_page_token',
        )
        const spaces = items as Array<{ id?: unknown; name?: unknown; root_entry_id?: unknown }>
        const nodes: LexiangNode[] = []
        for (const raw of spaces) {
          if (typeof raw.id !== 'string' || raw.id.length === 0) continue
          const rootEntry = typeof raw.root_entry_id === 'string' && raw.root_entry_id.length > 0
            ? raw.root_entry_id
            : undefined
          nodes.push({
            id: raw.id,
            name: typeof raw.name === 'string' && raw.name.length > 0 ? raw.name : '(未命名知识库)',
            kind: 'space',
            hasChildren: true,
            ...(rootEntry === undefined ? {} : {
              browse: { scope: 'children' as const, parentId: rootEntry },
            }),
          })
        }
        return success({ nodes, truncated })
      }
      const { items, truncated } = await this.listAll(
        'entry_list_children', { parent_id: scope.parentId }, 'entries', 'next_page_token',
      )
      const entries = items as Array<{
        id?: unknown
        name?: unknown
        entry_type?: unknown
        has_children?: unknown
      }>
      const nodes: LexiangNode[] = []
      for (const raw of entries) {
        if (typeof raw.id !== 'string' || raw.id.length === 0) continue
        const kind = kindOf(typeof raw.entry_type === 'string' ? raw.entry_type : undefined)
        const hasChildren = raw.has_children === true
        const browse = hasChildren && (kind === 'folder' || kind === 'space')
          ? { scope: 'children' as const, parentId: raw.id }
          : undefined
        nodes.push({
          id: raw.id,
          name: typeof raw.name === 'string' && raw.name.length > 0 ? raw.name : '(未命名条目)',
          kind,
          hasChildren,
          ...(kind === 'page' ? { link: `/pages/${raw.id}` } : {}),
          ...(browse === undefined ? {} : { browse }),
        })
      }
      return success({ nodes, truncated })
    } catch (error) {
      return rejected(this.failure('mcp-error', error))
    }
  }

  /**
   * Keyword search across knowledge bases (titles and bodies).
   * @param request - keyword and optional cap.
   * @returns matching entries with derivable links.
   */
  @Remote('search')
  async search(request: LexiangSearchRequest): Promise<LexiangSearchResult> {
    try {
      // Clamp the requested cap into the safe range (handoff P2-2). Search is
      // intentionally single-page: the result set is relevance-ranked and full
      // pages of long documents would exceed the call timeout; a lingering
      // next-page token is surfaced as `truncated` instead of being drained.
      const rawLimit = request.limit ?? 50
      const limit = Number.isSafeInteger(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 50
      const data = await this.callMcp<{
        docs?: Array<{
          id?: unknown
          title?: unknown
          target_type?: unknown
          target_id?: unknown
          space_id?: unknown
          team_id?: unknown
        }>
        page_token?: unknown
      }>('search_kb_search', { keyword: request.keyword, limit, type: 'all' })
      const docs = Array.isArray(data.docs) ? data.docs : []
      const nextToken = data.page_token
      const truncated = typeof nextToken === 'string' && nextToken.length > 0 && docs.length > 0
      const hits: LexiangSearchHit[] = []
      for (const raw of docs) {
        const rawId = typeof raw.target_id === 'string' && raw.target_id.length > 0
          ? raw.target_id
          : typeof raw.id === 'string' ? raw.id : ''
        if (rawId.length === 0) continue
        const targetType = typeof raw.target_type === 'string' ? raw.target_type : undefined
        const teamId = typeof raw.team_id === 'string' ? raw.team_id : undefined
        const spaceId = typeof raw.space_id === 'string' ? raw.space_id : undefined
        const link = this.hitLink(targetType, rawId, teamId)
        hits.push({
          id: rawId,
          name: stripHighlight(typeof raw.title === 'string' ? raw.title : undefined) ?? '(未命名)',
          type: targetType ?? 'unknown',
          ...(spaceId !== undefined ? { spaceId } : {}),
          ...(teamId !== undefined ? { teamId } : {}),
          ...(link !== undefined ? { link } : {}),
        })
      }
      return success({ hits, truncated })
    } catch (error) {
      return rejected(this.failure('mcp-error', error))
    }
  }

  /**
   * Metadata for one entry (id, name, type, owning space).
   * @param request - the entry id.
   * @returns the projected metadata.
   */
  @Remote('describe')
  async describe(request: LexiangDescribeRequest): Promise<LexiangDescribeResult> {
    try {
      const data = await this.callMcp<{ entry?: {
        id?: string
        name?: string
        entry_type?: string
        space_id?: string
        parent_id?: string
        target_id?: string
      } }>('entry_describe_entry', { entry_id: request.entryId })
      const entry = data.entry ?? data as unknown as {
        id?: string
        name?: string
        entry_type?: string
        space_id?: string
        parent_id?: string
        target_id?: string
      }
      const meta: LexiangEntryMeta = {
        id: entry.id ?? request.entryId,
        name: entry.name ?? '(未命名条目)',
        entryType: entry.entry_type ?? 'unknown',
        ...(entry.space_id !== undefined ? { spaceId: entry.space_id } : {}),
        ...(entry.parent_id !== undefined ? { parentId: entry.parent_id } : {}),
        ...(entry.target_id !== undefined ? { targetId: entry.target_id } : {}),
      }
      return success({ entry: meta })
    } catch (error) {
      return rejected(this.failure('mcp-error', error))
    }
  }

  /**
   * Connection identity used by the panel header and link building.
   * @returns company/user summary, or an explicit failure.
   */
  @Remote('whoami')
  async whoami(): Promise<LexiangWhoamiResult> {
    try {
      const identity = await this.resolveIdentity()
      if (identity === null) {
        return rejected(this.failure('mcp-error', new Error('lexiang whoami returned no identity')))
      }
      return success(identity)
    } catch (error) {
      return rejected(this.failure('mcp-error', error))
    }
  }

  /**
   * Resolve one entry into a temporary download URL. Only verified-downloadable
   * file entries (`entry_type: "file"`) carry a `target_id` (the underlying file
   * id); that id is fed to the read-only `file_download_file` to obtain a
   * short-lived HTTPS signed URL on the LeXiang asset CDN. Non-file entries and
   * entries without a `target_id` fail explicitly.
   * @param request - the entry to download.
   * @returns a temporary download URL + display filename, or an explicit failure.
   */
  @Remote('download')
  async download(request: LexiangDownloadRequest): Promise<LexiangDownloadResult> {
    try {
      const data = await this.callMcp<{
        entry?: {
          id?: string
          name?: string
          entry_type?: string
          target_id?: string
        }
      }>('entry_describe_entry', { entry_id: request.entryId })
      const entry = (data.entry ?? data) as {
        id?: string
        name?: string
        entry_type?: string
        target_id?: string
      }
      // Only verified-downloadable entry types resolve a file URL. Pages,
      // folders, and spaces never carry a downloadable file id.
      if (typeof entry.entry_type !== 'string' || !DOWNLOADABLE_ENTRY_TYPES.has(entry.entry_type)) {
        return rejected(this.failure('mcp-error', new Error(
          `entry ${request.entryId} (${entry.entry_type ?? 'unknown'}) is not downloadable`,
        )))
      }
      // The underlying file id is the entry's `target_id`; the entry id itself
      // is NOT the file id, so never fall back to it.
      const fileId = typeof entry.target_id === 'string' && entry.target_id.length > 0
        ? entry.target_id
        : undefined
      if (fileId === undefined) {
        return rejected(this.failure('mcp-error', new Error(`entry ${request.entryId} has no target_id`)))
      }
      const file = await this.callMcp<{ url?: unknown }>('file_download_file', { file_id: fileId })
      const url = this.parseDownloadUrl(file)
      if (url === undefined) {
        return rejected(this.failure('mcp-error', new Error('file_download_file returned no usable url')))
      }
      return success({
        url,
        fileName: typeof entry.name === 'string' && entry.name.length > 0 ? entry.name : '(未命名文件)',
      })
    } catch (error) {
      return rejected(this.failure('mcp-error', error))
    }
  }

  /**
   * Resolve the download URL from a `file_download_file` payload using the
   * verified contract: the signed URL lives in `url`, is HTTPS, and is hosted
   * on the confirmed LeXiang asset CDN (`*.lexiang-asset.com`). Anything else
   * (wrong field, http, foreign host) is rejected rather than guessed.
   */
  private parseDownloadUrl(data: { url?: unknown }): string | undefined {
    const value = typeof data.url === 'string' ? data.url.trim() : undefined
    if (value === undefined || value.length === 0) return undefined
    // The confirmed asset host is file.lexiang-asset.com; require https and the
    // canonical `*.lexiang-asset.com` suffix, never a bare relative or http URL.
    if (!/^https:\/\/(?:[a-z0-9-]+\.)*lexiang-asset\.com\//ui.test(value)) return undefined
    return value
  }

  /**
   * Resolve the connection identity, reusing a short-lived cache so root
   * browsing does not repeat the whoami call on every drawer open.
   * @returns the projected identity, or null when unavailable.
   */
  private async resolveIdentity(): Promise<LexiangWhoamiValue | null> {
    const cached = this.identityCache
    if (cached !== null && Date.now() - cached.at < IDENTITY_TTL_MS) {
      return cached.value
    }
    const data = await this.callMcp<{
      staff?: { display_name?: string }
      company?: {
        name?: string
        corp_name?: string
        company_domain?: string
        code?: string
      }
      personal_space?: { id?: string; name?: string; root_entry_id?: string }
    }>('whoami', {})
    const company = data.company ?? {}
    const personal = data.personal_space
    const value: LexiangWhoamiValue = {
      companyName: company.corp_name ?? company.name ?? '乐享',
      companyDomain: company.company_domain ?? 'https://lexiangla.com',
      companyCode: company.code ?? '',
      ...(personal?.id !== undefined ? { personalSpaceId: personal.id } : {}),
      ...(personal?.name !== undefined ? { personalSpaceName: personal.name } : {}),
      ...(personal?.root_entry_id !== undefined
        ? { personalSpaceRootEntryId: personal.root_entry_id }
        : {}),
      ...(data.staff?.display_name !== undefined
        ? { displayName: data.staff.display_name }
        : {}),
    }
    this.identityCache = { at: Date.now(), value }
    return value
  }

  /**
   * Derive a viewable lexiangla link for a search hit when possible. Only page
   * entries produce a `/pages/<id>` link; file/video/attachment hits stay
   * link-less so the drawer routes them to download — the same rule as the
   * browse tree, keeping file behavior consistent across search and browse.
   */
  private hitLink(targetType: string | undefined, id: string, _teamId: string | undefined): string | undefined {
    if (typeof id !== 'string' || id.length === 0) return undefined
    if (targetType === 'kb_page') return `/pages/${id}`
    return undefined
  }

  /** Normalize a thrown MCP failure into the typed failure vocabulary. */
  private failure<C extends LexiangFailureCode>(
    code: C,
    error: unknown,
  ): { code: C; message: string } {
    const message = error instanceof Error ? error.message : String(error)
    return { code, message }
  }

  /**
   * Call a directly registered MCP tool, or dispatch a discovery-only tool
   * through Lexiang's `call_tool` entry, and project the
   * canonical envelope (`{code, message, data}`) into the caller's type.
   * Structured content wins when the server supplies it; otherwise the first
   * text block's JSON payload is parsed. Non-zero envelopes throw.
   * @param rawName - the MCP tool name without the `mcp__lexiang__` prefix.
   * @param args - snake_case MCP arguments.
   * @returns the envelope `data` projection.
   */
  private async callMcp<T>(rawName: string, args: Record<string, unknown>): Promise<T> {
    const directName = `mcp__lexiang__${rawName}`
    const useDispatcher = this.ctx.tools.get(directName) === undefined
      && this.ctx.tools.get('mcp__lexiang__call_tool') !== undefined
    const result = await this.ctx.tools.execute({
      callId: ToolCallId(randomUUID()),
      name: useDispatcher ? 'mcp__lexiang__call_tool' : directName,
      arguments: useDispatcher ? { tool_name: rawName, arguments: args } : args,
      signal: AbortSignal.timeout(MCP_CALL_TIMEOUT_MS),
    })
    if (result.isError) {
      const text = result.content
        .map(block => block.type === 'text' ? block.text : `[${block.type}]`)
        .join('\n')
      throw new Error(text.length > 0 ? text : 'lexiang mcp call failed')
    }
    const body = result.value as unknown as McpBody | undefined
    // MCP servers may supply `structuredContent` as either the full canonical
    // envelope ({code, message, data}) or the bare payload. Detect the
    // envelope shape by its `code` key and otherwise return the payload as-is.
    if (body !== undefined && body.structuredContent !== undefined) {
      const structured = body.structuredContent as unknown
      if (typeof structured === 'object' && structured !== null
        && 'code' in structured && 'data' in structured) {
        return this.projectEnvelope(structured) as T
      }
      return structured as T
    }
    const textBlock = body?.content?.find(block =>
      typeof block === 'object' && block !== null && 'type' in block && block.type === 'text')
    const text = typeof textBlock === 'object' && textBlock !== null && 'text' in textBlock
      && typeof textBlock.text === 'string'
      ? textBlock.text
      : undefined
    if (text === undefined || text.length === 0) {
      throw new Error(`lexiang mcp "${rawName}" returned no text content`)
    }
    return this.projectEnvelope(JSON.parse(text) as unknown) as T
  }

  /**
   * Drain a paginated MCP listing under a safety cap. The MCP bridge's own
   * timeout bounds each page; the page/item caps guard against a malicious or
   * looping `page_token`. A non-array list field is treated as empty.
   * @param rawName - MCP tool name without the `mcp__lexiang__` prefix.
   * @param args - snake_case MCP arguments (no `page_token`; added here).
   * @param listField - the envelope data field holding the item array.
   * @param tokenField - the envelope data field holding the next-page token.
   * @returns aggregated items plus whether the cap truncated the source.
   */
  private async listAll(
    rawName: string,
    args: Record<string, unknown>,
    listField: string,
    tokenField: string,
  ): Promise<{ items: unknown[]; truncated: boolean }> {
    const items: unknown[] = []
    let pageToken: string | undefined
    let pages = 0
    let truncated = false
    for (;;) {
      const callArgs = pageToken === undefined
        ? { ...args, limit: LIST_PAGE_SIZE }
        : { ...args, limit: LIST_PAGE_SIZE, page_token: pageToken }
      const data = await this.callMcp<Record<string, unknown>>(rawName, callArgs)
      const list = data[listField]
      const pageItems = Array.isArray(list) ? list : []
      for (const item of pageItems) items.push(item)
      const next = data[tokenField]
      pageToken = typeof next === 'string' && next.length > 0 ? next : undefined
      pages += 1
      // An empty page means the source ended: Lexiang keeps returning a
      // constant token past the end, so a missing/empty list is the real
      // termination signal — never report truncation for it.
      if (pageItems.length === 0) {
        truncated = false
        break
      }
      if (pages >= MAX_LIST_PAGES || items.length >= MAX_LIST_ITEMS) {
        truncated = true
        break
      }
      if (pageToken === undefined) break
    }
    return { items, truncated }
  }

  /** Validate the canonical envelope and return its `data` payload. */
  private projectEnvelope(envelope: unknown): unknown {
    if (envelope === null || typeof envelope !== 'object') {
      throw new Error('lexiang mcp returned a non-object envelope')
    }
    const candidate = envelope as LexiangEnvelope
    if (candidate.code !== undefined && candidate.code !== 0) {
      throw new Error(`lexiang mcp error ${candidate.code}: ${candidate.message ?? 'unknown'}`)
    }
    if (candidate.data === undefined) {
      throw new Error('lexiang mcp envelope is missing "data"')
    }
    return candidate.data
  }
}

export default LexiangService
