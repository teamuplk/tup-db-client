import { defineStore } from 'pinia'
import { ref } from 'vue'

export const useMcpStore = defineStore('mcp', () => {
  const isRunning = ref(false)
  const port = ref(3456)
  const error = ref('')

  async function loadStatus() {
    isRunning.value = await window.api.mcp.status()
  }

  async function start(serverPort?: number) {
    const result = await window.api.mcp.start(serverPort)
    if (result.success) {
      isRunning.value = true
      if (result.port) port.value = result.port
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
    }
    return result
  }

  return {
    isRunning,
    port,
    error,
    loadStatus,
    start,
    stop
  }
})