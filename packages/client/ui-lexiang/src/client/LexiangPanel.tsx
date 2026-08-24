/**
 * Lexiang drawer: a right-hand overlay with search and a lazily expanded
 * team → space → entry tree. Leaf rows open an action bar with "open link"
 * and "ask the agent to read" actions.
 * @module @deepseek-ai/dsh-client-ui-lexiang/client
 */

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { LexiangNode, LexiangSearchHit } from '@deepseek-ai/dsh-lexiang-service/types'
import type { LexiangTreeView } from './controller.ts'
import type { LexiangKey } from './locales.ts'
import type { AskAgentResult, LexiangPanelProps, OpenLinkResult } from './slots.ts'
import css from './LexiangPanel.module.css'

const KIND_ICON: Record<string, string> = {
  team: '🏢',
  space: '📚',
  folder: '📁',
  page: '📄',
  file: '📎',
  unknown: '📄',
}

/** Search results are leaf-like: no browse scope, page link when derivable. */
function hitNode(hit: LexiangSearchHit): LexiangNode {
  return {
    id: hit.id,
    name: hit.name,
    kind: hit.type === 'page' ? 'page' : 'file',
    hasChildren: false,
    ...(hit.link !== undefined ? { link: hit.link } : {}),
  }
}

/** Map an askAgent failure code onto its locale key. */
function agentNoticeKey(code: string): LexiangKey {
  switch (code) {
    case 'no-session': return 'agent.noSession'
    case 'invalid-link': return 'agent.invalidLink'
    case 'rejected': return 'agent.rejected'
    default: return 'agent.failed'
  }
}

/** The drawer panel body. */
export function LexiangPanel({ close, openLink, askAgent, controller, t }: LexiangPanelProps): React.JSX.Element {
  const view = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)
  const [keyword, setKeyword] = useState('')
  const [selected, setSelected] = useState<LexiangNode | null>(null)
  const [agentNotice, setAgentNotice] = useState<{ ok: boolean; code: string } | null>(null)
  const [download, setDownload] = useState<{
    status: 'idle' | 'loading' | 'error'
    message?: string
  }>({ status: 'idle' })

  // Seed identity and the team roots once.
  useEffect(() => {
    void controller.ensureIdentity()
    void controller.ensureRoots()
  }, [controller])

  // Escape closes the drawer.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [close])

  // Debounced keyword search.
  useEffect(() => {
    const handle = setTimeout(() => { void controller.search(keyword) }, 250)
    return () => { clearTimeout(handle) }
  }, [keyword, controller])

  const handleRowClick = async (node: LexiangNode): Promise<void> => {
    setAgentNotice(null)
    if (node.browse !== undefined) {
      await controller.toggle(node)
      setSelected(null)
    } else {
      setSelected(node)
    }
  }

  /** Keyboard activation for interactive rows (Enter/Space). */
  const onRowKeyDown = (node: LexiangNode) => (event: React.KeyboardEvent): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      void handleRowClick(node)
    }
  }

  const handleAskAgent = async (): Promise<void> => {
    if (selected === null) return
    setAgentNotice(null)
    // Final guard: askAgent never throws by contract, but a caller-side
    // surprise must surface as a failure rather than an unhandled rejection.
    let result: AskAgentResult
    try {
      result = await askAgent(selected)
    } catch {
      result = { ok: false, code: 'transport-error' }
    }
    setAgentNotice(result.ok
      ? { ok: true, code: 'sent' }
      : { ok: false, code: result.code })
  }

  /** Open a page, or trigger a file/HTML download directly. */
  const handleOpenLink = async (): Promise<void> => {
    if (selected === null) return
    // Guard against repeat clicks while a download URL is being resolved.
    if (download.status === 'loading') return
    setDownload({ status: 'loading' })
    let result: OpenLinkResult
    try {
      result = await openLink(selected)
    } catch {
      result = { outcome: 'download-error', message: '打开失败，请重试' }
    }
    if (result.outcome === 'opened' || result.outcome === 'download-started') {
      setDownload({ status: 'idle' })
      return
    }
    setDownload({ status: 'error', message: result.message })
  }

  const search = view.search
  const searchMode = search !== null && search.keyword.length > 0

  return (
    <>
      <div className={css.overlay} onClick={close} />
      <aside className={css.drawer} role="dialog" aria-modal="true" aria-label={t('panel.title')}>
        <header className={css.header}>
          <span className={css.title}>
            <span className={css.badge}>乐</span>
            <span>{t('panel.title')}</span>
          </span>
          <button className={css.close} onClick={close} aria-label={t('panel.close')}>✕</button>
        </header>

        <div className={css.search}>
          <input
            value={keyword}
            onChange={(event) => { setKeyword(event.target.value) }}
            placeholder={t('search.placeholder')}
            aria-label={t('search.placeholder')}
          />
        </div>

        <div className={css.body}>
          {view.error !== null ? (
            <div className={css.statusRow}>
              <span>{view.error}</span>
              <button className={css.retry} onClick={() => { void controller.ensureRoots() }}>
                {t('tree.retry')}
              </button>
            </div>
          ) : searchMode ? (
            search.status === 'loading'
              ? <div className={css.statusRow}><span className={css.spinner} />{t('tree.loading')}</div>
              : search.status === 'error'
                ? (
                  <div className={css.statusRow}>
                    <span>{search.error}</span>
                    <button className={css.retry} onClick={() => { void controller.search(keyword) }}>
                      {t('tree.retry')}
                    </button>
                  </div>
                )
                : search.hits.length === 0
                  ? <div className={css.statusRow}><span>{t('search.empty')}</span></div>
                  : (
                    <>
                      {search.hits.map(hit => (
                        <div
                          key={hit.id + hit.name}
                          className={css.hit}
                          role="button"
                          tabIndex={0}
                          onClick={() => { void handleRowClick(hitNode(hit)) }}
                          onKeyDown={onRowKeyDown(hitNode(hit))}
                        >
                          <span className={css.icon}>📄</span>
                          <span className={css.label}>{hit.name}</span>
                        </div>
                      ))}
                      {search.truncated && (
                        <div className={css.treeHint}>{t('tree.truncated')}</div>
                      )}
                    </>
                  )
          ) : view.roots.length === 0 && view.loading ? (
            <div className={css.statusRow}><span className={css.spinner} />{t('tree.loading')}</div>
          ) : (
            <>
              {view.roots.map(id => (
                <TreeNode
                  key={id}
                  id={id}
                  depth={0}
                  view={view}
                  selectedId={selected?.id}
                  onSelect={handleRowClick}
                  t={t}
                />
              ))}
              {view.rootsTruncated && (
                <div className={css.treeHint}>{t('tree.truncated')}</div>
              )}
              {view.roots.length === 0 && !view.loading && (
                <div className={css.statusRow}><span>{t('tree.empty')}</span></div>
              )}
            </>
          )}
        </div>

        {selected !== null && (
          <div className={css.actionbar}>
            <span className={css.actionbarLabel} title={selected.name}>{selected.name}</span>
            {agentNotice !== null && (
              <span style={{ color: agentNotice.ok ? '#2b6bff' : '#d4380d' }}>
                {agentNotice.ok ? t('agent.sent') : t(agentNoticeKey(agentNotice.code))}
              </span>
            )}
            <button className={css.action}
              disabled={(selected.kind !== 'file' && selected.link === undefined) || download.status === 'loading'}
              onClick={() => { void handleOpenLink() }}>
              {t('menu.open')}
            </button>
            <button className={(css.action ?? '') + ' ' + (css.primary ?? '')} onClick={() => { void handleAskAgent() }}>
              {t('menu.agent')}
            </button>
            {download.status === 'loading' && (
              <span className={css.statusRow}><span className={css.spinner} />{t('download.loading')}</span>
            )}
            {download.status === 'error' && (
              <span style={{ color: '#d4380d' }}>
                {download.message ?? t('download.failed')}{' '}
                <button className={css.action} onClick={() => { void handleOpenLink() }}>{t('tree.retry')}</button>
              </span>
            )}
          </div>
        )}

        <footer className={css.footer}>
          {view.identityError !== null ? (
            <>
              <span style={{ color: '#d4380d' }}>{view.identityError}</span>
              <button className={css.retry} onClick={() => { void controller.retryIdentity() }}>
                {t('tree.retry')}
              </button>
            </>
          ) : <span>{view.identity?.companyName ?? '乐享'}</span>}
          {view.identity?.displayName !== undefined && <span>{view.identity.displayName}</span>}
        </footer>
      </aside>
    </>
  )
}

