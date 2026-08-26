<script setup lang="ts">
import { ref, computed } from 'vue'
import { useConnectionStore } from '../stores/connection'

const connectionStore = useConnectionStore()

export type FilterOperator = '=' | '!=' | '>' | '<' | '>=' | '<=' | 'LIKE' | 'NOT LIKE' | 'IN' | 'IS NULL' | 'IS NOT NULL' | 'BETWEEN'
export type FilterLogic = 'AND' | 'OR'

export interface Filter {
  id: string
  column: string
  operator: FilterOperator
  value: string
  secondValue?: string
  logic: FilterLogic
}

const emit = defineEmits<{
  'add-filter': [filter: Filter]
  'remove-filter': [id: string]
  'apply-filters': []
}>()

const isAddingFilter = ref(false)
const newFilter = ref<Partial<Filter>>({
  column: '',
  operator: '=',
  value: '',
  secondValue: '',
  logic: 'AND'
})

const operatorOptions: { value: FilterOperator; label: string }[] = [
  { value: '=', label: '=' },
  { value: '!=', label: '!=' },
  { value: '>', label: '>' },
  { value: '<', label: '<' },
  { value: '>=', label: '>=' },
  { value: '<=', label: '<=' },
  { value: 'LIKE', label: 'LIKE' },
  { value: 'NOT LIKE', label: 'NOT LIKE' },
  { value: 'IN', label: 'IN' },
  { value: 'IS NULL', label: 'IS NULL' },
  { value: 'IS NOT NULL', label: 'IS NOT NULL' },
  { value: 'BETWEEN', label: 'BETWEEN' }
]

const activeFilters = computed(() => connectionStore.filters)

function startAddFilter() {
  const columns = connectionStore.tableData.columns
  newFilter.value = {
    column: columns[0] || '',
    operator: '=',
    value: '',
    secondValue: '',
    logic: activeFilters.value.length > 0 ? 'AND' : 'AND'
  }
  isAddingFilter.value = true
}

function cancelAddFilter() {
  isAddingFilter.value = false
  newFilter.value = { column: '', operator: '=', value: '', secondValue: '', logic: 'AND' }
}

function addFilter() {
  if (!newFilter.value.column || !newFilter.value.operator) return
  
  const filter: Filter = {
    id: Date.now().toString(),
    column: newFilter.value.column,
    operator: newFilter.value.operator,
    value: newFilter.value.value || '',
    secondValue: newFilter.value.secondValue,
    logic: newFilter.value.logic || 'AND'
  }
  
  connectionStore.addFilter(filter)
  isAddingFilter.value = false
  connectionStore.loadTableData(connectionStore.selectedTable!, false)
}

function removeFilter(id: string) {
  connectionStore.removeFilter(id)
  connectionStore.loadTableData(connectionStore.selectedTable!, false)
}

function clearAllFilters() {
  connectionStore.clearFilters()
  connectionStore.loadTableData(connectionStore.selectedTable!, false)
}

function saveToHistory() {
  if (!connectionStore.selectedTable || !connectionStore.activeConnection?.config.id || !connectionStore.currentDatabase) return
  const sql = connectionStore.buildFilteredQuery(connectionStore.selectedTable) + ` LIMIT 100`
  connectionStore.executeQuery(connectionStore.activeConnection.config.id, connectionStore.currentDatabase, sql)
}

function formatFilterDisplay(filter: Filter): string {
  if (filter.operator === 'IS NULL' || filter.operator === 'IS NOT NULL') {
    return `${filter.column} ${filter.operator}`
  }
  if (filter.operator === 'BETWEEN') {
    return `${filter.column} ${filter.operator} ${filter.value} AND ${filter.secondValue}`
  }
  if (filter.operator === 'IN') {
    return `${filter.column} IN (${filter.value})`
  }
  return `${filter.column} ${filter.operator} ${filter.value}`
}
</script>

