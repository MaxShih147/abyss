<script setup lang="ts">
import { ref, computed } from 'vue'
import AbyssCanvas, { type MarkerUI } from './components/AbyssCanvas.vue'
import { useRitualStore } from './stores/ritual'
import { submitOptimization, streamProgress, fetchResult, type ProgressData, type GridMeta, type VoxelFrame } from './services/api'

const store = useRitualStore()
const canvasRef = ref<InstanceType<typeof AbyssCanvas>>()
const fileInput = ref<HTMLInputElement>()
const isDragging = ref(false)
const panelCollapsed = ref(false)
const solverOpen = ref(false)
const showOriginal = ref(true)
const showResult = ref(true)
const showGrid = ref(false)
const showVoxels = ref(true)
let stopStream: (() => void) | null = null

// Floating per-marker editor
const markerUI = ref<MarkerUI | null>(null)
const dofAxes = [
  { key: 'dx', label: 'dX' }, { key: 'dy', label: 'dY' }, { key: 'dz', label: 'dZ' },
  { key: 'rx', label: 'rX' }, { key: 'ry', label: 'rY' }, { key: 'rz', label: 'rZ' },
] as const

const editedSupport = computed(() =>
  markerUI.value?.kind === 'support'
    ? store.fixedSupports.find(s => s.id === markerUI.value!.id) ?? null
    : null,
)
const editedLoad = computed(() =>
  markerUI.value?.kind === 'load'
    ? store.loadVectors.find(l => l.id === markerUI.value!.id) ?? null
    : null,
)

const totalMarkers = computed(() => store.fixedSupports.length + store.loadVectors.length)
const canRun = computed(() =>
  store.stlArrayBuffer !== null &&
  store.fixedSupports.length > 0 &&
  store.loadVectors.length > 0 &&
  !store.optimization.isRunning
)
const progressPct = computed(() => {
  const p = store.optimization.progress
  if (!p) return 0
  return Math.round((p.iteration / p.maxIterations) * 100)
})

function onLoadSTL() {
  fileInput.value?.click()
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (file) {
    canvasRef.value?.loadSTL(file)
    input.value = ''
  }
}

function onClearAll() {
  canvasRef.value?.clearMarkers()
}

function onDragOver(e: DragEvent) {
  e.preventDefault()
  isDragging.value = true
}

function onDragLeave() {
  isDragging.value = false
}

function onDrop(e: DragEvent) {
  e.preventDefault()
  isDragging.value = false
  const file = e.dataTransfer?.files[0]
  if (file && file.name.toLowerCase().endsWith('.stl')) {
    canvasRef.value?.loadSTL(file)
  }
}

async function onRunOptimization() {
  if (!canRun.value || !store.stlArrayBuffer) return

  store.resetOptimization()
  store.optimization.isRunning = true
  canvasRef.value?.clearVoxels()

  const params = {
    fixed_supports: store.fixedSupports.map(s => ({
      position: { x: s.position.x, y: s.position.y, z: s.position.z },
      normal: { x: s.normal.x, y: s.normal.y, z: s.normal.z },
      fix_x: s.dofs.dx,
      fix_y: s.dofs.dy,
      fix_z: s.dofs.dz,
      fix_rx: s.dofs.rx,
      fix_ry: s.dofs.ry,
      fix_rz: s.dofs.rz,
    })),
    load_vectors: store.loadVectors.map(l => ({
      position: { x: l.position.x, y: l.position.y, z: l.position.z },
      direction: { x: l.direction.x, y: l.direction.y, z: l.direction.z },
      magnitude: l.magnitude,
    })),
    volume_fraction: store.volumeFraction,
    nelx: store.solverParams.nelx,
    nely: store.solverParams.nely,
    nelz: store.solverParams.nelz,
    penal: store.solverParams.penal,
    rmin: store.solverParams.rmin,
    max_iterations: store.solverParams.maxIterations,
  }

  try {
    const { job_id } = await submitOptimization(store.stlArrayBuffer, params)
    store.optimization.jobId = job_id

    stopStream = streamProgress(
      job_id,
      (data: ProgressData) => {
        store.optimization.progress = {
          iteration: data.iteration,
          maxIterations: data.max_iterations,
          objective: data.objective,
          volumeFraction: data.volume_fraction,
          change: data.change,
          elapsedSeconds: data.elapsed_seconds,
        }
      },
      async () => {
        store.optimization.isRunning = false
        store.optimization.isComplete = true
        // Fetch and display result
        try {
          const resultBuffer = await fetchResult(job_id)
          canvasRef.value?.displayResult(resultBuffer)
        } catch (err) {
          store.optimization.error = 'Failed to fetch result'
        }
      },
      (msg: string) => {
        store.optimization.isRunning = false
        store.optimization.error = msg
      },
      (data: GridMeta | VoxelFrame) => {
        canvasRef.value?.handleVoxelMessage(data)
      },
    )
  } catch (err) {
    store.optimization.isRunning = false
    store.optimization.error = err instanceof Error ? err.message : 'Submit failed'
  }
}

