/**
 * LexiangController robustness tests (handoff v1): exception safety, search
 * race protection, expansion dedup, retry, empty roots, and disposal.
 */

import { describe, expect, it, vi } from 'vitest'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {
  LexiangBrowseResult,
  LexiangNode,
  LexiangSearchHit,
  LexiangSearchResult,
  LexiangWhoamiResult,
} from '@deepseek-ai/dsh-lexiang-service/types'
import { LexiangController, type LexiangRemote } from '../src/client/controller.ts'

const NODE_TEAM: LexiangNode = { id: 'team-1', name: '抖音团队', kind: 'team', hasChildren: true, browse: { scope: 'spaces', teamId: 'team-1' } }
const NODE_PAGE: LexiangNode = { id: 'page-1', name: 'README', kind: 'page', hasChildren: false, link: '/pages/page-1' }

function okBrowse(nodes: LexiangNode[]): RemoteResult<LexiangBrowseResult> {
  return { ok: true, value: { ok: true, value: { nodes, truncated: false } } }
}

function failBrowse(message = 'boom'): RemoteResult<LexiangBrowseResult> {
  return { ok: true, value: { ok: false, error: { code: 'mcp-error', message } } }
}

function okSearch(hits: LexiangSearchHit[]): RemoteResult<LexiangSearchResult> {
  return { ok: true, value: { ok: true, value: { hits, truncated: false } } }
}

function failSearch(message = 'boom'): RemoteResult<LexiangSearchResult> {
  return { ok: true, value: { ok: false, error: { code: 'mcp-error', message } } }
}

function okWhoami(): RemoteResult<LexiangWhoamiResult> {
  return { ok: true, value: { ok: true, value: { companyName: '牛爸电商', companyDomain: 'https://lexiangla.com', companyCode: 'c' } } }
}

function failWhoami(message = 'boom'): RemoteResult<LexiangWhoamiResult> {
  return { ok: true, value: { ok: false, error: { code: 'mcp-error', message } } }
}

function makeRemote(overrides: Partial<LexiangRemote> = {}): LexiangRemote {
  return {
    browse: vi.fn(async () => okBrowse([NODE_TEAM])),
    search: vi.fn(async () => okSearch([{ id: 'h1', name: 'hit', type: 'page' }])),
    whoami: vi.fn(async () => okWhoami()),
    ...overrides,
  }
}

describe('identity', () => {
  it('publishes identity on success', async () => {
    const remote = makeRemote()
    const controller = new LexiangController(remote)
    await controller.ensureIdentity()
    expect(controller.getSnapshot().identity?.companyName).toBe('牛爸电商')
    expect(controller.getSnapshot().identityError).toBeNull()
  })

  it('publishes identityError on failure without blocking the tree', async () => {
    const remote = makeRemote({
      whoami: vi.fn(async () => failWhoami('secret detail')),
      browse: vi.fn(async () => okBrowse([NODE_TEAM])),
    })
    const controller = new LexiangController(remote)
    await controller.ensureIdentity()
    await controller.ensureRoots()
    const view = controller.getSnapshot()
    expect(view.identityError).not.toBeNull()
    expect(view.identityError).not.toContain('secret detail')
    expect(view.roots.length).toBe(1)
  })

  it('does not leak raw MCP text into identity errors', async () => {
    const remote = makeRemote({
      whoami: vi.fn(async (): Promise<RemoteResult<LexiangWhoamiResult>> =>
        ({ ok: false, error: new RemoteError('gateway/internal', 'ECONNRESET raw', {}) })),
    })
    const controller = new LexiangController(remote)
    await controller.ensureIdentity()
    expect(controller.getSnapshot().identityError).not.toContain('ECONNRESET')
  })
})

