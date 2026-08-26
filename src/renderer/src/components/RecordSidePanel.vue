<script setup lang="ts">
import { ref, watch, computed, onMounted } from 'vue'
import { useConnectionStore } from '../stores/connection'

interface ColumnMeta {
  Field: string
  Type: string
  Null: string
  Key: string
  Default?: any
  Extra: string
}

const props = defineProps<{
  mode: 'add' | 'edit'
  record: any
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'saved'): void
}>()

const connectionStore = useConnectionStore()
const q = (value: string) => connectionStore.quoteIdent(value)
const formData = ref<Record<string, any>>({})
const isDirty = ref(false)
const saving = ref(false)

const columns = computed(() => connectionStore.tableMetadata || [])
const primaryKey = computed(() => connectionStore.tablePrimaryKey)

onMounted(() => {
  loadTableMetadata()
  initForm()
})

watch(() => props.record, initForm)

function loadTableMetadata() {
  if (!connectionStore.selectedTable || !connectionStore.activeConnection) return
  connectionStore.loadTableMetadata(
    connectionStore.activeConnection.config.id!,
    connectionStore.currentDatabase,
    connectionStore.selectedTable
  )
}

function initForm() {
  formData.value = {}
  isDirty.value = false

  if (props.mode === 'edit' && props.record) {
    for (const col of columns.value) {
      formData.value[col.Field] = props.record[col.Field]
    }
  } else {
    for (const col of columns.value) {
      if (col.Extra?.includes('auto_increment')) {
        formData.value[col.Field] = null
      } else {
        formData.value[col.Field] = col.Default ?? null
      }
    }
  }
}

function updateField(field: string, value: any) {
  formData.value[field] = value
  isDirty.value = true
}

function getInputType(col: ColumnMeta): string {
  const type = col.Type?.toLowerCase() || ''
  if (type.includes('int') || type.includes('serial') || type.includes('bigint') || type.includes('smallint') || type.includes('tinyint')) {
    return 'number'
  }
  if (type.includes('decimal') || type.includes('numeric') || type.includes('float') || type.includes('double')) {
    return 'number'
  }
  if (type.includes('date')) {
    return 'date'
  }
  if (type.includes('time')) {
    return 'time'
  }
  if (type.includes('datetime') || type.includes('timestamp')) {
    return 'datetime-local'
  }
  if (type.includes('bool')) {
    return 'checkbox'
  }
  return 'text'
}

function isSimpleField(col: ColumnMeta): boolean {
  const type = col.Type?.toLowerCase() || ''
  return type.startsWith('varchar') ||
         type.startsWith('char') ||
         type.startsWith('int') ||
         type.startsWith('bigint') ||
         type.startsWith('smallint') ||
         type.startsWith('tinyint') ||
         type.startsWith('decimal') ||
         type.startsWith('numeric') ||
         type.startsWith('float') ||
         type.startsWith('double') ||
         type.startsWith('serial') ||
         type.startsWith('bool') ||
         type.startsWith('uuid')
}

function isPrimaryKey(col: ColumnMeta): boolean {
  return col.Key === 'PRI'
}

function isAutoIncrement(col: ColumnMeta): boolean {
  return col.Extra?.includes('auto_increment') || false
}

function canBeNull(col: ColumnMeta): boolean {
  return col.Null === 'YES'
}

function isDateTimeField(col: ColumnMeta): boolean {
  const type = col.Type?.toLowerCase() || ''
  return type.includes('datetime') || type.includes('timestamp')
}

function isDateField(col: ColumnMeta): boolean {
  const type = col.Type?.toLowerCase() || ''
  return type === 'date'
}

function isTimeField(col: ColumnMeta): boolean {
  const type = col.Type?.toLowerCase() || ''
  return type === 'time'
}

function formatValue(col: ColumnMeta, value: any): string {
  if (value === null || value === undefined) return ''

  if (isDateTimeField(col) && typeof value === 'string') {
    try {
      const date = new Date(value)
      if (!isNaN(date.getTime())) {
        const y = date.getFullYear()
        const m = String(date.getMonth() + 1).padStart(2, '0')
        const d = String(date.getDate()).padStart(2, '0')
        const h = String(date.getHours()).padStart(2, '0')
        const min = String(date.getMinutes()).padStart(2, '0')
        return `${y}-${m}-${d}T${h}:${min}`
      }
    } catch {
      return String(value)
    }
  }

  if (isDateField(col) && typeof value === 'string') {
    try {
      const date = new Date(value)
      if (!isNaN(date.getTime())) {
        const y = date.getFullYear()
        const m = String(date.getMonth() + 1).padStart(2, '0')
        const d = String(date.getDate()).padStart(2, '0')
        return `${y}-${m}-${d}`
      }
    } catch {
      return String(value)
    }
  }

  if (isTimeField(col) && typeof value === 'string') {
    try {
      const date = new Date(value)
      if (!isNaN(date.getTime())) {
        const h = String(date.getHours()).padStart(2, '0')
        const m = String(date.getMinutes()).padStart(2, '0')
        return `${h}:${m}`
      }
    } catch {
      return String(value)
    }
  }

  return String(value)
}