function onCancelOptimization() {
  if (stopStream) {
    stopStream()
    stopStream = null
  }
  store.optimization.isRunning = false
  store.optimization.error = 'Cancelled'
}

function onClearResult() {
  canvasRef.value?.clearResult()
  store.resetOptimization()
}

async function onDownloadResult() {
  if (!store.optimization.jobId) return
  try {
    const buffer = await fetchResult(store.optimization.jobId)
    const blob = new Blob([buffer], { type: 'application/octet-stream' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'optimized.stl'
    a.click()
    URL.revokeObjectURL(url)
  } catch {
    // ignore
  }
}
</script>

<template>
  <div
    class="app-root"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <!-- Full-bleed 3D viewport -->
    <AbyssCanvas ref="canvasRef" @markerui="markerUI = $event" />

    <!-- Drop overlay -->
    <Transition name="fade">
      <div v-if="isDragging" class="drop-overlay">
        <div class="drop-ring">
          <svg viewBox="0 0 120 120" class="drop-icon">
            <rect x="20" y="20" width="80" height="80" rx="8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="6 5" />
            <path d="M60 38 v32 M46 56 l14 14 l14-14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span class="drop-text">Drop STL file to import</span>
        </div>
      </div>
    </Transition>

    <!-- Floating control panel -->
    <aside :class="['panel', { collapsed: panelCollapsed }]">
      <!-- Panel header -->
      <div class="panel-header">
        <div class="brand">
          <h1 class="logo">Abyss</h1>
          <p class="subtitle">Topology Optimization</p>
        </div>
        <button class="collapse-btn" @click="panelCollapsed = !panelCollapsed" :title="panelCollapsed ? 'Expand' : 'Collapse'">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path :d="panelCollapsed ? 'M6 3l5 5-5 5' : 'M10 3l-5 5 5 5'" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
      </div>

      <div class="panel-body" v-show="!panelCollapsed">
        <!-- Mode Selector -->
        <div class="section">
          <div class="section-label">Mode</div>
          <div class="mode-toggle">
            <button
              :class="['mode-btn', { active: store.mode === 'fixed' }]"
              @click="store.setMode('fixed')"
            >
              <span class="mode-indicator fixed"></span>
              <span class="mode-text">
                <span class="mode-name">Support</span>
                <span class="mode-desc">Fixed constraint</span>
              </span>
            </button>
            <button
              :class="['mode-btn', { active: store.mode === 'load' }]"
              @click="store.setMode('load')"
            >
              <span class="mode-indicator load"></span>
              <span class="mode-text">
                <span class="mode-name">Load</span>
                <span class="mode-desc">Force vector</span>
              </span>
            </button>
          </div>
        </div>

        <!-- Hint when no markers / in a placement mode -->
        <div class="section">
          <p class="field-hint">
            Click the model surface to place a {{ store.mode === 'fixed' ? 'support' : 'load' }}.
            Each one gets its own panel below.
          </p>
        </div>

        <!-- Volume Fraction -->
        <div class="section">
          <div class="section-label">
            Volume Fraction
            <span class="section-value">{{ (store.volumeFraction * 100).toFixed(0) }}%</span>
          </div>
          <div class="slider-wrap">
            <input
              type="range"
              min="0.05"
              max="0.95"
              step="0.01"
              v-model.number="store.volumeFraction"
              class="slider"
            />
            <div class="slider-track">
              <div class="slider-fill" :style="{ width: ((store.volumeFraction - 0.05) / 0.9 * 100) + '%' }"></div>
            </div>
          </div>
        </div>

        <!-- Marker counts -->
        <div class="section" v-if="totalMarkers > 0">
          <div class="markers-grid">
            <div class="marker-stat">
              <div class="marker-dot fixed"></div>
              <div class="marker-info">
                <span class="marker-count">{{ store.fixedSupports.length }}</span>
                <span class="marker-label">supports</span>
              </div>
            </div>
            <div class="marker-stat">
              <div class="marker-dot load"></div>
              <div class="marker-info">
                <span class="marker-count">{{ store.loadVectors.length }}</span>
                <span class="marker-label">loads</span>
              </div>
            </div>
          </div>
          <p class="field-hint">Click a marker to edit its DOF / force.</p>
        </div>

        <!-- Solver Settings (collapsible) -->
        <div class="section">
          <button class="section-toggle" @click="solverOpen = !solverOpen">
            <span class="section-label" style="pointer-events: none">Solver Settings</span>
            <svg :class="['toggle-chevron', { open: solverOpen }]" width="12" height="12" viewBox="0 0 12 12" fill="none">
              <path d="M3 4.5l3 3 3-3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </button>
          <div v-show="solverOpen" class="solver-fields">
            <div class="field-row">
              <label class="field-label">Grid</label>
              <div class="field-inputs-triple">
                <input type="number" v-model.number="store.solverParams.nelx" min="4" max="200" class="field-input" title="nelx" />
                <span class="field-sep">&times;</span>
                <input type="number" v-model.number="store.solverParams.nely" min="4" max="200" class="field-input" title="nely" />
                <span class="field-sep">&times;</span>
                <input type="number" v-model.number="store.solverParams.nelz" min="4" max="200" class="field-input" title="nelz" />
              </div>
            </div>
            <div class="field-row">
              <label class="field-label">Penalization <span class="field-val">{{ store.solverParams.penal.toFixed(1) }}</span></label>
              <div class="slider-wrap">
                <input type="range" min="1.0" max="5.0" step="0.1" v-model.number="store.solverParams.penal" class="slider" />
                <div class="slider-track">
                  <div class="slider-fill" :style="{ width: ((store.solverParams.penal - 1) / 4 * 100) + '%' }"></div>
                </div>
              </div>
            </div>
            <div class="field-row">
              <label class="field-label">Filter Radius <span class="field-val">{{ store.solverParams.rmin.toFixed(1) }}</span></label>
              <div class="slider-wrap">
                <input type="range" min="1.0" max="5.0" step="0.1" v-model.number="store.solverParams.rmin" class="slider" />
                <div class="slider-track">
                  <div class="slider-fill" :style="{ width: ((store.solverParams.rmin - 1) / 4 * 100) + '%' }"></div>
                </div>
              </div>
            </div>
            <div class="field-row">
              <label class="field-label">Max Iterations</label>
              <input type="number" v-model.number="store.solverParams.maxIterations" min="1" max="2000" class="field-input field-input-wide" />
            </div>
          </div>
        </div>

        <!-- Run / Cancel -->
        <div class="section actions">
          <button
            v-if="!store.optimization.isRunning"
            class="btn btn-primary"
            :disabled="!canRun"
            @click="onRunOptimization"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M4 2l10 6-10 6V2z" fill="currentColor"/>
            </svg>
            Run Optimization
          </button>
          <button
            v-else
            class="btn btn-cancel"
            @click="onCancelOptimization"
          >
            Cancel
          </button>
        </div>

        <!-- Progress display -->
        <div v-if="store.optimization.isRunning || store.optimization.progress" class="section progress-section">
          <div class="progress-bar-wrap">
            <div class="progress-bar">
              <div class="progress-fill" :style="{ width: progressPct + '%' }"></div>
            </div>
            <span class="progress-label">{{ progressPct }}%</span>
          </div>
          <div v-if="store.optimization.progress" class="progress-stats">
            <div class="stat-row">
              <span class="stat-key">Iteration</span>
              <span class="stat-val">{{ store.optimization.progress.iteration }} / {{ store.optimization.progress.maxIterations }}</span>
            </div>
            <div class="stat-row">
              <span class="stat-key">Objective</span>
              <span class="stat-val">{{ store.optimization.progress.objective.toFixed(4) }}</span>
            </div>
            <div class="stat-row">
              <span class="stat-key">Convergence</span>
              <span class="stat-val">{{ store.optimization.progress.change.toFixed(6) }}</span>
            </div>
            <div class="stat-row">
              <span class="stat-key">Elapsed</span>
              <span class="stat-val">{{ store.optimization.progress.elapsedSeconds.toFixed(1) }}s</span>
            </div>
          </div>
        </div>

        <!-- Error -->
        <div v-if="store.optimization.error" class="section error-msg">
          {{ store.optimization.error }}
        </div>

        <!-- Result controls -->
        <div v-if="store.optimization.isComplete" class="section">
          <div class="section-label">Visibility</div>
          <div class="eye-toggles">
            <button
              :class="['eye-btn', { shut: !showOriginal }]"
              @click="showOriginal = !showOriginal; canvasRef?.toggleOriginal(showOriginal)"
              title="Toggle original model"
            >
              <svg class="eye-icon" viewBox="0 0 32 32" fill="none">
                <path d="M16 5 L27 11 V21 L16 27 L5 21 V11 Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
                <path d="M5 11 L16 17 L27 11 M16 17 V27" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" opacity="0.5"/>
                <path v-if="!showOriginal" d="M4 28L28 4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
              </svg>
              <span class="eye-label">Original</span>
            </button>
            <button
              :class="['eye-btn result-eye', { shut: !showResult }]"
              @click="showResult = !showResult; canvasRef?.toggleResult(showResult)"
              title="Toggle optimized model"
            >
              <svg class="eye-icon" viewBox="0 0 32 32" fill="none">
                <path d="M16 5 L27 11 V21 L16 27 L5 21 V11 Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
                <path d="M5 11 L16 17 L27 11 M16 17 V27" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" opacity="0.5"/>
                <path v-if="!showResult" d="M4 28L28 4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
              </svg>
              <span class="eye-label">Optimized</span>
            </button>
          </div>
          <div class="actions" style="gap: 8px; margin-top: 6px">
            <button class="btn btn-primary" @click="onDownloadResult">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <path d="M2 10v3a1 1 0 001 1h10a1 1 0 001-1v-3M8 2v8M5 7l3 3 3-3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
              Download STL
            </button>
            <button class="btn btn-ghost" @click="onClearResult">
              Clear Result
            </button>
          </div>
        </div>

        <!-- File actions -->
        <div class="section actions">
          <button class="btn btn-primary" @click="onLoadSTL">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M2 10v3a1 1 0 001 1h10a1 1 0 001-1v-3M8 2v8M5 7l3 3 3-3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            Import STL
          </button>
          <input
            ref="fileInput"
            type="file"
            accept=".stl"
            style="display: none"
            @change="onFileChange"
          />
          <button
            class="btn btn-ghost"
            @click="onClearAll"
            :disabled="totalMarkers === 0"
          >
            Clear All
          </button>
        </div>

        <!-- View toggles -->
        <div class="section view-toggles">
          <button
            :class="['grid-toggle', { active: showGrid }]"
            @click="showGrid = !showGrid; canvasRef?.toggleGrid(showGrid)"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M1 4h14M1 8h14M1 12h14M4 1v14M8 1v14M12 1v14" stroke="currentColor" stroke-width="1" stroke-opacity="0.6"/>
            </svg>
            <span>Platform grid</span>
          </button>
          <button
            :class="['grid-toggle', { active: showVoxels }]"
            @click="showVoxels = !showVoxels; canvasRef?.toggleVoxels(showVoxels)"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M2 5l6-3 6 3-6 3-6-3z M2 5v6l6 3 M14 5v6l-6 3 M8 8v6" stroke="currentColor" stroke-width="1" stroke-linejoin="round" stroke-opacity="0.7"/>
            </svg>
            <span>FE voxels</span>
          </button>
        </div>

        <!-- Hint -->
        <div class="hint">
          <p>Click surface to place a marker</p>
          <p>Click a marker to edit it</p>
        </div>
      </div>
    </aside>

    <!-- Floating per-marker editor (anchored at the marker) -->
    <div
      v-if="markerUI && (editedSupport || editedLoad)"
      class="float-panel"
      :style="{ left: markerUI.x + 'px', top: markerUI.y + 'px' }"
    >
      <!-- Support: 6 DOF -->
      <template v-if="editedSupport">
        <div class="float-head">
          <span class="card-dot fixed"></span>
          <span class="float-title">Support</span>
          <button class="float-x" @click="markerUI = null" title="Close">×</button>
        </div>
        <div class="float-sub">Constrained DOF</div>
        <div class="dof-grid">
          <button
            v-for="ax in dofAxes"
            :key="ax.key"
            :class="['dof-btn', { active: editedSupport.dofs[ax.key] }]"
            @click="editedSupport.dofs[ax.key] = !editedSupport.dofs[ax.key]; canvasRef?.rebuildMarker(editedSupport.id)"
          >{{ ax.label }}</button>
        </div>
        <p class="float-note">rX/rY/rZ have no effect on solid (H8) elements.</p>
        <button class="float-remove" @click="canvasRef?.removeMarkerById(editedSupport.id)">Remove support</button>
      </template>

      <!-- Load: direction + magnitude -->
      <template v-else-if="editedLoad">
        <div class="float-head">
          <span class="card-dot load"></span>
          <span class="float-title">Load</span>
          <button class="float-x" @click="markerUI = null" title="Close">×</button>
        </div>
        <div class="card-row">
          <span class="card-row-label">Direction</span>
          <div class="field-inputs-triple">
            <input type="number" step="0.1" v-model.number="editedLoad.direction.x" @change="canvasRef?.rebuildMarker(editedLoad.id)" class="field-input" title="X" />
            <input type="number" step="0.1" v-model.number="editedLoad.direction.y" @change="canvasRef?.rebuildMarker(editedLoad.id)" class="field-input" title="Y" />
            <input type="number" step="0.1" v-model.number="editedLoad.direction.z" @change="canvasRef?.rebuildMarker(editedLoad.id)" class="field-input" title="Z" />
          </div>
        </div>
        <div class="card-row">
          <span class="card-row-label">Magnitude</span>
          <input type="number" step="0.1" min="0" v-model.number="editedLoad.magnitude" @change="canvasRef?.rebuildMarker(editedLoad.id)" class="field-input field-input-wide" />
          <button class="card-mini" @click="editedLoad.direction.set(editedLoad.normal.x, editedLoad.normal.y, editedLoad.normal.z); canvasRef?.rebuildMarker(editedLoad.id)" title="Reset to surface normal">↻ normal</button>
        </div>
        <button class="float-remove" @click="canvasRef?.removeMarkerById(editedLoad.id)">Remove load</button>
      </template>
    </div>

    <!-- Floating mode badge (bottom center) -->
    <div class="mode-badge">
      <span :class="['badge-dot', store.mode]"></span>
      {{ store.mode === 'fixed' ? 'Support mode' : 'Load mode' }}
    </div>
  </div>
</template>

<style scoped>
.app-root {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

/* ============ DROP OVERLAY ============ */
.drop-overlay {
  position: absolute;
  inset: 0;
  z-index: 500;
  background: rgba(20, 23, 28, 0.82);
  display: flex;
  align-items: center;
  justify-content: center;
  backdrop-filter: blur(6px);
}

.drop-ring {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
  color: var(--accent);
  animation: breathe 1.6s ease-in-out infinite;
}

.drop-icon {
  width: 72px;
  height: 72px;
}

.drop-text {
  font-family: var(--font-body);
  font-size: 15px;
  font-weight: 500;
  letter-spacing: 0.3px;
}

@keyframes breathe {
  0%, 100% { opacity: 0.6; transform: scale(1); }
  50% { opacity: 1; transform: scale(1.04); }
}

.fade-enter-active, .fade-leave-active {
  transition: opacity 0.3s ease;
}
.fade-enter-from, .fade-leave-to {
  opacity: 0;
}

/* ============ FLOATING PANEL ============ */
.panel {
  position: absolute;
  top: 20px;
  left: 20px;
  bottom: 20px;
  width: 260px;
  z-index: 100;
  display: flex;
  flex-direction: column;
  background: var(--bg-glass);
  backdrop-filter: blur(var(--blur));
  -webkit-backdrop-filter: blur(var(--blur));
  border: 1px solid var(--border-glass);
  border-radius: var(--radius-lg);
  overflow: hidden;
  transition: width var(--transition), background var(--transition);
}

.panel::before {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: var(--radius-lg);
  padding: 1px;
  background: linear-gradient(
    160deg,
    rgba(59, 130, 246, 0.12) 0%,
    transparent 45%,
    transparent 100%
  );
  -webkit-mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
  pointer-events: none;
}

.panel.collapsed {
  width: 56px;
}

/* Panel header */
.panel-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 24px 20px 16px;
  border-bottom: 1px solid var(--border-glass);
}

.brand {
  overflow: hidden;
}

.collapsed .brand {
  opacity: 0;
  width: 0;
}

.logo {
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.5px;
  color: var(--text-primary);
  line-height: 1;
}

.subtitle {
  margin-top: 5px;
  font-size: 10px;
  font-weight: 500;
  color: var(--text-tertiary);
  letter-spacing: 1.2px;
  text-transform: uppercase;
}

.collapse-btn {
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  border-radius: var(--radius-sm);
  transition: color var(--transition), background var(--transition);
}

.collapse-btn:hover {
  color: var(--text-primary);
  background: rgba(255, 255, 255, 0.05);
}

/* Panel body */
.panel-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  padding: 16px 20px 20px;
  gap: 20px;
  overflow-y: auto;
}

/* Sections */
.section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.section-label {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  font-size: 10px;
  font-weight: 500;
  color: var(--text-tertiary);
  text-transform: uppercase;
  letter-spacing: 1.5px;
}

.section-value {
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 500;
  color: var(--accent);
  text-transform: none;
  letter-spacing: 0;
}

/* ============ MODE TOGGLE ============ */
.mode-toggle {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.mode-btn {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 10px 14px;
  border: 1px solid var(--border-glass);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  transition: all var(--transition);
  font-family: var(--font-body);
  font-size: 13px;
  text-align: left;
}

.mode-btn:hover {
  background: var(--bg-control);
  border-color: rgba(255, 255, 255, 0.1);
}

.mode-btn.active {
  background: var(--bg-control-active);
  border-color: var(--border-glow);
  color: var(--text-primary);
}

.mode-indicator {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
  transition: box-shadow var(--transition);
}

.mode-indicator.fixed {
  background: var(--accent-purple);
}

.mode-indicator.load {
  background: var(--accent-amber);
}

.mode-btn.active .mode-indicator.fixed {
  box-shadow: 0 0 8px var(--accent-purple), 0 0 16px var(--accent-purple-dim);
}

.mode-btn.active .mode-indicator.load {
  box-shadow: 0 0 8px var(--accent-amber), 0 0 16px var(--accent-amber-dim);
}

.mode-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.mode-name {
  font-weight: 500;
  font-size: 13px;
  line-height: 1.2;
}

.mode-desc {
  font-size: 10px;
  color: var(--text-tertiary);
  font-weight: 300;
}

.mode-btn.active .mode-desc {
  color: var(--text-secondary);
}

/* ============ SLIDER ============ */
.slider-wrap {
  position: relative;
  height: 20px;
  display: flex;
  align-items: center;
}

.slider {
  position: relative;
  z-index: 2;
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 20px;
  background: transparent;
  outline: none;
  cursor: pointer;
}

.slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--accent-cyan);
  border: 2px solid var(--bg-void);
  box-shadow: 0 0 10px rgba(59, 130, 246, 0.4);
  cursor: pointer;
  transition: box-shadow 0.2s;
}

