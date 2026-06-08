import { defineStore } from 'pinia'
import { ref, shallowRef } from 'vue'
import * as THREE from 'three'

export interface Dof6 {
  dx: boolean
  dy: boolean
  dz: boolean
  rx: boolean
  ry: boolean
  rz: boolean
}

export function fullyFixed(): Dof6 {
  return { dx: true, dy: true, dz: true, rx: true, ry: true, rz: true }
}

export interface FixedSupport {
  id: string
  position: THREE.Vector3
  normal: THREE.Vector3
  dofs: Dof6   // constrained DOFs (rx/ry/rz only meaningful for shell/beam models)
}

export interface LoadVector {
  id: string
  position: THREE.Vector3
  direction: THREE.Vector3
  normal: THREE.Vector3   // surface normal at placement (for "reset to normal")
  magnitude: number
}

export interface SolverParams {
  nelx: number
  nely: number
  nelz: number
  penal: number
  rmin: number
  maxIterations: number
}

export interface OptimizationState {
  isRunning: boolean
  jobId: string | null
  progress: {
    iteration: number
    maxIterations: number
    objective: number
    volumeFraction: number
    change: number
    elapsedSeconds: number
  } | null
  error: string | null
  isComplete: boolean
}

export const useRitualStore = defineStore('ritual', () => {
  const mode = ref<'fixed' | 'load'>('fixed')
  const fixedSupports = ref<FixedSupport[]>([])
  const loadVectors = ref<LoadVector[]>([])
  const stlMesh = shallowRef<THREE.Mesh | null>(null)
  const volumeFraction = ref(0.3)

  const solverParams = ref<SolverParams>({
    nelx: 36,
    nely: 12,
    nelz: 8,
    penal: 3.0,
    rmin: 1.5,
    maxIterations: 50,
  })

  const optimization = ref<OptimizationState>({
    isRunning: false,
    jobId: null,
    progress: null,
    error: null,
    isComplete: false,
  })

  const stlArrayBuffer = shallowRef<ArrayBuffer | null>(null)

  let nextId = 0
  function genId() {
    return `marker-${nextId++}`
  }

  function setMode(m: 'fixed' | 'load') {
    mode.value = m
  }

  function addFixedSupport(position: THREE.Vector3, normal: THREE.Vector3, dofs?: Dof6): string {
    const id = genId()
    fixedSupports.value.push({
      id,
      position: position.clone(),
      normal: normal.clone(),
      dofs: dofs ? { ...dofs } : fullyFixed(),
    })
    return id
  }

  function addLoadVector(position: THREE.Vector3, direction: THREE.Vector3, magnitude = 1.0, normal?: THREE.Vector3): string {
    const id = genId()
    loadVectors.value.push({
      id,
      position: position.clone(),
      direction: direction.clone(),
      normal: (normal ?? direction).clone(),
      magnitude,
    })
    return id
  }

  function removeMarker(id: string) {
    const fi = fixedSupports.value.findIndex(s => s.id === id)
    if (fi !== -1) {
      fixedSupports.value.splice(fi, 1)
      return
    }
    const li = loadVectors.value.findIndex(l => l.id === id)
    if (li !== -1) {
      loadVectors.value.splice(li, 1)
    }
  }

  function clearAll() {
    fixedSupports.value = []
    loadVectors.value = []
  }

  function resetOptimization() {
    optimization.value = {
      isRunning: false,
      jobId: null,
      progress: null,
      error: null,
      isComplete: false,
    }
  }

  return {
    mode,
    fixedSupports,
    loadVectors,
    stlMesh,
    volumeFraction,
    solverParams,
    optimization,
    stlArrayBuffer,
    setMode,
    addFixedSupport,
    addLoadVector,
    removeMarker,
    clearAll,
    resetOptimization,
  }
})