function parseValue(col: ColumnMeta, value: string): any {
  if (value === null || value === undefined || value === '') {
    return null
  }

  if (isDateTimeField(col)) {
    const date = new Date(value)
    if (!isNaN(date.getTime())) {
      const y = date.getFullYear()
      const m = String(date.getMonth() + 1).padStart(2, '0')
      const d = String(date.getDate()).padStart(2, '0')
      const h = String(date.getHours()).padStart(2, '0')
      const min = String(date.getMinutes()).padStart(2, '0')
      const s = String(date.getSeconds()).padStart(2, '0')
      return `${y}-${m}-${d} ${h}:${min}:${s}`
    }
    return value
  }

  if (isDateField(col)) {
    const date = new Date(value)
    if (!isNaN(date.getTime())) {
      const y = date.getFullYear()
      const m = String(date.getMonth() + 1).padStart(2, '0')
      const d = String(date.getDate()).padStart(2, '0')
      return `${y}-${m}-${d}`
    }
    return value
  }

  if (isTimeField(col)) {
    const date = new Date(value)
    if (!isNaN(date.getTime())) {
      const h = String(date.getHours()).padStart(2, '0')
      const m = String(date.getMinutes()).padStart(2, '0')
      const s = String(date.getSeconds()).padStart(2, '0')
      return `${h}:${m}:${s}`
    }
    return value
  }

  return value
}

async function saveRecord() {
  if (!connectionStore.selectedTable || !connectionStore.activeConnection) return
  saving.value = true

  try {
    const table = connectionStore.selectedTable
    const connId = connectionStore.activeConnection.config.id!
    const db = connectionStore.currentDatabase

    if (props.mode === 'add') {
      const fields: string[] = []
      const values: any[] = []

      for (const col of columns.value) {
        let val = formData.value[col.Field]
        val = parseValue(col, val)
        if (val === null || val === undefined || val === '') {
          if (canBeNull(col)) {
            fields.push(col.Field)
            values.push(null)
          }
          continue
        }
        fields.push(col.Field)
        values.push(val)
      }

      const sql = `INSERT INTO ${q(table)} (${fields.map(f => q(f)).join(', ')}) VALUES (${values.map(v => v === null ? 'NULL' : typeof v === 'number' ? v : `'${String(v).replace(/'/g, "''")}'`).join(', ')})`
      await connectionStore.executeQueryNoHistory(connId, db, sql)
    } else {
      const pk = primaryKey.value
      if (!pk) throw new Error('No primary key')

      const updates: string[] = []
      for (const col of columns.value) {
        if (isPrimaryKey(col)) continue
        let val = formData.value[col.Field]
        val = parseValue(col, val)
        if (val === null || val === undefined || val === '') {
          if (canBeNull(col)) {
            updates.push(`${q(col.Field)} = NULL`)
          }
          continue
        }
        updates.push(`${q(col.Field)} = ${typeof val === 'number' ? val : `'${String(val).replace(/'/g, "''")}'`}`)
      }

      const pkVal = props.record[pk]
      const pkValStr = typeof pkVal === 'number' ? pkVal : `'${pkVal}'`
      const sql = `UPDATE ${q(table)} SET ${updates.join(', ')} WHERE ${q(pk)} = ${pkValStr}`
      await connectionStore.executeQueryNoHistory(connId, db, sql)
    }

    emit('saved')
  } catch (e) {
    console.error('Failed to save record:', e)
    alert('Failed to save record: ' + (e as Error).message)
  } finally {
    saving.value = false
  }
}

function handleClose() {
  if (isDirty.value && !confirm('You have unsaved changes. Discard them?')) {
    return
  }
  emit('close')
}

function handleOverlayClick(e: MouseEvent) {
  if ((e.target as HTMLElement).classList.contains('side-panel-overlay')) {
    handleClose()
  }
}
</script>