.slider::-webkit-slider-thumb:hover {
  box-shadow: 0 0 16px rgba(59, 130, 246, 0.6);
}

.slider-track {
  position: absolute;
  left: 0;
  right: 0;
  top: 50%;
  transform: translateY(-50%);
  height: 3px;
  background: rgba(255, 255, 255, 0.06);
  border-radius: 2px;
  overflow: hidden;
  pointer-events: none;
}

.slider-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--accent-cyan), rgba(59, 130, 246, 0.4));
  border-radius: 2px;
  transition: width 0.05s;
}

/* ============ MARKERS ============ */
.markers-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.marker-stat {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  background: var(--bg-control);
  border: 1px solid var(--border-glass);
  border-radius: var(--radius-md);
}

.marker-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.marker-dot.fixed {
  background: var(--accent-purple);
  box-shadow: 0 0 6px var(--accent-purple-dim);
}

.marker-dot.load {
  background: var(--accent-amber);
  box-shadow: 0 0 6px var(--accent-amber-dim);
}

.marker-info {
  display: flex;
  flex-direction: column;
}

.marker-count {
  font-family: var(--font-mono);
  font-size: 18px;
  font-weight: 500;
  line-height: 1;
  color: var(--text-primary);
}

.marker-label {
  font-size: 9px;
  color: var(--text-tertiary);
  text-transform: uppercase;
  letter-spacing: 1px;
  margin-top: 2px;
}