<template>
  <div class="filter-builder">
    <div class="filter-bar">
      <span class="filter-label">Filters:</span>
      
      <div class="filter-chips">
        <span 
          v-for="filter in activeFilters" 
          :key="filter.id" 
          class="filter-chip"
        >
          <span class="chip-content">
            <span class="chip-logic" v-if="activeFilters.indexOf(filter) > 0">{{ filter.logic }}</span>
            <span class="chip-display">{{ formatFilterDisplay(filter) }}</span>
          </span>
          <button class="chip-remove" @click="removeFilter(filter.id)">&times;</button>
        </span>
        
        <button v-if="!isAddingFilter" class="btn-add-filter" @click="startAddFilter">
          + Add Filter
        </button>
      </div>
      
      <button v-if="activeFilters.length > 0" class="btn-save" @click="saveToHistory" title="Save to Query History">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>
          <polyline points="17 21 17 13 7 13 7 21"/>
          <polyline points="7 3 7 8 15 8"/>
        </svg>
        Save
      </button>
      
      <button v-if="activeFilters.length > 0" class="btn-clear-all" @click="clearAllFilters">
        Clear All
      </button>
    </div>
    
    <div v-if="isAddingFilter" class="filter-row">
      <select v-model="newFilter.logic" class="input-logic">
        <option value="AND">AND</option>
        <option value="OR">OR</option>
      </select>
      
      <select v-model="newFilter.column" class="input-column">
        <option v-for="col in connectionStore.tableData.columns" :key="col" :value="col">
          {{ col }}
        </option>
      </select>
      
      <select v-model="newFilter.operator" class="input-operator">
        <option v-for="op in operatorOptions" :key="op.value" :value="op.value">
          {{ op.label }}
        </option>
      </select>
      
      <input 
        v-if="newFilter.operator !== 'IS NULL' && newFilter.operator !== 'IS NOT NULL'"
        v-model="newFilter.value" 
        class="input-value" 
        placeholder="Value"
      />
      
      <template v-if="newFilter.operator === 'BETWEEN'">
        <span class="between-and">AND</span>
        <input 
          v-model="newFilter.secondValue" 
          class="input-value" 
          placeholder="End value"
        />
      </template>
      
      <button class="btn-apply" @click="addFilter">Apply</button>
      <button class="btn-cancel" @click="cancelAddFilter">Cancel</button>
    </div>
  </div>
</template>

<style scoped>
.filter-builder {
  padding: 0.5rem;
  background: var(--tup-bg-panel);
  border-bottom: 1px solid var(--tup-border-strong);
}

.filter-bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.filter-label {
  font-size: 0.75rem;
  color: #888;
  font-weight: 600;
}

.filter-chips {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  flex-wrap: wrap;
}

.filter-chip {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  background: var(--tup-border-strong);
  border-radius: 3px;
  padding: 0.25rem 0.375rem;
  font-size: 0.75rem;
}

.chip-content {
  display: flex;
  align-items: center;
  gap: 0.25rem;
}

.chip-logic {
  color: #ce9178;
  font-weight: 600;
  font-size: 0.7rem;
}

.chip-display {
  color: #9cdcfe;
}

.chip-remove {
  background: none;
  border: none;
  color: #888;
  cursor: pointer;
  padding: 0;
  font-size: 0.9rem;
  line-height: 1;
}

.chip-remove:hover {
  color: #fff;
}

.btn-add-filter {
  background: none;
  border: 1px dashed #555;
  border-radius: 3px;
  color: #888;
  padding: 0.25rem 0.5rem;
  font-size: 0.75rem;
  cursor: pointer;
}

.btn-add-filter:hover {
  border-color: #777;
  color: #ccc;
}

.btn-save {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  background: none;
  border: none;
  color: #4ec9b0;
  font-size: 0.75rem;
  cursor: pointer;
  margin-left: auto;
}

.btn-save:hover {
  color: #6dd0bb;
}

.btn-clear-all {
  background: none;
  border: none;
  color: #e06c75;
  font-size: 0.75rem;
  cursor: pointer;
  margin-left: 0.5rem;
}

.btn-clear-all:hover {
  text-decoration: underline;
}

.filter-row {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  margin-top: 0.5rem;
  padding: 0.5rem;
  background: var(--tup-bg-raised);
  border-radius: 4px;
  flex-wrap: wrap;
}

.input-logic {
  background: var(--tup-border-strong);
  border: 1px solid #555;
  color: #ce9178;
  border-radius: 3px;
  padding: 0.25rem;
  font-size: 0.75rem;
  font-weight: 600;
}

.input-column, .input-operator {
  background: var(--tup-border-strong);
  border: 1px solid #555;
  color: #9cdcfe;
  border-radius: 3px;
  padding: 0.25rem;
  font-size: 0.75rem;
}

.input-value {
  background: var(--tup-border-strong);
  border: 1px solid #555;
  color: #ce9178;
  border-radius: 3px;
  padding: 0.25rem 0.5rem;
  font-size: 0.75rem;
  min-width: 100px;
}

.input-value::placeholder {
  color: #666;
}

.between-and {
  font-size: 0.7rem;
  color: #888;
}

.btn-apply {
  background: var(--tup-accent);
  border: none;
  color: white;
  border-radius: 3px;
  padding: 0.25rem 0.5rem;
  font-size: 0.75rem;
  cursor: pointer;
}

.btn-apply:hover {
  background: var(--tup-accent-dim);
}

.btn-cancel {
  background: none;
  border: 1px solid #555;
  color: #888;
  border-radius: 3px;
  padding: 0.25rem 0.5rem;
  font-size: 0.75rem;
  cursor: pointer;
}

.btn-cancel:hover {
  border-color: #777;
  color: #ccc;
}
</style>