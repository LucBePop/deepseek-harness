// @vitest-environment jsdom
/**
 * ui-lexiang browser half on a real cordis Context with fake slots/remote/
 * sessions faces: the plugin registers the footer action, the drawer's
 * controller wires through the generated remote, and askAgent reports the
 * right success/failure branch for no-session / invalid-link / rejected /
 * accepted (handoff v1 P1-5).
 */
import { Context, Service } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { apply, inject } from '../src/client/index.ts'

afterEach(cleanup)

const sid = (k: string): SessionId => k as SessionId

/** Loose askAgent face used by the inject assertions. */
type AskAgentShape = (node: { id: string; name?: string; link?: string }) => Promise<{ ok: boolean; code?: string }>

function carried<T>(value: T) {
  return Promise.resolve({ ok: true as const, value })
}

/** Boot the plugin over fake faces; record every remote call. */
async function bench(overrides: {
  sessions?: unknown
  remote?: Record<string, unknown>
} = {}) {
  const ctx = new Context()
  const calls: { method: string; request: unknown }[] = []
  const remote = {
    browse: (request: unknown) => {
      calls.push({ method: 'browse', request })
      return carried({ ok: true as const, value: { nodes: [], truncated: false } })
    },
    search: (request: unknown) => {
      calls.push({ method: 'search', request })
      return carried({ ok: true as const, value: { hits: [], truncated: false } })
    },
    whoami: () => {
      calls.push({ method: 'whoami', request: undefined })
      return carried({
        ok: true as const,
        value: {
          companyName: '牛爸电商',
          companyDomain: 'https://lexiangla.com',
          companyCode: 'c',
        },
      })
    },
    describe: (request: unknown) => {
      calls.push({ method: 'describe', request })
      return carried({ ok: true as const, value: { entry: { id: 'p1', name: 'README', entryType: 'page' } } })
    },
    download: (request: unknown) => {
      calls.push({ method: 'download', request })
      return carried({ ok: true as const, value: { url: 'https://file.lexiang-asset.com/x.html?sig=1', fileName: 'x.html' } })
    },
    ...overrides.remote,
  }
  class RemoteService extends Service {
    constructor(serviceCtx: Context) {
      super(serviceCtx, 'remote')
    }
  }
  new RemoteService(ctx)
  ctx.provide('remote.lexiang', remote)
  const sessions = overrides.sessions ?? {
    list: { getSnapshot: () => ({ current: undefined }) },
    binding: () => undefined,
  }
  ctx.provide('sessions', sessions)
  await ctx.plugin(SlotRegistry).await()
  ctx.slots.register({
    name: 'root',
    children: { 'sidebar.footer.action': { kind: 'list', scope: 'root' } },
  } as never, (() => null) as never)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const fiber = ctx.plugin({ inject: [...inject], apply })
  return {
    ctx,
    fiber,
    calls,
    action: () => {
      const entry = ctx.slots.entries('sidebar.footer.action')[0]
      if (entry === undefined) return undefined
      return {
        id: entry.options.id,
        inject: entry.inject as unknown as (() => unknown) | undefined,
      }
    },
  }
}