/* ============ SOLVER SETTINGS ============ */
.section-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 0;
  border: none;
  background: transparent;
  cursor: pointer;
  color: inherit;
}

.toggle-chevron {
  color: var(--text-tertiary);
  transition: transform var(--transition);
}

.toggle-chevron.open {
  transform: rotate(180deg);
}

.solver-fields {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.field-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.field-label {
  font-size: 10px;
  color: var(--text-tertiary);
  font-weight: 400;
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}

.field-val {
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 500;
}

.field-inputs-triple {
  display: flex;
  align-items: center;
  gap: 4px;
}

.field-sep {
  color: var(--text-tertiary);
  font-size: 11px;
}

.field-input {
  width: 100%;
  min-width: 0;
  padding: 6px 8px;
  background: var(--bg-control);
  border: 1px solid var(--border-glass);
  border-radius: var(--radius-sm);
  color: var(--text-primary);
  font-family: var(--font-body);
  font-size: 12px;
  outline: none;
  transition: border-color var(--transition);
  -moz-appearance: textfield;
}

.field-input::-webkit-outer-spin-button,
.field-input::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.field-input:focus {
  border-color: rgba(59, 130, 246, 0.3);
}

.field-input-wide {
  max-width: 80px;
}

/* ============ DOF / FORCE CONFIG ============ */
.dof-toggles {
  display: flex;
  gap: 6px;
}

.dof-btn {
  flex: 1;
  padding: 8px 0;
  border: 1px solid var(--border-glass);
  border-radius: var(--radius-md);
  background: var(--bg-control);
  color: var(--text-tertiary);
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: all var(--transition);
}

.dof-btn:hover {
  color: var(--text-secondary);
}

.dof-btn.active { color: var(--accent); border-color: rgba(59, 130, 246, 0.5); background: rgba(59, 130, 246, 0.12); }
.dof-btn.active.x { color: #fca5a5; border-color: rgba(239, 68, 68, 0.5); background: rgba(239, 68, 68, 0.1); }
.dof-btn.active.y { color: #86efac; border-color: rgba(34, 197, 94, 0.5); background: rgba(34, 197, 94, 0.1); }
.dof-btn.active.z { color: #93c5fd; border-color: rgba(59, 130, 246, 0.5); background: rgba(59, 130, 246, 0.1); }

/* ============ FLOATING MARKER EDITOR ============ */
.float-panel {
  position: fixed;
  z-index: 300;
  transform: translate(18px, -50%);
  width: 200px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  background: var(--bg-glass);
  backdrop-filter: blur(var(--blur));
  -webkit-backdrop-filter: blur(var(--blur));
  border: 1px solid var(--border-glass);
  border-radius: var(--radius-md);
  box-shadow: 0 8px 30px rgba(0, 0, 0, 0.45);
}
.float-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.float-title {
  flex: 1;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}
.float-x {
  border: none;
  background: transparent;
  color: var(--text-tertiary);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  padding: 0 2px;
}
.float-x:hover { color: var(--text-primary); }
.float-sub {
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 1px;
  color: var(--text-tertiary);
}
.dof-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
}
.float-note {
  font-size: 9px;
  color: var(--text-tertiary);
  line-height: 1.4;
}
.float-remove {
  margin-top: 2px;
  padding: 7px;
  border: 1px solid rgba(239, 68, 68, 0.25);
  border-radius: var(--radius-sm);
  background: rgba(239, 68, 68, 0.08);
  color: var(--accent-rose);
  font-family: var(--font-body);
  font-size: 12px;
  cursor: pointer;
  transition: all var(--transition);
}
.float-remove:hover { background: rgba(239, 68, 68, 0.18); }

.field-hint {
  font-size: 10px;
  color: var(--text-tertiary);
  line-height: 1.5;
}

/* Per-marker cards */
.marker-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border-glass);
  border-left: 2px solid var(--border-glass);
  border-radius: var(--radius-md);
  background: var(--bg-control);
}
.marker-card.support { border-left-color: var(--accent-support); }
.marker-card.load { border-left-color: var(--accent-load); }

.card-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.card-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}
.card-dot.fixed { background: var(--accent-support); }
.card-dot.load { background: var(--accent-load); }
.card-title {
  flex: 1;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-primary);
}
.card-del {
  border: none;
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  font-size: 12px;
  line-height: 1;
  padding: 2px 4px;
  border-radius: 4px;
  transition: all var(--transition);
}
.card-del:hover { color: var(--accent-rose); background: rgba(239, 68, 68, 0.1); }

