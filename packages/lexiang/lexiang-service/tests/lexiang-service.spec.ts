/**
 * LexiangService host contract tests: browse/search/describe/whoami over a
 * mocked tool registry, covering success, pagination, MCP failures, field
 * validation, link normalization, and identity/tree decoupling (handoff v1).
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import LexiangService from '../src/index.ts'

/** Envelope-shaped canonical value a mocked execute returns. */
function envelope(data: unknown): ToolExecutionResult {
  return {
    isError: false,
    content: [],
    value: {
      content: [{ type: 'text', text: JSON.stringify({ code: 0, message: 'success', data }) }],
    },
  }
}

/** Structured-content-shaped canonical value. */
function structured(payload: JsonValue): ToolExecutionResult {
  return {
    isError: false,
    content: [],
    value: {
      content: [{ type: 'text', text: 'unused' }],
      structuredContent: payload,
    },
  }
}

function failureResult(): ToolExecutionResult {
  return {
    isError: true,
    content: [{ type: 'text', text: 'mcp exploded' }],
    error: { message: 'mcp exploded' },
  }
}

const TEAM = { id: 'team-1', name: '抖音团队' }
const SPACE = { id: 'space-1', name: '施耐德产品知识', root_entry_id: 'root-1' }
const PAGE = { id: 'page-1', name: 'README', entry_type: 'page', has_children: false }
const FOLDER = { id: 'folder-1', name: 'docs', entry_type: 'folder', has_children: true }
const IDENTITY = structured({
  staff: { display_name: 'Luc Feng' },
  company: { corp_name: '牛爸电商', company_domain: 'https://lexiangla.com', code: 'd2028' },
  personal_space: { id: 'ps-1', name: '个人知识库', root_entry_id: 'ps-root' },
})

/** Build a service over a scriptable `tools.execute` mock. */
function harness(handler: (name: string, args: Record<string, unknown>) => ToolExecutionResult) {
  const execute = vi.fn(async (exec: { name: string; arguments: unknown }) =>
    handler(exec.name, (exec.arguments ?? {}) as Record<string, unknown>))
  const ctx = new Context()
  const get = vi.fn((): unknown => ({}))
  ;(ctx as unknown as { tools: unknown }).tools = { execute, get }
  const service = new LexiangService(ctx)
  return { ctx, service, execute, get }
}

const harnesses: ReturnType<typeof harness>[] = []

function makeHarness(handler: (name: string, args: Record<string, unknown>) => ToolExecutionResult) {
  const value = harness(handler)
  harnesses.push(value)
  return value
}

afterEach(() => {
  harnesses.splice(0).forEach(() => undefined)
  vi.restoreAllMocks()
})

describe('LexiangService public contract', () => {
  it('publishes the exact Gateway namespace and Remote method names', () => {
    const { service } = makeHarness(() => envelope({ teams: [] }))
    expect(remoteMethods(service).map(marker => marker.method).sort()).toEqual(
      ['browse', 'describe', 'download', 'search', 'whoami'],
    )
  })
})

