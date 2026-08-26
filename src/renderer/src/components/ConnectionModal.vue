<script setup lang="ts">
import { ref, watch } from 'vue'
import { useConnectionStore } from '../stores/connection'

const props = defineProps<{
  show: boolean
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
}>()

const connectionStore = useConnectionStore()

const form = ref({
  name: '',
  type: 'mysql' as 'mysql' | 'postgresql',
  host: 'localhost',
  port: 3306,
  user: 'root',
  password: '',
  database: '',
  schema: '',
  ssl: false
})

const defaultPorts = { mysql: 3306, postgresql: 5432 }

const testing = ref(false)
const testResult = ref<{ success: boolean; error?: string } | null>(null)
const saving = ref(false)
const saveError = ref('')

watch(() => props.show, (visible) => {
  if (visible) {
    form.value = { name: '', type: 'mysql', host: 'localhost', port: 3306, user: 'root', password: '', database: '', schema: '', ssl: false }
    testResult.value = null
    saveError.value = ''
  }
})

watch(() => form.value.type, (type) => {
  if (form.value.port === 3306 || form.value.port === 5432) {
    form.value.port = defaultPorts[type]
  }
})

const testConnection = async () => {
  testing.value = true
  testResult.value = null
  try {
    testResult.value = await connectionStore.testConnection({ ...form.value })
  } finally {
    testing.value = false
  }
}

const saveConnection = async () => {
  if (!form.value.name) return
  saving.value = true
  saveError.value = ''
  try {
    await connectionStore.saveConnection({ ...form.value })
    emit('update:show', false)
  } catch (error: any) {
    saveError.value = error?.message || 'Failed to save connection'
  } finally {
    saving.value = false
  }
}

const close = () => {
  emit('update:show', false)
}
</script>

<template>
  <div v-if="show" class="modal-overlay" @click.self="close">
    <div class="modal">
      <div class="modal-header">
        <h2>New Connection</h2>
        <button class="close-btn" @click="close">×</button>
      </div>
      <div class="modal-body">
        <div class="form-group">
          <label>Connection Name</label>
          <input v-model="form.name" type="text" placeholder="My Database" />
        </div>
        <div class="form-group">
          <label>Database Type</label>
          <select v-model="form.type" class="type-select">
            <option value="mysql">MySQL</option>
            <option value="postgresql">PostgreSQL</option>
          </select>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>Host</label>
            <input v-model="form.host" type="text" placeholder="localhost" />
          </div>
          <div class="form-group port">
            <label>Port</label>
            <input v-model.number="form.port" type="number" placeholder="3306" />
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>Username</label>
            <input v-model="form.user" type="text" placeholder="root" />
          </div>
          <div class="form-group">
            <label>Password</label>
            <input v-model="form.password" type="password" placeholder="••••••••" />
          </div>
        </div>
        <div class="form-group">
          <label>Default Database {{ form.type === 'postgresql' ? '' : '(optional)' }}</label>
          <input v-model="form.database" type="text" placeholder="database_name" />
        </div>
        <div v-if="form.type === 'postgresql'" class="form-group">
          <label>Schema (optional)</label>
          <input v-model="form.schema" type="text" placeholder="public" />
        </div>
        <div class="form-group checkbox">
          <input v-model="form.ssl" type="checkbox" id="ssl" />
          <label for="ssl">Use SSL/TLS</label>
        </div>

        <div v-if="testResult" class="test-result" :class="{ success: testResult.success, error: !testResult.success }">
          {{ testResult.success ? '✓ Connection successful' : `✗ ${testResult.error}` }}
        </div>

        <div v-if="saveError" class="test-result error">
          ✗ {{ saveError }}
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" @click="testConnection" :disabled="testing">
          {{ testing ? 'Testing...' : 'Test Connection' }}
        </button>
        <button class="btn btn-primary" @click="saveConnection" :disabled="saving || !form.name">
          {{ saving ? 'Saving...' : 'Save' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}

.modal {
  background: #252526;
  border: 1px solid #3c3c3c;
  border-radius: 6px;
  width: 420px;
  max-width: 90vw;
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 1rem;
  border-bottom: 1px solid #3c3c3c;
}

.modal-header h2 {
  margin: 0;
  font-size: 1.1rem;
  font-weight: 600;
}

.close-btn {
  background: none;
  border: none;
  color: #999;
  font-size: 1.5rem;
  cursor: pointer;
  line-height: 1;
}

.close-btn:hover {
  color: #fff;
}

.modal-body {
  padding: 1rem;
}

.form-group {
  margin-bottom: 0.8rem;
}

.form-group label {
  display: block;
  font-size: 0.8rem;
  color: #ccc;
  margin-bottom: 0.3rem;
}

.form-group input[type="text"],
.form-group input[type="number"],
.form-group input[type="password"],
.form-group select {
  width: 100%;
  padding: 0.5rem;
  background: #1e1e1e;
  border: 1px solid #3c3c3c;
  border-radius: 4px;
  color: #d4d4d4;
  font-size: 0.9rem;
}

.form-group input:focus {
  outline: none;
  border-color: #0e639c;
}

.form-group.checkbox {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.form-group.checkbox label {
  margin: 0;
}

.form-row {
  display: flex;
  gap: 1rem;
}

.form-row .form-group {
  flex: 1;
}

.form-row .form-group.port {
  flex: 0 0 80px;
}

.test-result {
  padding: 0.6rem;
  border-radius: 4px;
  font-size: 0.85rem;
  margin-top: 0.5rem;
}

.test-result.success {
  background: #1f3a1f;
  color: #4caf50;
}

.test-result.error {
  background: #3c1f1f;
  color: #f48771;
}

.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  padding: 1rem;
  border-top: 1px solid #3c3c3c;
}

.btn {
  padding: 0.5rem 1rem;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 0.85rem;
}

.btn-primary {
  background: #0e639c;
  color: white;
}

.btn-primary:hover:not(:disabled) {
  background: #1177bb;
}

.btn-primary:disabled {
  background: #444;
  color: #888;
  cursor: not-allowed;
}

.btn-secondary {
  background: #3c3c3c;
  color: #ccc;
}

.btn-secondary:hover:not(:disabled) {
  background: #4a4a4a;
}
</style>