.card-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.card-row-label {
  font-size: 10px;
  color: var(--text-tertiary);
  min-width: 56px;
}
.card-mini {
  border: 1px solid var(--border-glass);
  background: transparent;
  color: var(--text-tertiary);
  font-size: 10px;
  font-family: var(--font-mono);
  padding: 4px 6px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: all var(--transition);
}
.card-mini:hover { color: var(--accent); border-color: rgba(59, 130, 246, 0.4); }

.inline-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 12px;
  border: 1px solid var(--border-glass);
  border-radius: var(--radius-md);
  background: var(--bg-control);
  color: var(--text-secondary);
  cursor: pointer;
  font-family: var(--font-body);
  font-size: 12px;
  transition: all var(--transition);
}

.inline-toggle.active {
  border-color: rgba(59, 130, 246, 0.4);
  color: var(--text-primary);
}

.inline-toggle .check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border: 1px solid var(--border-glass);
  border-radius: 4px;
  font-size: 11px;
  color: var(--accent);
}

.inline-toggle.active .check {
  border-color: var(--accent);
}

/* ============ BUTTONS ============ */
.actions {
  gap: 8px;
}

.btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  padding: 11px 16px;
  border: 1px solid var(--border-glass);
  border-radius: var(--radius-md);
  font-family: var(--font-body);
  font-size: 13px;
  font-weight: 400;
  cursor: pointer;
  transition: all var(--transition);
}

