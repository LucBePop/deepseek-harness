/**
 * Browser-local object layer over the lexiang Host Remote: lazy tree
 * expansion, keyword search, and connection identity. One instance backs the
 * drawer; reads go through the generated `lexiang` Remote.
 *
 * Robustness contract (handoff v1):
 * - every Remote read is try/catch/finally wrapped; a failure always restores
 *   loading state and publishes a stable, user-facing error (raw MCP text is
 *   never surfaced);
 * - searches and expansions are race-safe: a stale response can never
 *   overwrite a newer one (request sequence for search, loading gate for
 *   expansion), and disposal invalidates every in-flight write;
 * - node identity is typed (`team:`/`space:`/`entry:` prefixes) so ids from
 *   different levels cannot collide, and `rootsLoaded` is an explicit flag
 *   rather than an array-length guess;
 * - identity failure is decoupled from the tree: the drawer keeps browsing
 *   even when the header identity call fails.
 * @module @deepseek-ai/dsh-client-ui-lexiang/client/controller
 */

import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type {
  LexiangBrowseRequest,
  LexiangBrowseResult,
  LexiangNode,
  LexiangSearchHit,
  LexiangSearchRequest,
  LexiangSearchResult,
  LexiangWhoamiResult,
  LexiangWhoamiValue,
} from '@deepseek-ai/dsh-lexiang-service/types'

/** The three Remote calls the drawer needs. */
export interface LexiangRemote {
  browse: (request: LexiangBrowseRequest) => Promise<RemoteResult<LexiangBrowseResult>>
  search: (request: LexiangSearchRequest) => Promise<RemoteResult<LexiangSearchResult>>
  whoami: () => Promise<RemoteResult<LexiangWhoamiResult>>
}

/** Per-node loading state. */
export type LexiangNodeStatus = 'idle' | 'loading' | 'ready' | 'error'

/** One loaded node record: children resolve lazily on first expansion. */
export interface LexiangNodeRecord {
  readonly node: LexiangNode
  /** Typed keys of loaded children, or null until the first expansion settles. */
  readonly children: readonly string[] | null
  readonly status: LexiangNodeStatus
  readonly expanded: boolean
  readonly error: string | null
  /** True when the host hit its pagination cap for this node's children. */
  readonly truncated: boolean
}

/** Search view state. */
export interface LexiangSearchState {
  readonly keyword: string
  readonly hits: readonly LexiangSearchHit[]
  readonly status: 'idle' | 'loading' | 'ready' | 'error'
  readonly error: string | null
  /** True when the host hit its pagination cap for this keyword. */
  readonly truncated: boolean
}

/** Immutable tree view published to the drawer. */
export interface LexiangTreeView {
  /** Typed root keys in display order (personal space + teams). */
  readonly roots: readonly string[]
  /** Node records keyed by typed key. */
  readonly nodes: ReadonlyMap<string, LexiangNodeRecord>
  readonly search: LexiangSearchState | null
  readonly identity: LexiangWhoamiValue | null
  /** Header identity failure (decoupled from tree availability). */
  readonly identityError: string | null
  /** Whether any request is in flight (drives the loading affordance). */
  readonly loading: boolean
  /** Root-level failure (teams). */
  readonly error: string | null
  /** True when the host hit its pagination cap for the roots listing. */
  readonly rootsTruncated: boolean
}

/** Stable user-facing error copy: raw upstream text is never surfaced. */
function friendly(fallback: string): string {
  return fallback
}

const INITIAL_VIEW: LexiangTreeView = Object.freeze({
  roots: [],
  nodes: new Map(),
  search: null,
  identity: null,
  identityError: null,
  loading: false,
  error: null,
  rootsTruncated: false,
})

/** Typed node key: ids from different levels cannot collide. */
function typedKey(node: LexiangNode): string {
  switch (node.kind) {
    case 'team': return `team:${node.id}`
    case 'space': return `space:${node.id}`
    default: return `entry:${node.id}`
  }
}

/**
 * Lazy tree controller. Expansion is one-shot per node: the first expand
 * request loads children; later expands only toggle the open state. Search is
 * a separate mode — while a keyword is active the tree area renders hits.
 */