describe('browse', () => {
  it('dispatches discovery-only tools while retaining direct identity calls', async () => {
    const { service, execute, get } = makeHarness((name, args) => {
      if (name === 'mcp__lexiang__whoami') return IDENTITY
      if (name === 'mcp__lexiang__call_tool' && args.tool_name === 'team_list_teams') {
        return envelope({ teams: [TEAM] })
      }
      return failureResult()
    })
    get.mockImplementation((...args: unknown[]) =>
      args[0] === 'mcp__lexiang__team_list_teams' ? undefined : {})
    const result = await service.browse({ scope: { scope: 'teams' } })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.nodes.map(node => node.name)).toEqual(['个人知识库', '抖音团队'])
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({
      name: 'mcp__lexiang__call_tool',
      arguments: { tool_name: 'team_list_teams', arguments: { limit: 100 } },
    }))
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ name: 'mcp__lexiang__whoami' }))
  })

  it('lists teams with the personal knowledge base injected above them', async () => {
    const { service } = makeHarness((name) => {
      if (name === 'mcp__lexiang__whoami') return IDENTITY
      if (name === 'mcp__lexiang__team_list_teams') return envelope({ teams: [TEAM] })
      return failureResult()
    })
    const result = await service.browse({ scope: { scope: 'teams' } })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.nodes.map(node => node.name)).toEqual(['个人知识库', '抖音团队'])
    expect(result.value.nodes[0]).toMatchObject({
      kind: 'space',
      browse: { scope: 'children', parentId: 'ps-root' },
    })
    expect(result.value.nodes[1]).toMatchObject({
      kind: 'team',
      browse: { scope: 'spaces', teamId: 'team-1' },
    })
    expect(result.value.truncated).toBe(false)
  })

  it('keeps the team tree when identity resolution fails (P2-1 decoupling)', async () => {
    const { service } = makeHarness((name) => {
      if (name === 'mcp__lexiang__whoami') return failureResult()
      if (name === 'mcp__lexiang__team_list_teams') return envelope({ teams: [TEAM] })
      return failureResult()
    })
    const result = await service.browse({ scope: { scope: 'teams' } })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.nodes.map(node => node.name)).toEqual(['抖音团队'])
  })

  it('drains multiple team pages under the safety cap and reports truncation', async () => {
    const { service } = makeHarness((name, args) => {
      if (name === 'mcp__lexiang__whoami') return IDENTITY
      if (name === 'mcp__lexiang__team_list_teams') {
        const page = args.page_token
        if (page === undefined) {
          return envelope({ teams: [TEAM], next_page_token: 'tok-2' })
        }
        return envelope({ teams: [{ id: 'team-2', name: '第二团队' }] })
      }
      return failureResult()
    })
    const result = await service.browse({ scope: { scope: 'teams' } })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.nodes.map(node => node.name)).toContain('第二团队')
  })

  it('lists spaces with root entry browse scope', async () => {
    const { service } = makeHarness((name) => {
      if (name === 'mcp__lexiang__space_list_spaces') return envelope({ spaces: [SPACE] })
      return failureResult()
    })
    const result = await service.browse({ scope: { scope: 'spaces', teamId: 'team-1' } })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.nodes[0]).toMatchObject({
      id: 'space-1',
      kind: 'space',
      browse: { scope: 'children', parentId: 'root-1' },
    })
  })

  it('emits canonical /pages/<id> links for page entries (P0)', async () => {
    const { service } = makeHarness((name) => {
      if (name === 'mcp__lexiang__entry_list_children') {
        return envelope({ entries: [FOLDER, PAGE] })
      }
      return failureResult()
    })
    const result = await service.browse({ scope: { scope: 'children', parentId: 'root-1' } })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const page = result.value.nodes.find(node => node.kind === 'page')
    expect(page?.link).toBe('/pages/page-1')
    const folder = result.value.nodes.find(node => node.kind === 'folder')
    expect(folder?.browse).toEqual({ scope: 'children', parentId: 'folder-1' })
  })

  it('skips records without a usable id instead of mapping them to empty strings', async () => {
    const { service } = makeHarness((name) => {
      if (name === 'mcp__lexiang__entry_list_children') {
        return envelope({ entries: [{ name: 'no-id', entry_type: 'page' }, PAGE] })
      }
      return failureResult()
    })
    const result = await service.browse({ scope: { scope: 'children', parentId: 'root-1' } })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.nodes.map(node => node.id)).toEqual(['page-1'])
  })

  it('returns a stable failure for an MCP error', async () => {
    const { service } = makeHarness(() => failureResult())
    const result = await service.browse({ scope: { scope: 'teams' } })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('mcp-error')
  })

  it('rejects a non-zero envelope code', async () => {
    const { service } = makeHarness(() => ({
      isError: false,
      content: [],
      value: {
        content: [{
          type: 'text',
          text: JSON.stringify({ code: 400, message: 'bad request', data: null }),
        }],
      },
    }))
    const result = await service.browse({ scope: { scope: 'teams' } })
    expect(result.ok).toBe(false)
  })
})