.btn-primary {
  background: linear-gradient(135deg, rgba(59, 130, 246, 0.12) 0%, rgba(59, 130, 246, 0.04) 100%);
  border-color: rgba(59, 130, 246, 0.2);
  color: var(--accent-cyan);
}

.btn-primary:hover:not(:disabled) {
  background: linear-gradient(135deg, rgba(59, 130, 246, 0.2) 0%, rgba(59, 130, 246, 0.08) 100%);
  border-color: rgba(59, 130, 246, 0.35);
  box-shadow: 0 0 20px rgba(59, 130, 246, 0.1);
}

.btn-primary:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.btn-cancel {
  background: linear-gradient(135deg, rgba(239, 68, 68, 0.12) 0%, rgba(239, 68, 68, 0.04) 100%);
  border-color: rgba(239, 68, 68, 0.2);
  color: var(--accent-rose);
}

.btn-cancel:hover {
  background: linear-gradient(135deg, rgba(239, 68, 68, 0.2) 0%, rgba(239, 68, 68, 0.08) 100%);
  border-color: rgba(239, 68, 68, 0.35);
}

.btn-ghost {
  background: transparent;
  color: var(--text-tertiary);
  border-color: transparent;
}

.btn-ghost:hover:not(:disabled) {
  color: var(--accent-rose);
  background: rgba(239, 68, 68, 0.06);
}