export class LexiangController implements HostObservable<LexiangTreeView> {
  private view = INITIAL_VIEW
  private readonly listeners = new Set<() => void>()
  private readonly nodes = new Map<string, LexiangNodeRecord>()
  private roots: readonly string[] = []
  private rootsLoaded = false
  private searchState: LexiangSearchState | null = null
  private identity: LexiangWhoamiValue | null = null
  private identityError: string | null = null
  private rootError: string | null = null
  private rootsTruncated = false
  private rootsRequesting = false
  private loadingCount = 0
  /** Latest search sequence: only the newest request may publish results. */
  private searchSeq = 0
  private disposed = false

  /**
   * @param remote - the generated `lexiang` Remote namespace.
   */
  constructor(private readonly remote: LexiangRemote) {}

  /** Return the cached immutable view. */
  getSnapshot = (): LexiangTreeView => this.view

  /** Subscribe to view replacement. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Drop subscribers, reset the view, and refuse further work on unload. */
  dispose(): void {
    this.disposed = true
    this.listeners.clear()
    this.view = INITIAL_VIEW
  }

  /** True once the controller has been disposed (async unload guard). */
  private isDisposed(): boolean {
    return this.disposed
  }

  /**
   * Fetch the connection identity once (panel header). Failures publish an
   * `identityError` without blocking tree browsing; a later retry clears the
   * error and re-attempts the request.
   */
  async ensureIdentity(): Promise<void> {
    if (this.identity !== null || this.isDisposed()) return
    try {
      const carried = await this.remote.whoami()
      if (this.isDisposed()) return
      if (!carried.ok) {
        this.identityError = friendly('身份信息获取失败')
        return
      }
      if (!carried.value.ok) {
        this.identityError = friendly('身份信息获取失败')
        return
      }
      this.identity = carried.value.value
    } catch {
      if (!this.isDisposed()) this.identityError = friendly('身份信息获取失败')
    } finally {
      if (!this.isDisposed()) this.publish()
    }
  }

  /**
   * Retry the identity request after a failure: clears the error state and
   * re-runs `ensureIdentity`.
   */
  async retryIdentity(): Promise<void> {
    if (this.isDisposed() || this.identity !== null) return
    this.identityError = null
    this.publish()
    await this.ensureIdentity()
  }

  /**
   * Load the team roots once (explicit loaded flag; empty lists stay loaded).
   * A previous failure does NOT block a retry, and an in-flight request
   * coalesces concurrent callers into one (no duplicate root loads).
   */
  async ensureRoots(): Promise<void> {
    if (this.rootsLoaded || this.rootsRequesting || this.isDisposed()) return
    this.rootsRequesting = true
    try {
      await this.loadChildren(undefined)
    } finally {
      this.rootsRequesting = false
    }
  }

  /**
   * Expand or collapse one node. The first expansion loads its children; a
   * node whose browse scope is absent (leaf) toggles nothing; a node already
   * loading ignores the click (no duplicate requests).
   * @param node - the node to toggle.
   */
  async toggle(node: LexiangNode): Promise<void> {
    if (node.browse === undefined) return
    const key = typedKey(node)
    const record = this.nodes.get(key)
    if (record === undefined || record.status === 'loading') return
    if (record.children === null && !record.expanded) {
      await this.loadChildren(node)
      return
    }
    this.nodes.set(key, { ...record, expanded: !record.expanded })
    this.publish()
  }

  /**
   * Run a keyword search; an empty keyword returns the tree mode. A request
   * sequence guarantees only the newest keyword's result is published — a
   * stale response (or one arriving after the input was cleared) is dropped.
   */
  async search(keyword: string): Promise<void> {
    const trimmed = keyword.trim()
    const seq = ++this.searchSeq
    if (trimmed.length === 0) {
      if (this.searchState !== null) {
        this.searchState = null
        this.publish()
      }
      return
    }
    this.searchState = { keyword: trimmed, hits: [], status: 'loading', error: null, truncated: false }
    this.publish()
    let hits: readonly LexiangSearchHit[] = []
    let error: string | null = null
    let truncated = false
    try {
      const carried = await this.remote.search({ keyword: trimmed, limit: 50 })
      if (this.isDisposed() || seq !== this.searchSeq) return
      if (carried.ok && carried.value.ok) {
        hits = carried.value.value.hits
        truncated = carried.value.value.truncated
      } else {
        error = friendly('搜索失败，请重试')
      }
    } catch {
      if (this.isDisposed() || seq !== this.searchSeq) return
      error = friendly('搜索失败，请重试')
    } finally {
      if (!this.isDisposed() && seq === this.searchSeq) {
        this.searchState = {
          keyword: trimmed,
          hits,
          status: error === null ? 'ready' : 'error',
          error,
          truncated,
        }
        this.publish()
      }
    }
  }