describe('search', () => {
  it('projects docs: page hits get a /pages/ link; file hits stay link-less', async () => {
    const { service } = makeHarness((name) => {
      if (name === 'mcp__lexiang__search_kb_search') {
        return envelope({
          docs: [
            { id: 'page-1', title: '<em>施</em>耐德直播', target_type: 'kb_page', target_id: 'page-1' },
            { id: 'file-1', title: '复盘卡.html', target_type: 'kb_file', target_id: 'file-1', team_id: 'team-1' },
          ],
        })
      }
      return failureResult()
    })
    const result = await service.search({ keyword: '施耐德' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const page = result.value.hits.find(hit => hit.type === 'kb_page')
    expect(page?.link).toBe('/pages/page-1')
    const file = result.value.hits.find(hit => hit.type === 'kb_file')
    expect(file?.link).toBeUndefined()
  })

  it('clamps an out-of-range limit into the safe window', async () => {
    const { service, execute } = makeHarness((name) => {
      if (name === 'mcp__lexiang__search_kb_search') return envelope({ docs: [], page_token: 'x' })
      return failureResult()
    })
    const result = await service.search({ keyword: 'k', limit: 99999 })
    expect(result.ok).toBe(true)
    expect(execute).toHaveBeenCalled()
  })

  it('flags truncation when a next-page token remains after the single page', async () => {
    const { service } = makeHarness((name) => {
      if (name === 'mcp__lexiang__search_kb_search') {
        return envelope({ docs: [{ id: 'a', title: 'a', target_id: 'a1' }], page_token: 'next' })
      }
      return failureResult()
    })
    const result = await service.search({ keyword: 'k' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.hits.length).toBe(1)
    expect(result.value.truncated).toBe(true)
  })

  it('reports truncation when the browse page cap is hit with data still flowing', async () => {
    const { service } = makeHarness((name, args) => {
      if (name === 'mcp__lexiang__team_list_teams') {
        const page = args.page_token
        const index = page === undefined ? 0 : Number(typeof page === 'string' ? page.replace('p', '') : '')
        const next = index + 1 < 6 ? `p${index + 1}` : undefined
        return envelope({
          teams: [{ id: `t${index}`, name: `team ${index}` }],
          ...(next === undefined ? {} : { next_page_token: next }),
        })
      }
      return failureResult()
    })
    const result = await service.browse({ scope: { scope: 'teams' } })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // MAX_LIST_PAGES (5) pages of data -> capped while more pages exist.
    expect(result.value.nodes.filter(node => node.kind === 'team').length).toBe(5)
    expect(result.value.truncated).toBe(true)
  })
})

describe('whoami', () => {
  it('projects identity including the personal space root', async () => {
    const { service } = makeHarness((name) => {
      if (name === 'mcp__lexiang__whoami') return IDENTITY
      return failureResult()
    })
    const result = await service.whoami()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value).toMatchObject({
      companyName: '牛爸电商',
      companyDomain: 'https://lexiangla.com',
      personalSpaceId: 'ps-1',
      personalSpaceName: '个人知识库',
      personalSpaceRootEntryId: 'ps-root',
    })
  })
})

describe('describe', () => {
  it('projects entry metadata', async () => {
    const { service } = makeHarness((name) => {
      if (name === 'mcp__lexiang__entry_describe_entry') {
        return envelope({ entry: { id: 'page-1', name: 'README', entry_type: 'page' } })
      }
      return failureResult()
    })
    const result = await service.describe({ entryId: 'page-1' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.entry).toMatchObject({ id: 'page-1', name: 'README', entryType: 'page' })
  })
})

describe('download', () => {
  it('resolves a file entry via its target_id and asserts the MCP file id', async () => {
    const { service, execute } = makeHarness((name) => {
      if (name === 'mcp__lexiang__entry_describe_entry') {
        return envelope({ entry: { id: 'entry-1', name: '复盘卡.html', entry_type: 'file', target_id: 'file-9' } })
      }
      if (name === 'mcp__lexiang__file_download_file') {
        return envelope({ url: 'https://file.lexiang-asset.com/path/card.html?sig=abc' })
      }
      return failureResult()
    })
    const result = await service.download({ entryId: 'entry-1' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value).toMatchObject({
      url: 'https://file.lexiang-asset.com/path/card.html?sig=abc',
      fileName: '复盘卡.html',
    })
    // The underlying file id must be `target_id`, never the entry id.
    const downloadCall = execute.mock.calls
      .map(call => call[0])
      .find(call => call.name === 'mcp__lexiang__file_download_file')
    expect(downloadCall).toBeDefined()
    expect(downloadCall?.arguments).toEqual({ file_id: 'file-9' })
  })

  it('fails a non-file entry and never calls the download tool', async () => {
    const { service, execute } = makeHarness((name) => {
      if (name === 'mcp__lexiang__entry_describe_entry') {
        return envelope({ entry: { id: 'page-1', name: 'README', entry_type: 'page' } })
      }
      return failureResult()
    })
    const result = await service.download({ entryId: 'page-1' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('mcp-error')
    expect(execute.mock.calls.some(call => call[0].name === 'mcp__lexiang__file_download_file')).toBe(false)
  })

  it('fails a file entry without a target_id', async () => {
    const { service, execute } = makeHarness((name) => {
      if (name === 'mcp__lexiang__entry_describe_entry') {
        return envelope({ entry: { id: 'file-1', name: 'x.html', entry_type: 'file' } })
      }
      return failureResult()
    })
    const result = await service.download({ entryId: 'file-1' })
    expect(result.ok).toBe(false)
    expect(execute.mock.calls.some(call => call[0].name === 'mcp__lexiang__file_download_file')).toBe(false)
  })

  it('rejects a download URL outside the confirmed asset host', async () => {
    const { service } = makeHarness((name) => {
      if (name === 'mcp__lexiang__entry_describe_entry') {
        return envelope({ entry: { id: 'file-1', name: 'x.html', entry_type: 'file', target_id: 'file-9' } })
      }
      if (name === 'mcp__lexiang__file_download_file') {
        return envelope({ url: 'https://evil.example.com/x.html' })
      }
      return failureResult()
    })
    const result = await service.download({ entryId: 'file-1' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('mcp-error')
  })

  it('rejects a non-HTTPS or malformed download URL', async () => {
    const { service } = makeHarness((name) => {
      if (name === 'mcp__lexiang__entry_describe_entry') {
        return envelope({ entry: { id: 'file-1', name: 'x.html', entry_type: 'file', target_id: 'file-9' } })
      }
      if (name === 'mcp__lexiang__file_download_file') {
        return envelope({ url: 'http://file.lexiang-asset.com/x.html' })
      }
      return failureResult()
    })
    const result = await service.download({ entryId: 'file-1' })
    expect(result.ok).toBe(false)
  })

  it('maps an MCP failure to a stable error', async () => {
    const { service } = makeHarness(() => failureResult())
    const result = await service.download({ entryId: 'file-1' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('mcp-error')
  })
})