.btn-ghost:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

/* ============ PROGRESS ============ */
.progress-section {
  gap: 8px;
}

.progress-bar-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
}

.progress-bar {
  flex: 1;
  height: 4px;
  background: rgba(255, 255, 255, 0.06);
  border-radius: 2px;
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--accent-cyan), rgba(59, 130, 246, 0.6));
  border-radius: 2px;
  transition: width 0.3s ease;
}

.progress-label {
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 500;
  color: var(--accent);
  min-width: 36px;
  text-align: right;
}

.progress-stats {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.stat-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}

.stat-key {
  font-size: 10px;
  color: var(--text-tertiary);
  font-weight: 400;
}

.stat-val {
  font-size: 11px;
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

/* ============ ERROR ============ */
.error-msg {
  font-size: 11px;
  color: var(--accent-rose);
  padding: 8px 10px;
  background: rgba(239, 68, 68, 0.06);
  border: 1px solid rgba(239, 68, 68, 0.15);
  border-radius: var(--radius-sm);
}

/* ============ GRID TOGGLE ============ */
.grid-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid var(--border-glass);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  font-family: var(--font-body);
  font-size: 11px;
  letter-spacing: 0.5px;
  transition: all var(--transition);
}

.grid-toggle:hover {
  border-color: rgba(59, 130, 246, 0.15);
  color: var(--text-secondary);
}