describe('roots', () => {
  it('loads roots once even for an empty list', async () => {
    const browse = vi.fn(async () => okBrowse([]))
    const controller = new LexiangController(makeRemote({ browse }))
    await controller.ensureRoots()
    await controller.ensureRoots()
    expect(browse).toHaveBeenCalledTimes(1)
    expect(controller.getSnapshot().roots).toEqual([])
  })

  it('restores loading state on failure and stays retryable', async () => {
    const browse = vi.fn(async () => failBrowse())
    const controller = new LexiangController(makeRemote({ browse }))
    await controller.ensureRoots()
    expect(controller.getSnapshot().loading).toBe(false)
    expect(controller.getSnapshot().error).not.toBeNull()
    // Retry succeeds after the remote recovers.
    browse.mockResolvedValueOnce(okBrowse([NODE_TEAM]))
    await controller.ensureRoots()
    expect(controller.getSnapshot().roots.length).toBe(1)
  })

  it('coalesces concurrent root loads into one request', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const browse = vi.fn(async () => { await gate; return okBrowse([NODE_TEAM]) })
    const controller = new LexiangController(makeRemote({ browse }))
    const first = controller.ensureRoots()
    const second = controller.ensureRoots()
    release()
    await Promise.all([first, second])
    expect(browse).toHaveBeenCalledTimes(1)
  })

  it('publishes rootsTruncated from the host cap flag', async () => {
    const browse = vi.fn(async () => ({
      ok: true as const,
      value: { ok: true as const, value: { nodes: [NODE_TEAM], truncated: true } },
    }))
    const controller = new LexiangController(makeRemote({ browse }))
    await controller.ensureRoots()
    expect(controller.getSnapshot().rootsTruncated).toBe(true)
  })
})

describe('identity retry', () => {
  it('retries a failed identity after clearing the error', async () => {
    const whoami = vi.fn(async () => failWhoami())
    const controller = new LexiangController(makeRemote({ whoami }))
    await controller.ensureIdentity()
    expect(controller.getSnapshot().identityError).not.toBeNull()
    whoami.mockResolvedValueOnce(okWhoami())
    await controller.retryIdentity()
    const view = controller.getSnapshot()
    expect(view.identityError).toBeNull()
    expect(view.identity?.companyName).toBe('牛爸电商')
  })
})

describe('expansion', () => {
  it('ignores clicks while a node is loading (no duplicate requests)', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let calls = 0
    const browse = vi.fn(async (request: { scope: { scope: string } }) => {
      calls += 1
      if (request.scope.scope === 'teams') return okBrowse([NODE_TEAM])
      await gate
      return okBrowse([NODE_PAGE])
    })
    const controller = new LexiangController(makeRemote({ browse }))
    await controller.ensureRoots()
    const first = controller.toggle(NODE_TEAM)
    const second = controller.toggle(NODE_TEAM)
    release()
    await Promise.all([first, second])
    expect(calls).toBe(2) // roots + one expansion, no duplicate
  })

  it('expands a node once and toggles after loading', async () => {
    const browse = vi.fn(async (request: { scope: { scope: string } }) =>
      request.scope.scope === 'teams' ? okBrowse([NODE_TEAM]) : okBrowse([NODE_PAGE]))
    const controller = new LexiangController(makeRemote({ browse }))
    await controller.ensureRoots()
    await controller.toggle(NODE_TEAM)
    expect(browse).toHaveBeenCalledTimes(2)
    const view = controller.getSnapshot()
    const record = view.nodes.get('team:team-1')
    expect(record?.expanded).toBe(true)
    expect(record?.children).toEqual(['entry:page-1'])
    // Collapse
    await controller.toggle(NODE_TEAM)
    expect(controller.getSnapshot().nodes.get('team:team-1')?.expanded).toBe(false)
    expect(browse).toHaveBeenCalledTimes(2)
  })

  it('reports a stable error on expansion failure and allows retry', async () => {
    const failOnce = vi.fn(async (request: { scope: { scope: string } }) =>
      request.scope.scope === 'teams'
        ? okBrowse([NODE_TEAM])
        : failBrowse('raw upstream text'))
    const controller = new LexiangController(makeRemote({ browse: failOnce }))
    await controller.ensureRoots()
    await controller.toggle(NODE_TEAM)
    const record = controller.getSnapshot().nodes.get('team:team-1')
    expect(record?.status).toBe('error')
    expect(record?.error).not.toContain('raw upstream')
    expect(record?.error).not.toBeNull()
    // Retry succeeds.
    failOnce.mockResolvedValueOnce(okBrowse([NODE_PAGE]))
    await controller.toggle(NODE_TEAM)
    expect(controller.getSnapshot().nodes.get('team:team-1')?.status).toBe('ready')
  })

  it('publishes node truncated from the host cap flag', async () => {
    const browse = vi.fn(async (request: { scope: { scope: string } }) =>
      request.scope.scope === 'teams'
        ? okBrowse([NODE_TEAM])
        : {
          ok: true as const,
          value: { ok: true as const, value: { nodes: [NODE_PAGE], truncated: true } },
        })
    const controller = new LexiangController(makeRemote({ browse }))
    await controller.ensureRoots()
    await controller.toggle(NODE_TEAM)
    expect(controller.getSnapshot().nodes.get('team:team-1')?.truncated).toBe(true)
  })
})

