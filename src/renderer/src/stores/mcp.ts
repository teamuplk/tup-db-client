import { defineStore } from 'pinia'
import { ref } from 'vue'

export const useMcpStore = defineStore('mcp', () => {
  const isRunning = ref(false)
  const port = ref(3456)
  const token = ref('')
  const error = ref('')

  async function loadStatus() {
    const status = await window.api.mcp.status()
    isRunning.value = status.running
    if (status.port) port.value = status.port
    token.value = status.token || ''
  }

  async function start(serverPort?: number) {
    const result = await window.api.mcp.start(serverPort)
    if (result.success) {
      isRunning.value = true
      if (result.port) port.value = result.port
      if (result.token) token.value = result.token
      error.value = ''
    } else {
      error.value = result.error || 'Failed to start'
    }
    return result
  }

  async function stop() {
    const result = await window.api.mcp.stop()
    if (result.success) {
      isRunning.value = false
      token.value = ''
    }
    return result
  }

  return {
    isRunning,
    port,
    token,
    error,
    loadStatus,
    start,
    stop
  }
})