<template>
  <div class="side-panel-overlay" @click="handleOverlayClick">
    <div class="side-panel">
      <div class="panel-header">
        <span>{{ mode === 'add' ? 'Add New Record' : 'Edit Record' }}</span>
        <button class="btn-close" @click="handleClose">×</button>
      </div>

      <div class="panel-content">
        <div v-for="col in columns" :key="col.Field" class="form-field">
          <label :for="col.Field">
            {{ col.Field }}
            <span v-if="isPrimaryKey(col)" class="pk-badge">PK</span>
            <span v-if="isAutoIncrement(col)" class="auto-badge">AI</span>
            <span v-if="!canBeNull(col)" class="required-badge">*</span>
          </label>

          <div v-if="getInputType(col) === 'checkbox'" class="checkbox-field">
            <input
              :id="col.Field"
              type="checkbox"
              :checked="!!formData[col.Field]"
              @change="updateField(col.Field, ($event.target as HTMLInputElement).checked)"
            />
          </div>

          <div v-else-if="!isSimpleField(col)" class="complex-field">
            <textarea
              :id="col.Field"
              :value="formatValue(col, formData[col.Field])"
              @input="updateField(col.Field, ($event.target as HTMLTextAreaElement).value)"
              :rows="4"
            />
          </div>

          <input
            v-else
            :id="col.Field"
            :type="getInputType(col)"
            :value="formatValue(col, formData[col.Field])"
            :disabled="isAutoIncrement(col) && mode === 'edit'"
            @input="updateField(col.Field, ($event.target as HTMLInputElement).value)"
          />
        </div>
      </div>

      <div class="panel-footer">
        <button class="btn-cancel" @click="handleClose">Cancel</button>
        <button class="btn-save" @click="saveRecord" :disabled="saving">
          {{ saving ? 'Saving...' : 'Save' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.side-panel-overlay {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  justify-content: flex-end;
  z-index: 100;
}

.side-panel {
  width: 400px;
  background: #252526;
  border-left: 1px solid #3c3c3c;
  display: flex;
  flex-direction: column;
  animation: slideIn 0.2s ease-out;
}

@keyframes slideIn {
  from {
    transform: translateX(100%);
  }
  to {
    transform: translateX(0);
  }
}

.panel-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 1rem;
  background: #2d2d2d;
  border-bottom: 1px solid #3c3c3c;
  font-weight: 600;
}

.btn-close {
  background: none;
  border: none;
  font-size: 1.5rem;
  color: #888;
  cursor: pointer;
  line-height: 1;
}

.btn-close:hover {
  color: white;
}

.panel-content {
  flex: 1;
  overflow-y: auto;
  padding: 1rem;
}

.form-field {
  margin-bottom: 1rem;
}

.form-field label {
  display: block;
  margin-bottom: 0.3rem;
  font-size: 0.8rem;
  color: #aaa;
}

.form-field input[type="text"],
.form-field input[type="number"],
.form-field input[type="date"],
.form-field input[type="time"],
.form-field input[type="datetime-local"],
.form-field textarea {
  width: 100%;
  padding: 0.5rem;
  background: #1e1e1e;
  border: 1px solid #3c3c3c;
  border-radius: 3px;
  color: white;
  font-size: 0.85rem;
  box-sizing: border-box;
}

.form-field input:focus,
.form-field textarea:focus {
  outline: none;
  border-color: #0e639c;
}

.form-field input:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.form-field textarea {
  resize: vertical;
  font-family: inherit;
}

.checkbox-field {
  display: flex;
  align-items: center;
}

.checkbox-field input {
  width: auto;
  margin-right: 0.5rem;
}

.pk-badge,
.auto-badge,
.required-badge {
  display: inline-block;
  padding: 0.1rem 0.3rem;
  font-size: 0.65rem;
  border-radius: 2px;
  margin-left: 0.3rem;
}

.pk-badge {
  background: #f59e0b;
  color: #000;
}

.auto-badge {
  background: #10b981;
  color: white;
}

.required-badge {
  color: #f44336;
}

.complex-field {
  width: 100%;
}

.panel-footer {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  padding: 1rem;
  border-top: 1px solid #3c3c3c;
  background: #2d2d2d;
}

.btn-cancel,
.btn-save {
  padding: 0.5rem 1rem;
  border: none;
  border-radius: 3px;
  font-size: 0.85rem;
  cursor: pointer;
}

.btn-cancel {
  background: #3c3c3c;
  color: white;
}

.btn-cancel:hover {
  background: #4c4c4c;
}

.btn-save {
  background: #0e639c;
  color: white;
}

.btn-save:hover {
  background: #1177bb;
}

.btn-save:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>