describe('ui-lexiang browser plugin', () => {
  it('registers the footer action', async () => {
    const benchValue = await bench()
    const action = benchValue.action()
    expect(action?.id).toBe('lexiang')
    expect(typeof action?.inject).toBe('function')
  })

  it('exposes openLink/askAgent/controller through the inject face', async () => {
    const benchValue = await bench()
    const injected = benchValue.action()?.inject?.() as {
      openLink: unknown
      askAgent: unknown
      controller: unknown
    }
    expect(typeof injected.openLink).toBe('function')
    expect(typeof injected.askAgent).toBe('function')
    expect(injected.controller).toBeDefined()
  })

  it('askAgent reports no-session without a current session', async () => {
    const benchValue = await bench()
    const injected = benchValue.action()?.inject?.() as { askAgent: AskAgentShape }
    const result = await injected.askAgent({ id: 'p1', name: 'README' })
    expect(result).toEqual({ ok: false, code: 'no-session' })
    // describe must not have been called without a session.
    expect(benchValue.calls.some(call => call.method === 'describe')).toBe(false)
  })

  it('askAgent rejects an entry that fails describe (invalid-link)', async () => {
    const benchValue = await bench({
      sessions: {
        list: { getSnapshot: () => ({ current: sid('s1') }) },
        binding: () => ({ session: { prompt: vi.fn(async () => ({ ok: true, value: { accepted: true } })) } }),
      },
      remote: {
        describe: () => carried({ ok: false, error: { code: 'mcp-error', message: 'x' } }),
      },
    })
    const injected = benchValue.action()?.inject?.() as { askAgent: AskAgentShape }
    const result = await injected.askAgent({ id: 'bad', name: 'X' })
    expect(result).toEqual({ ok: false, code: 'invalid-link' })
  })

  it('askAgent maps a throwing describe to transport-error (no rejection)', async () => {
    const benchValue = await bench({
      sessions: {
        list: { getSnapshot: () => ({ current: sid('s1') }) },
        binding: () => ({ session: { prompt: vi.fn(async () => ({ ok: true, value: { accepted: true } })) } }),
      },
      remote: {
        describe: () => { throw new Error('net down') },
      },
    })
    const injected = benchValue.action()?.inject?.() as { askAgent: AskAgentShape }
    const result = await injected.askAgent({ id: 'p1', name: 'README', link: '/pages/p1' })
    expect(result).toEqual({ ok: false, code: 'transport-error' })
    // The prompt must never have been attempted after a describe throw.
    expect(benchValue.calls.some(call => call.method === 'search')).toBe(false)
  })

  it('askAgent reports success only after an accepted prompt', async () => {
    const prompt = vi.fn(async () => ({ ok: true as const, value: { accepted: true as const } }))
    const benchValue = await bench({
      sessions: {
        list: { getSnapshot: () => ({ current: sid('s1') }) },
        binding: () => ({ session: { prompt } }),
      },
    })
    const injected = benchValue.action()?.inject?.() as { askAgent: AskAgentShape }
    const result = await injected.askAgent({ id: 'p1', name: 'README', link: '/pages/p1' })
    expect(result).toEqual({ ok: true })
    expect(prompt).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ type: 'text' })]),
      'steer',
    )
  })

  it('askAgent reports rejected when the prompt is refused', async () => {
    const benchValue = await bench({
      sessions: {
        list: { getSnapshot: () => ({ current: sid('s1') }) },
        binding: () => ({ session: { prompt: vi.fn(async () => ({ ok: false as const, error: { code: 'rejected', message: 'no' } })) } }),
      },
    })
    const injected = benchValue.action()?.inject?.() as { askAgent: AskAgentShape }
    const result = await injected.askAgent({ id: 'p1', name: 'README', link: '/pages/p1' })
    expect(result).toEqual({ ok: false, code: 'rejected' })
  })

  it('askAgent maps a throwing prompt to transport-error', async () => {
    const benchValue = await bench({
      sessions: {
        list: { getSnapshot: () => ({ current: sid('s1') }) },
        binding: () => ({ session: { prompt: vi.fn(async () => { throw new Error('net down') }) } }),
      },
    })
    const injected = benchValue.action()?.inject?.() as { askAgent: AskAgentShape }
    const result = await injected.askAgent({ id: 'p1', name: 'README', link: '/pages/p1' })
    expect(result).toEqual({ ok: false, code: 'transport-error' })
  })

  it('openLink on a file triggers a download and reports download-started', async () => {
    const winOpen = vi.spyOn(window, 'open').mockImplementation(() => ({}) as unknown as Window)
    const benchValue = await bench()
    const injected = benchValue.action()?.inject?.() as { openLink: (node: unknown) => Promise<unknown> }
    const result = await injected.openLink({ id: 'file-1', name: '复盘卡.html', kind: 'file' })
    expect(result).toEqual({ outcome: 'download-started' })
    expect(winOpen).toHaveBeenCalledWith(
      'https://file.lexiang-asset.com/x.html?sig=1', '_blank', 'noopener,noreferrer',
    )
    expect(benchValue.calls.some(call => call.method === 'download')).toBe(true)
    winOpen.mockRestore()
  })

  it('openLink on a page opens the link and reports opened', async () => {
    const winOpen = vi.spyOn(window, 'open').mockImplementation(() => null)
    const benchValue = await bench()
    const injected = benchValue.action()?.inject?.() as { openLink: (node: unknown) => Promise<unknown> }
    const result = await injected.openLink({ id: 'p1', name: 'README', kind: 'page', link: '/pages/p1' })
    expect(result).toEqual({ outcome: 'opened' })
    expect(winOpen).toHaveBeenCalledWith(expect.stringContaining('/pages/p1'), '_blank', 'noopener,noreferrer')
    winOpen.mockRestore()
  })

  it('openLink maps a throwing download to download-error (retryable)', async () => {
    const benchValue = await bench({
      remote: { download: () => { throw new Error('net down') } },
    })
    const injected = benchValue.action()?.inject?.() as { openLink: (node: unknown) => Promise<unknown> }
    const result = await injected.openLink({ id: 'file-1', name: 'x', kind: 'file' })
    expect(result).toEqual({ outcome: 'download-error', message: '下载失败，请重试' })
  })
})