.grid-toggle.active {
  border-color: rgba(59, 130, 246, 0.2);
  color: var(--accent-cyan);
  background: rgba(59, 130, 246, 0.04);
}

/* ============ EYE TOGGLES ============ */
.eye-toggles {
  display: flex;
  gap: 8px;
}

.eye-btn {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 10px 8px;
  border: 1px solid var(--border-glass);
  border-radius: var(--radius-md);
  background: var(--bg-control);
  cursor: pointer;
  transition: all var(--transition);
  color: var(--text-secondary);
}

.eye-btn:hover {
  border-color: rgba(59, 130, 246, 0.25);
  color: var(--text-primary);
}

.eye-btn.shut {
  color: var(--text-tertiary);
  opacity: 0.6;
}

.eye-btn.result-eye {
  color: var(--accent);
}

.eye-btn.result-eye.shut {
  color: var(--text-tertiary);
}

.eye-icon {
  width: 26px;
  height: 26px;
}

.eye-label {
  font-size: 9px;
  text-transform: uppercase;
  letter-spacing: 0.8px;
  font-weight: 500;
}

/* ============ HINT ============ */
.hint {
  margin-top: auto;
  padding-top: 16px;
  border-top: 1px solid var(--border-glass);
  font-size: 11px;
  color: var(--text-tertiary);
  line-height: 1.8;
  font-weight: 300;
}

/* ============ MODE BADGE (bottom center) ============ */
.mode-badge {
  position: absolute;
  bottom: 20px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 100;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 18px;
  background: var(--bg-glass);
  backdrop-filter: blur(var(--blur));
  -webkit-backdrop-filter: blur(var(--blur));
  border: 1px solid var(--border-glass);
  border-radius: var(--radius-pill);
  font-size: 11px;
  font-weight: 400;
  color: var(--text-secondary);
  letter-spacing: 0.5px;
  pointer-events: none;
  transition: all var(--transition);
}

.badge-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  animation: pulse-dot 2s ease-in-out infinite;
}

.badge-dot.fixed {
  background: var(--accent-purple);
  box-shadow: 0 0 6px var(--accent-purple);
}

.badge-dot.load {
  background: var(--accent-amber);
  box-shadow: 0 0 6px var(--accent-amber);
}

@keyframes pulse-dot {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.5; }
}
</style>