  /**
   * Load and store one level of children (roots when `node` is undefined).
   * Both success and failure paths restore the loading state; a failure keeps
   * the node retryable through `toggle`.
   */
  private async loadChildren(node: LexiangNode | undefined): Promise<void> {
    if (node === undefined) return this.loadRoots()
    return this.loadNodeChildren(node)
  }

  /** Load the team roots level. */
  private async loadRoots(): Promise<void> {
    this.rootError = null
    this.loadingCount += 1
    if (!this.disposed) this.publish()
    try {
      const carried = await this.remote.browse({ scope: { scope: 'teams' } })
      if (this.isDisposed()) return
      if (carried.ok && carried.value.ok) {
        const keys = carried.value.value.nodes.map(child => this.registerNode(child))
        this.roots = keys
        this.rootsLoaded = true
        this.rootsTruncated = carried.value.value.truncated
      } else {
        this.rootError = friendly('加载失败，请重试')
      }
    } catch {
      if (!this.isDisposed()) this.rootError = friendly('加载失败，请重试')
    } finally {
      this.loadingCount = Math.max(0, this.loadingCount - 1)
      if (!this.isDisposed()) this.publish()
    }
  }

  /** Load one expandable node's children. */
  private async loadNodeChildren(node: LexiangNode): Promise<void> {
    const key = typedKey(node)
    const record = this.nodes.get(key)
    if (record === undefined || record.status === 'loading') return
    const browse = node.browse
    if (browse === undefined) return
    this.nodes.set(key, { ...record, status: 'loading', error: null })
    if (!this.disposed) this.publish()
    try {
      const carried = await this.remote.browse({ scope: browse })
      if (this.isDisposed()) return
      if (carried.ok && carried.value.ok) {
        const keys = carried.value.value.nodes.map(child => this.registerNode(child))
        const current = this.nodes.get(key)
        if (current !== undefined) {
          this.nodes.set(key, {
            ...current,
            children: keys,
            status: 'ready',
            expanded: true,
            error: null,
            truncated: carried.value.value.truncated,
          })
        }
      } else {
        const current = this.nodes.get(key)
        if (current !== undefined) {
          this.nodes.set(key, { ...current, status: 'error', error: friendly('加载失败，请重试') })
        }
      }
    } catch {
      if (this.isDisposed()) return
      const current = this.nodes.get(key)
      if (current !== undefined) {
        this.nodes.set(key, { ...current, status: 'error', error: friendly('加载失败，请重试') })
      }
    } finally {
      if (!this.isDisposed()) this.publish()
    }
  }

  /** Register or refresh one node's metadata under its typed key. */
  private registerNode(node: LexiangNode): string {
    const key = typedKey(node)
    const existing = this.nodes.get(key)
    if (existing === undefined) {
      this.nodes.set(key, {
        node,
        children: null,
        status: 'idle',
        expanded: false,
        error: null,
        truncated: false,
      })
    } else {
      // Refresh metadata (name/kind/link) while preserving load state.
      this.nodes.set(key, { ...existing, node })
    }
    return key
  }

  /** Rebuild the frozen view and contain subscriber failures. */
  private publish(): void {
    if (this.disposed) return
    const search = this.searchState === null
      ? null
      : Object.freeze({
        ...this.searchState,
        hits: Object.freeze([...this.searchState.hits]),
      })
    this.view = Object.freeze({
      roots: Object.freeze([...this.roots]),
      nodes: new Map(this.nodes),
      search,
      identity: this.identity,
      identityError: this.identityError,
      loading: this.loadingCount > 0,
      error: this.rootError,
      rootsTruncated: this.rootsTruncated,
    })
    for (const listener of this.listeners) {
      try {
        listener()
      } catch (error) {
        console.error('[ui-lexiang] subscriber threw:', error)
      }
    }
  }
}