describe('search races', () => {
  it('only the newest keyword publishes results', async () => {
    let releaseA!: () => void
    const gateA = new Promise<void>((resolve) => { releaseA = resolve })
    let releaseB!: () => void
    const gateB = new Promise<void>((resolve) => { releaseB = resolve })
    const search = vi.fn(async (request: { keyword: string }) => {
      if (request.keyword === 'abc') { await gateA; return okSearch([{ id: 'a', name: 'abc hit', type: 'page' }]) }
      if (request.keyword === 'abcd') { await gateB; return okSearch([{ id: 'b', name: 'abcd hit', type: 'page' }]) }
      return okSearch([])
    })
    const controller = new LexiangController(makeRemote({ search }))
    const pA = controller.search('abc')
    const pB = controller.search('abcd')
    releaseB()
    await pB
    releaseA()
    await pA
    const view = controller.getSnapshot()
    expect(view.search?.keyword).toBe('abcd')
    expect(view.search?.hits.map(hit => hit.name)).toEqual(['abcd hit'])
  })

  it('clearing the keyword drops in-flight results', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const search = vi.fn(async () => { await gate; return okSearch([{ id: 'a', name: 'late hit', type: 'page' }]) })
    const controller = new LexiangController(makeRemote({ search }))
    const pending = controller.search('abc')
    void controller.search('')
    release()
    await pending
    expect(controller.getSnapshot().search).toBeNull()
  })

  it('search failure publishes a stable error and keeps the input usable', async () => {
    const search = vi.fn(async () => failSearch('raw mcp timeout'))
    const controller = new LexiangController(makeRemote({ search }))
    await controller.search('abc')
    const view = controller.getSnapshot()
    expect(view.search?.status).toBe('error')
    expect(view.search?.error).not.toContain('raw mcp timeout')
    // A retry works.
    search.mockResolvedValueOnce(okSearch([{ id: 'a', name: 'hit', type: 'page' }]))
    await controller.search('abc')
    expect(controller.getSnapshot().search?.status).toBe('ready')
  })

  it('a transport throw from search recovers to a stable error', async () => {
    const search = vi.fn(async () => { throw new Error('ECONNRESET') })
    const controller = new LexiangController(makeRemote({ search }))
    await controller.search('abc')
    const view = controller.getSnapshot()
    expect(view.search?.status).toBe('error')
    expect(view.search?.error).not.toContain('ECONNRESET')
  })

  it('publishes search truncated from the host cap flag', async () => {
    const search = vi.fn(async () => ({
      ok: true as const,
      value: { ok: true as const, value: { hits: [{ id: 'a', name: 'hit', type: 'page' }], truncated: true } },
    }))
    const controller = new LexiangController(makeRemote({ search }))
    await controller.search('abc')
    expect(controller.getSnapshot().search?.truncated).toBe(true)
  })
})

describe('disposal', () => {
  it('ignores in-flight completions after dispose', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const browse = vi.fn(async () => { await gate; return okBrowse([NODE_PAGE]) })
    const controller = new LexiangController(makeRemote({ browse }))
    const pending = controller.ensureRoots()
    controller.dispose()
    release()
    await pending
    const view = controller.getSnapshot()
    expect(view.roots).toEqual([])
    expect(view.loading).toBe(false)
  })
})
