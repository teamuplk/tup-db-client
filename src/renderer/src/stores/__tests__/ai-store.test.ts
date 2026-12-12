import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useAiStore } from '../ai'

describe('AI Store', () => {
  type ProgressListener = (step: { label: string; detail: string }) => void
  const progressListeners: ProgressListener[] = []
  let unsubscribe: ReturnType<typeof vi.fn>

  const answer = {
    question: 'show me all users',
    sql: 'SELECT * FROM users LIMIT 200',
    explanation: 'Here they are.',
    steps: [],
    result: { columns: ['id'], rows: [{ id: 1 }], affectedRows: 0 },
    error: null
  }

  const mockApi = {
    ai: {
      getConfig: vi.fn(),
      setConfig: vi.fn(),
      testConfig: vi.fn(),
      ask: vi.fn(),
      cancel: vi.fn(),
      onProgress: vi.fn()
    }
  }

  beforeEach(() => {
    progressListeners.length = 0
    unsubscribe = vi.fn()

    mockApi.ai.getConfig.mockResolvedValue({ baseUrl: 'https://api.test/v1', model: 'test-model', hasApiKey: true })
    mockApi.ai.setConfig.mockResolvedValue({ baseUrl: 'https://api.test/v1', model: 'test-model', hasApiKey: true })
    mockApi.ai.ask.mockResolvedValue(answer)
    mockApi.ai.cancel.mockResolvedValue({ success: true })
    mockApi.ai.onProgress.mockImplementation((cb: ProgressListener) => {
      progressListeners.push(cb)
      return unsubscribe
    })

    const win = globalThis.window as any
    win.api = mockApi
    setActivePinia(createPinia())
    vi.clearAllMocks()
  })

  it('loads and exposes the saved configuration', async () => {
    const store = useAiStore()
    await store.loadConfig()

    expect(store.config.baseUrl).toBe('https://api.test/v1')
    expect(store.isConfigured).toBe(true)
  })

  it('stores the answer and the executed SQL', async () => {
    const store = useAiStore()
    store.question = 'show me all users'

    await store.ask('conn1', 'shop')

    expect(store.asking).toBe(false)
    expect(store.error).toBe('')
    expect(store.answer?.sql).toBe('SELECT * FROM users LIMIT 200')
    expect(store.answer?.result?.rows).toHaveLength(1)
    expect(store.lastSql).toBe('SELECT * FROM users LIMIT 200')
  })

  it('sends the connection and database with the question', async () => {
    const store = useAiStore()
    store.question = '  show me all users  '

    await store.ask('conn1', 'shop')

    expect(mockApi.ai.ask).toHaveBeenCalledWith({
      question: 'show me all users',
      connectionId: 'conn1',
      database: 'shop'
    })
  })

  it('does nothing without a question, a connection, or a database', async () => {
    const store = useAiStore()
    store.question = '   '

    await store.ask('conn1', 'shop')
    await store.ask('', 'shop')

    expect(mockApi.ai.ask).not.toHaveBeenCalled()
  })

  it('collects progress events while the request is in flight', async () => {
    const store = useAiStore()
    store.question = 'show me all users'

    mockApi.ai.ask.mockImplementation(async () => {
      for (const emit of progressListeners) {
        emit({ label: 'Inspecting schema', detail: 'shop' })
        emit({ label: 'Running query', detail: 'SELECT 1' })
      }
      return answer
    })

    await store.ask('conn1', 'shop')

    expect(store.steps.map(s => s.label)).toEqual(['Inspecting schema', 'Running query'])
  })

  it('ignores progress that arrives after the request settled', async () => {
    const store = useAiStore()
    store.question = 'show me all users'

    await store.ask('conn1', 'shop')

    // A late event from a finished request must not leak into a new question.
    for (const emit of progressListeners) {
      emit({ label: 'Late', detail: 'stale' })
    }

    expect(store.steps).toHaveLength(0)
  })

  it('surfaces a main process error without clearing the question', async () => {
    const store = useAiStore()
    store.question = 'show me all users'

    mockApi.ai.ask.mockResolvedValue({ ...answer, sql: '', result: null, error: 'The AI provider is rate limiting this key.' })

    await store.ask('conn1', 'shop')

    expect(store.error).toContain('rate limiting')
    expect(store.answer).toBeNull()
    expect(store.question).toBe('show me all users')
  })

  it('surfaces a thrown IPC error', async () => {
    const store = useAiStore()
    store.question = 'show me all users'

    mockApi.ai.ask.mockRejectedValue(new Error('channel closed'))

    await store.ask('conn1', 'shop')

    expect(store.error).toBe('channel closed')
    expect(store.asking).toBe(false)
  })

  it('ignores a second ask while one is already running', async () => {
    const store = useAiStore()
    store.question = 'show me all users'

    const pending: { release: () => void } = { release: () => {} }
    mockApi.ai.ask.mockImplementation(() => new Promise(resolve => {
      pending.release = () => resolve(answer)
    }))

    const first = store.ask('conn1', 'shop')
    await store.ask('conn1', 'shop')
    pending.release()
    await first

    expect(mockApi.ai.ask).toHaveBeenCalledTimes(1)
  })

  it('cancels an in-flight request', async () => {
    const store = useAiStore()
    store.question = 'show me all users'

    mockApi.ai.ask.mockImplementation(() => new Promise(resolve => {
      setTimeout(() => resolve({ ...answer, error: 'Cancelled.' }), 50)
    }))

    const pending = store.ask('conn1', 'shop')
    await store.cancel()
    await pending

    expect(mockApi.ai.cancel).toHaveBeenCalled()
    expect(store.asking).toBe(false)
    expect(store.error).toBe('Cancelled.')
  })

  it('resets everything on clear', async () => {
    const store = useAiStore()
    store.question = 'show me all users'
    await store.ask('conn1', 'shop')

    store.clear()

    expect(store.question).toBe('')
    expect(store.answer).toBeNull()
    expect(store.steps).toEqual([])
    expect(store.error).toBe('')
    expect(store.lastSql).toBe('')
  })

  describe('with a stale preload bridge', () => {
    // The preload script is attached to the window at creation and is not hot
    // reloaded, so a renderer hot reload can leave the window running a main
    // process that predates the AI namespace.
    beforeEach(() => {
      const win = globalThis.window as any
      win.api = { ...mockApi, ai: undefined }
      setActivePinia(createPinia())
    })

    it('does not throw on saveConfig and leaves the config untouched', async () => {
      const store = useAiStore()
      const result = await store.saveConfig({ baseUrl: 'https://api.test/v1' })

      expect(result).toEqual({ baseUrl: '', model: '', hasApiKey: false })
      expect(store.config.hasApiKey).toBe(false)
    })

    it('reports the missing bridge instead of throwing on testConfig', async () => {
      const store = useAiStore()
      const result = await store.testConfig({ baseUrl: 'https://api.test/v1' })

      expect(result).toEqual({ success: false, error: expect.stringContaining('restart the app') })
    })

    it('surfaces the message on ask and does not enter the asking state', async () => {
      const store = useAiStore()
      store.question = 'show me all users'

      await store.ask('conn1', 'shop')

      expect(store.error).toContain('restart the app')
      expect(store.asking).toBe(false)
    })

    it('tolerates loadConfig and cancel', async () => {
      const store = useAiStore()

      await expect(store.loadConfig()).resolves.toBeUndefined()
      await expect(store.cancel()).resolves.toBeUndefined()
    })
  })
})
