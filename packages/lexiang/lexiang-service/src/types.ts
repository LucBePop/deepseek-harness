/**
 * Public request, value, and failure vocabulary for Lexiang browsing.
 * This module contains types only so generated Remote clients can consume it
 * without importing Host runtime code.
 * @module @deepseek-ai/dsh-lexiang-service/types
 */

/** The kind of one browsable Lexiang node. */
export type LexiangNodeKind = 'team' | 'space' | 'folder' | 'page' | 'file' | 'unknown'

/**
 * One node in the Lexiang tree. `browse` tells the client how to expand the
 * node: teams/children scopes map straight to MCP calls, and a space node
 * carries its resolved root entry id so the client never needs space internals.
 */
export interface LexiangNode {
  /** Stable identity: team id, space id, or entry id. */
  readonly id: string
  /** Display name. */
  readonly name: string
  readonly kind: LexiangNodeKind
  /** Whether this node may have children (spaces and folders always expand). */
  readonly hasChildren: boolean
  /**
   * Optional canonical relative link for pages/files: `/pages/<id>` for page
   * entries, `/teams/<teamId>/docs/<id>` for file/video search hits. Always
   * path-only — clients prefix their validated company domain.
   */
  readonly link?: string
  /** The browse scope to fetch this node's children with, when expandable. */
  readonly browse?: LexiangBrowseScope
}

/** Which MCP listing call populates a parent's children. */
export type LexiangBrowseScope =
  | { readonly scope: 'teams' }
  | { readonly scope: 'spaces'; readonly teamId: string }
  | { readonly scope: 'children'; readonly parentId: string }

/** Request for one level of the tree. */
export interface LexiangBrowseRequest {
  readonly scope: LexiangBrowseScope
}

/** A successful listing level. */
export interface LexiangBrowseValue {
  /** Children of the addressed parent, in display order. */
  readonly nodes: readonly LexiangNode[]
  /** True when the safe pagination cap was reached before the source ended. */
  readonly truncated: boolean
}

/** Failed listing with a stable business code. */
export interface LexiangBrowseFailure {
  readonly code: 'invalid-scope' | 'mcp-unavailable' | 'mcp-error'
  readonly message: string
}

/** Result returned by the `browse` operation. */
export type LexiangBrowseResult =
  | { readonly ok: true; readonly value: LexiangBrowseValue }
  | { readonly ok: false; readonly error: LexiangBrowseFailure }

/** Request for a keyword search across the knowledge base. */
export interface LexiangSearchRequest {
  /** Free-text keyword (title and body). */
  readonly keyword: string
  /** Result cap; omitted uses the deployment default (50). */
  readonly limit?: number
}

/** One search hit. */
export interface LexiangSearchHit {
  /** Entry id (for kb_page hits) or target id (for file/video hits). */
  readonly id: string
  readonly name: string
  /** Entry type as reported by the search API. */
  readonly type: string
  /** Owning knowledge base id when reported. */
  readonly spaceId?: string
  /** Owning team id when reported. */
  readonly teamId?: string
  /** Direct lexiangla link when derivable. */
  readonly link?: string
}

/** A successful search. */
export interface LexiangSearchValue {
  readonly hits: readonly LexiangSearchHit[]
  /** True when the safe pagination cap was reached before the source ended. */
  readonly truncated: boolean
}

/** Failed search with a stable business code. */
export interface LexiangSearchFailure {
  readonly code: 'mcp-unavailable' | 'mcp-error'
  readonly message: string
}

/** Result returned by the `search` operation. */
export type LexiangSearchResult =
  | { readonly ok: true; readonly value: LexiangSearchValue }
  | { readonly ok: false; readonly error: LexiangSearchFailure }

/** Request for one entry's metadata. */
export interface LexiangDescribeRequest {
  readonly entryId: string
}

/** Entry metadata projection. */
export interface LexiangEntryMeta {
  readonly id: string
  readonly name: string
  readonly entryType: string
  /** Owning knowledge base id when reported. */
  readonly spaceId?: string
  readonly parentId?: string
  /** File id (target_id) when the entry is a file/video/attachment. */
  readonly targetId?: string
}

/** A successful describe. */
export interface LexiangDescribeValue {
  readonly entry: LexiangEntryMeta
}

/** Failed describe with a stable business code. */
export interface LexiangDescribeFailure {
  readonly code: 'mcp-unavailable' | 'mcp-error'
  readonly message: string
}

/** Result returned by the `describe` operation. */
export type LexiangDescribeResult =
  | { readonly ok: true; readonly value: LexiangDescribeValue }
  | { readonly ok: false; readonly error: LexiangDescribeFailure }

/** Identity/connection summary shown at the panel header. */
export interface LexiangWhoamiValue {
  /** Company display name (e.g. 牛爸电商). */
  readonly companyName: string
  /** Company top-level domain (e.g. https://lexiangla.com). */
  readonly companyDomain: string
  /** Company code used to build share links. */
  readonly companyCode: string
  /** The current user's personal knowledge base id, when present. */
  readonly personalSpaceId?: string
  /** The personal knowledge base display name, when present. */
  readonly personalSpaceName?: string
  /** The personal knowledge base root entry id (expand target). */
  readonly personalSpaceRootEntryId?: string
  /** The current user's display name. */
  readonly displayName?: string
}

/** Failed whoami with a stable business code. */
export interface LexiangWhoamiFailure {
  readonly code: 'mcp-unavailable' | 'mcp-error'
  readonly message: string
}

/** Result returned by the `whoami` operation. */
export type LexiangWhoamiResult =
  | { readonly ok: true; readonly value: LexiangWhoamiValue }
  | { readonly ok: false; readonly error: LexiangWhoamiFailure }

/** Request to resolve one entry into a temporary download URL. */
export interface LexiangDownloadRequest {
  readonly entryId: string
}

/** A resolved temporary download URL for a file/HTML entry. */
export interface LexiangDownloadValue {
  /** Temporary (signed) HTTPS download URL for the file/HTML content. */
  readonly url: string
  /**
   * Display-only file name. The actual downloaded filename is determined by the
   * server's `Content-Disposition` on the signed URL; this value is for UI
   * display / future download implementations, never for asserting the filename.
   */
  readonly fileName: string
}

/** Failed download with a stable business code. */
export interface LexiangDownloadFailure {
  readonly code: 'mcp-unavailable' | 'mcp-error'
  readonly message: string
}

/** Result returned by the `download` operation. */
export type LexiangDownloadResult =
  | { readonly ok: true; readonly value: LexiangDownloadValue }
  | { readonly ok: false; readonly error: LexiangDownloadFailure }