interface TreeNodeProps {
  id: string
  depth: number
  view: LexiangTreeView
  selectedId: string | undefined
  onSelect: (node: LexiangNode) => Promise<void>
  t: (key: LexiangKey) => string
}

/** One tree row plus its expanded children. */
function TreeNode({ id, depth, view, selectedId, onSelect, t }: TreeNodeProps): React.JSX.Element | null {
  const record = view.nodes.get(id)
  if (record === undefined) return null
  const { node, expanded, children, status, error, truncated } = record
  const expandable = node.browse !== undefined
  const selected = node.id === selectedId
  const activate = (event: React.KeyboardEvent): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      void onSelect(node)
    }
  }
  return (
    <>
      <div
        className={(css.row ?? '') + (selected ? ' ' + (css.selected ?? '') : '')}
        style={{ paddingLeft: 8 + depth * 16 }}
        role={expandable ? 'treeitem' : 'button'}
        tabIndex={0}
        aria-expanded={expandable ? expanded : undefined}
        onClick={() => { void onSelect(node) }}
        onKeyDown={activate}
        title={node.name}
      >
        <span className={(css.caret ?? '') + (expanded ? ' ' + (css.open ?? '') : '')}>
          {expandable ? '▶' : ''}
        </span>
        <span className={css.icon}>{KIND_ICON[node.kind] ?? KIND_ICON.unknown}</span>
        <span className={css.label}>{node.name}</span>
        {status === 'loading' && <span className={css.spinner} />}
        {status === 'error' && (
          <span
            className={css.nodeError}
            role="img"
            aria-label={error ?? t('tree.error')}
            title={error ?? t('tree.error')}
          >
            ⚠️
          </span>
        )}
      </div>
      {expanded && children !== null && (
        <>
          {children.map(childKey => (
            <TreeNode
              key={childKey}
              id={childKey}
              depth={depth + 1}
              view={view}
              selectedId={selectedId}
              onSelect={onSelect}
              t={t}
            />
          ))}
          {truncated && (
            <div className={css.treeHint} style={{ paddingLeft: 8 + (depth + 1) * 16 }}>
              {t('tree.truncated')}
            </div>
          )}
        </>
      )}
    </>
  )
}

export default LexiangPanel
