<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { useRitualStore } from '@/stores/ritual'

const store = useRitualStore()
const canvasContainer = ref<HTMLDivElement>()
const gizmoContainer = ref<HTMLDivElement>()

// Floating marker-editor UI: emit screen position of the selected marker
export interface MarkerUI { id: string; kind: 'support' | 'load'; x: number; y: number }
const emit = defineEmits<{ (e: 'markerui', value: MarkerUI | null): void }>()
let selectedMarkerId: string | null = null

let renderer: THREE.WebGLRenderer
let camera: THREE.PerspectiveCamera
let scene: THREE.Scene
let controls: OrbitControls
let raycaster: THREE.Raycaster
let mouse: THREE.Vector2
let animationId: number
let gridHelper: THREE.GridHelper

// Gizmo
let gizmoRenderer: THREE.WebGLRenderer
let gizmoScene: THREE.Scene
let gizmoCamera: THREE.OrthographicCamera
let gizmoCube: THREE.Mesh
let gizmoEdgeGlow: THREE.LineSegments
let gizmoRaycaster: THREE.Raycaster
let gizmoDragging = false
let gizmoDidDrag = false
let gizmoDragOffset = { x: 0, y: 0 }

// Track 3D objects mapped by marker ID
const markerObjects = new Map<string, THREE.Object3D>()
// Group for all markers so raycasting can check them
const markerGroup = new THREE.Group()
// The loaded STL mesh reference for raycasting
let loadedMesh: THREE.Mesh | null = null
// Result mesh overlay
let resultMesh: THREE.Mesh | null = null

// FE voxel density field (intermediate optimization view)
let voxelMesh: THREE.InstancedMesh | null = null
let voxelCenters: Float32Array | null = null   // [x,y,z] * count
let voxelCell: [number, number, number] = [0, 0, 0]
let voxelsVisible = true
const VOXEL_THRESHOLD = 0.12  // hide near-empty elements

function b64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64)
  const arr = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
  return arr
}
function b64ToFloat32(b64: string): Float32Array {
  const u8 = b64ToUint8(b64)
  return new Float32Array(u8.buffer, u8.byteOffset, u8.byteLength / 4)
}

function initScene() {
  const container = canvasContainer.value!
  const w = container.clientWidth
  const h = container.clientHeight

  // Renderer
  renderer = new THREE.WebGLRenderer({ antialias: true })
  renderer.setSize(w, h)
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.setClearColor(0x1a1d23)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.0
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  container.appendChild(renderer.domElement)

  // Scene
  scene = new THREE.Scene()
  scene.background = new THREE.Color(0x1a1d23)
  scene.add(markerGroup)

  // Environment map — adds subtle studio reflections to metallic PBR.
  // Guarded so a failure here can never break scene init.
  try {
    const pmrem = new THREE.PMREMGenerator(renderer)
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
  } catch (err) {
    console.warn('Environment map generation failed; continuing without IBL', err)
  }

  // Camera — Z-up world (3D-printing convention: build platform on XY plane)
  camera = new THREE.PerspectiveCamera(50, w / h, 0.1, 1000)
  camera.up.set(0, 0, 1)
  camera.position.set(6, -7, 5)

  // Controls (camera.up must be set before constructing for Z-up orbiting)
  controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true
  controls.dampingFactor = 0.08
  controls.target.set(0, 0, 0)
  // Keep the floating marker editor glued to its marker as the camera moves
  controls.addEventListener('change', () => { if (selectedMarkerId) emitMarkerUI() })

  // Lighting — clean neutral studio setup
  // Soft sky/ground ambient for even base illumination
  const hemi = new THREE.HemisphereLight(0xdfe6f0, 0x2a2e36, 0.9)
  scene.add(hemi)

  // Key light — main directional from above the platform (+Z), soft shadows
  const keyLight = new THREE.DirectionalLight(0xffffff, 2.0)
  keyLight.position.set(6, -6, 12)
  keyLight.castShadow = true
  keyLight.shadow.mapSize.width = 2048
  keyLight.shadow.mapSize.height = 2048
  keyLight.shadow.camera.near = 0.5
  keyLight.shadow.camera.far = 50
  keyLight.shadow.camera.left = -8
  keyLight.shadow.camera.right = 8
  keyLight.shadow.camera.top = 8
  keyLight.shadow.camera.bottom = -8
  keyLight.shadow.bias = -0.0004
  scene.add(keyLight)

  // Fill light — softens shadow side
  const fillLight = new THREE.DirectionalLight(0xffffff, 0.6)
  fillLight.position.set(-6, 3, 4)
  scene.add(fillLight)

  // Subtle blue rim for edge separation
  const rimLight = new THREE.DirectionalLight(0x3b82f6, 0.5)
  rimLight.position.set(-2, 6, 5)
  scene.add(rimLight)

  // Build platform grid (default off) — lies on the XY plane (Z-up)
  gridHelper = new THREE.GridHelper(20, 40, 0x3b82f6, 0x32363f)
  gridHelper.rotation.x = Math.PI / 2
  gridHelper.position.z = -0.01
  gridHelper.visible = false
  scene.add(gridHelper)

  // Raycaster
  raycaster = new THREE.Raycaster()
  mouse = new THREE.Vector2()

  // Events
  renderer.domElement.addEventListener('click', onClick)
  window.addEventListener('resize', onResize)

  // === Gizmo Cube ===
  initGizmo()
}

function makeGizmoFaceTexture(label: string): THREE.CanvasTexture {
  const size = 256
  const cx = size / 2, cy = size / 2
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')!

  // Flat face fill
  ctx.fillStyle = '#2c313a'
  ctx.fillRect(0, 0, size, size)

  // Inset border
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)'
  ctx.lineWidth = 4
  ctx.strokeRect(8, 8, size - 16, size - 16)

  // Clean label
  ctx.font = '600 56px Inter, system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = '#cfd4dc'
  ctx.fillText(label, cx, cy + 2)

  const tex = new THREE.CanvasTexture(canvas)
  tex.anisotropy = 4
  tex.needsUpdate = true
  return tex
}

function initGizmo() {
  const el = gizmoContainer.value!
  const size = 160

  gizmoRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
  gizmoRenderer.setSize(size, size)
  gizmoRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  gizmoRenderer.setClearColor(0x000000, 0)
  el.appendChild(gizmoRenderer.domElement)

  gizmoScene = new THREE.Scene()
  gizmoCamera = new THREE.OrthographicCamera(-2.2, 2.2, 2.2, -2.2, 0.1, 100)
  gizmoCamera.up.set(0, 0, 1)
  gizmoCamera.position.set(3, -3, 3)
  gizmoCamera.lookAt(0, 0, 0)

  // View-cube face labels for a Z-up world (BoxGeometry order: +X, -X, +Y, -Y, +Z, -Z)
  const faces = ['RIGHT', 'LEFT', 'BACK', 'FRONT', 'TOP', 'BOT']
  const materials = faces.map(label =>
    new THREE.MeshBasicMaterial({ map: makeGizmoFaceTexture(label) })
  )

  gizmoCube = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.6, 1.6), materials)
  gizmoScene.add(gizmoCube)

  // Subtle neutral edge outline for definition
  const edgesGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.62, 1.62, 1.62))
  const edgeMat = new THREE.LineBasicMaterial({
    color: 0x3b82f6,
    transparent: true,
    opacity: 0.5,
  })
  gizmoEdgeGlow = new THREE.LineSegments(edgesGeo, edgeMat)
  gizmoScene.add(gizmoEdgeGlow)

  gizmoScene.add(new THREE.AmbientLight(0xffffff, 1))

  gizmoRaycaster = new THREE.Raycaster()
  gizmoRenderer.domElement.addEventListener('click', onGizmoClick)

  // Dragging support
  el.addEventListener('mousedown', onGizmoDragStart)
  document.addEventListener('mousemove', onGizmoDragMove)
  document.addEventListener('mouseup', onGizmoDragEnd)
}

function onGizmoDragStart(event: MouseEvent) {
  const el = gizmoContainer.value!
  const rect = el.getBoundingClientRect()
  gizmoDragging = true
  gizmoDidDrag = false
  gizmoDragOffset.x = event.clientX - rect.left
  gizmoDragOffset.y = event.clientY - rect.top
  el.style.cursor = 'grabbing'
  event.preventDefault()
}

function onGizmoDragMove(event: MouseEvent) {
  if (!gizmoDragging) return
  gizmoDidDrag = true
  const el = gizmoContainer.value!
  const parent = el.parentElement!
  const parentRect = parent.getBoundingClientRect()
  let newLeft = event.clientX - parentRect.left - gizmoDragOffset.x
  let newTop = event.clientY - parentRect.top - gizmoDragOffset.y
  newLeft = Math.max(0, Math.min(parentRect.width - el.offsetWidth, newLeft))
  newTop = Math.max(0, Math.min(parentRect.height - el.offsetHeight, newTop))
  el.style.left = newLeft + 'px'
  el.style.top = newTop + 'px'
  el.style.right = 'auto'
}

function onGizmoDragEnd() {
  if (!gizmoDragging) return
  gizmoDragging = false
  const el = gizmoContainer.value
  if (el) el.style.cursor = 'grab'
}

function onGizmoClick(event: MouseEvent) {
  if (gizmoDidDrag) return  // Was a drag, not a click
  const rect = gizmoRenderer.domElement.getBoundingClientRect()
  const mouse2 = new THREE.Vector2(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1,
  )
  gizmoRaycaster.setFromCamera(mouse2, gizmoCamera)
  const hits = gizmoRaycaster.intersectObject(gizmoCube)
  if (hits.length === 0) return

  const faceIndex = hits[0].face!.materialIndex
  const dist = camera.position.distanceTo(controls.target)
  const target = controls.target.clone()

  // Snap camera to face direction (Z-up labels)
  const dirs: THREE.Vector3[] = [
    new THREE.Vector3(1, 0, 0),   // 0: +X (RIGHT)
    new THREE.Vector3(-1, 0, 0),  // 1: -X (LEFT)
    new THREE.Vector3(0, 1, 0),   // 2: +Y (BACK)
    new THREE.Vector3(0, -1, 0),  // 3: -Y (FRONT)
    new THREE.Vector3(0, 0, 1),   // 4: +Z (TOP)
    new THREE.Vector3(0, 0, -1),  // 5: -Z (BOT)
  ]
  const dir = dirs[faceIndex]
  const newPos = target.clone().addScaledVector(dir, dist)

  // Smooth transition
  const startPos = camera.position.clone()
  const startTime = performance.now()
  const duration = 400

  function animateSnap() {
    const t = Math.min((performance.now() - startTime) / duration, 1)
    const ease = 1 - Math.pow(1 - t, 3) // easeOutCubic
    camera.position.lerpVectors(startPos, newPos, ease)
    camera.lookAt(target)
    controls.update()
    if (t < 1) requestAnimationFrame(animateSnap)
  }
  animateSnap()
}

function onResize() {
  const container = canvasContainer.value
  if (!container) return
  const w = container.clientWidth
  const h = container.clientHeight
  camera.aspect = w / h
  camera.updateProjectionMatrix()
  renderer.setSize(w, h)
  if (selectedMarkerId) emitMarkerUI()
}

function onClick(event: MouseEvent) {
  if (!loadedMesh) return

  const rect = renderer.domElement.getBoundingClientRect()
  mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
  mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1

  raycaster.setFromCamera(mouse, camera)

  // Click an existing marker -> select it (opens the floating editor)
  const markerHits = raycaster.intersectObjects(markerGroup.children, true)
  if (markerHits.length > 0) {
    let obj: THREE.Object3D | null = markerHits[0].object
    while (obj && obj.parent !== markerGroup) obj = obj.parent
    const markerId = obj?.userData.markerId as string | undefined
    if (markerId) {
      selectMarker(markerId)
      return
    }
  }

  // Click the model surface -> place a new marker and select it
  const meshHits = raycaster.intersectObject(loadedMesh, false)
  if (meshHits.length === 0) {
    selectMarker(null) // clicked empty space -> close editor
    return
  }

  const hit = meshHits[0]
  const position = hit.point.clone()
  const normal = hit.face!.normal.clone()
  normal.transformDirection(loadedMesh.matrixWorld)

  const id = store.mode === 'fixed' ? spawnSupport(position, normal) : spawnLoad(position, normal)
  selectMarker(id)
}

// --- floating marker editor: selection + screen projection ---
function markerWorldPos(id: string): THREE.Vector3 | null {
  const s = store.fixedSupports.find(s => s.id === id)
  if (s) return s.position
  const l = store.loadVectors.find(l => l.id === id)
  return l ? l.position : null
}

function emitMarkerUI() {
  if (!selectedMarkerId) { emit('markerui', null); return }
  const pos = markerWorldPos(selectedMarkerId)
  if (!pos) { emit('markerui', null); return }
  const kind: 'support' | 'load' =
    store.fixedSupports.some(s => s.id === selectedMarkerId) ? 'support' : 'load'
  const rect = renderer.domElement.getBoundingClientRect()
  const v = pos.clone().project(camera)
  emit('markerui', {
    id: selectedMarkerId,
    kind,
    x: (v.x * 0.5 + 0.5) * rect.width + rect.left,
    y: (-v.y * 0.5 + 0.5) * rect.height + rect.top,
  })
}

function selectMarker(id: string | null) {
  selectedMarkerId = id
  emitMarkerUI()
}

// --- placement: create the store entry (defaults), then build its glyph ---
function spawnSupport(position: THREE.Vector3, normal: THREE.Vector3): string {
  const id = store.addFixedSupport(position, normal)
  const s = store.fixedSupports.find(s => s.id === id)
  if (s) buildSupportGlyph(s)
  return id
}

function spawnLoad(position: THREE.Vector3, normal: THREE.Vector3): string {
  const dir = normal.clone().normalize()
  const id = store.addLoadVector(position, dir, 1.0, normal)
  const l = store.loadVectors.find(l => l.id === id)
  if (l) buildLoadGlyph(l)
  return id
}

function buildSupportGlyph(s: { id: string; position: THREE.Vector3; normal: THREE.Vector3; dofs: { dx: boolean; dy: boolean; dz: boolean } }) {
  // Fixed support glyph: cone (apex on surface) + footing disc — emerald
  const group = new THREE.Group()
  group.userData.markerId = s.id

  const axis = s.normal.clone().normalize()
  const coneHeight = 0.22
  const coneRadius = 0.1
  const orient = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    axis.clone().negate(),
  )
  const mat = new THREE.MeshStandardMaterial({ color: 0x10b981, metalness: 0.25, roughness: 0.45 })

  const cone = new THREE.Mesh(new THREE.ConeGeometry(coneRadius, coneHeight, 24), mat)
  cone.quaternion.copy(orient)
  cone.position.copy(s.position).addScaledVector(axis, coneHeight / 2)
  cone.castShadow = true
  group.add(cone)

  const disc = new THREE.Mesh(new THREE.CylinderGeometry(coneRadius * 1.5, coneRadius * 1.5, 0.025, 24), mat)
  disc.quaternion.copy(orient)
  disc.position.copy(s.position).addScaledVector(axis, coneHeight)
  disc.castShadow = true
  group.add(disc)

  // Constrained translational-DOF indicators (X=red, Y=green, Z=blue)
  const axisDefs: [boolean, THREE.Vector3, number][] = [
    [s.dofs.dx, new THREE.Vector3(1, 0, 0), 0xef4444],
    [s.dofs.dy, new THREE.Vector3(0, 1, 0), 0x22c55e],
    [s.dofs.dz, new THREE.Vector3(0, 0, 1), 0x3b82f6],
  ]
  for (const [on, dir, color] of axisDefs) {
    if (!on) continue
    const barMat = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.4, metalness: 0.1, roughness: 0.6 })
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.18, 8), barMat)
    bar.quaternion.copy(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir))
    bar.position.copy(s.position)
    group.add(bar)
  }

  markerGroup.add(group)
  markerObjects.set(s.id, group)
}

function buildLoadGlyph(l: { id: string; position: THREE.Vector3; direction: THREE.Vector3; magnitude: number }) {
  // Load glyph: arrow along the force direction + base node — amber
  const group = new THREE.Group()
  group.userData.markerId = l.id

  const dir = l.direction.clone()
  if (dir.lengthSq() < 1e-9) dir.set(0, 0, -1)
  dir.normalize()

  const mat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.25, roughness: 0.5 })
  const node = new THREE.Mesh(new THREE.SphereGeometry(0.045, 16, 16), mat)
  node.position.copy(l.position)
  node.castShadow = true
  group.add(node)

  // Arrow length scales mildly with magnitude (clamped for sane sizes)
  const len = 0.4 + Math.min(Math.abs(l.magnitude), 5) * 0.08
  const arrow = new THREE.ArrowHelper(dir, l.position.clone(), len, 0xf59e0b, 0.14, 0.08)
  group.add(arrow)

  markerGroup.add(group)
  markerObjects.set(l.id, group)
}

function removeMarkerById(id: string) {
  const obj = markerObjects.get(id)
  if (obj) {
    markerGroup.remove(obj)
    disposeObject(obj)
    markerObjects.delete(id)
  }
  store.removeMarker(id)
  if (selectedMarkerId === id) selectMarker(null)
}

function rebuildMarker(id: string) {
  const obj = markerObjects.get(id)
  if (obj) {
    markerGroup.remove(obj)
    disposeObject(obj)
    markerObjects.delete(id)
  }
  const s = store.fixedSupports.find(s => s.id === id)
  if (s) { buildSupportGlyph(s); return }
  const l = store.loadVectors.find(l => l.id === id)
  if (l) buildLoadGlyph(l)
}

function disposeObject(obj: THREE.Object3D) {
  obj.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.geometry.dispose()
      if (Array.isArray(child.material)) {
        child.material.forEach(m => m.dispose())
      } else {
        child.material.dispose()
      }
    }
  })
}

function animate() {
  animationId = requestAnimationFrame(animate)

  controls.update()

  renderer.render(scene, camera)

  // Sync gizmo cube orientation with the camera
  if (gizmoCube && gizmoCamera) {
    gizmoCube.quaternion.copy(camera.quaternion).invert()
    gizmoEdgeGlow.quaternion.copy(gizmoCube.quaternion)
    gizmoRenderer.render(gizmoScene, gizmoCamera)
  }
}

function createModelMaterial(variant: 'primary' | 'result'): THREE.MeshStandardMaterial {
  const isPrimary = variant === 'primary'
  // Clean neutral engineering material: satin light alloy (primary),
  // blue-tinted alloy for the optimized result. Low metalness so the model
  // is clearly lit by direct lights even without an environment map.
  return new THREE.MeshStandardMaterial({
    color: isPrimary ? 0x9aa3ad : 0x6fa0e0,
    metalness: 0.15,
    roughness: 0.6,
    flatShading: false,
  })
}

// Target total element count — keeps cubic cells from exploding on bulky models
const GRID_ELEMENT_BUDGET = 12000

function autoSizeGrid(sx: number, sy: number, sz: number) {
  const vol = sx * sy * sz
  if (vol <= 0) return
  const cell = Math.cbrt(vol / GRID_ELEMENT_BUDGET)
  const clamp = (n: number) => Math.max(4, Math.min(200, Math.round(n / cell)))
  store.solverParams.nelx = clamp(sx)
  store.solverParams.nely = clamp(sy)
  store.solverParams.nelz = clamp(sz)
}

function loadSTL(file: File) {
  const reader = new FileReader()
  reader.onload = (e) => {
    const arrayBuffer = e.target!.result as ArrayBuffer
    // Save raw bytes for sending to server
    store.stlArrayBuffer = arrayBuffer.slice(0)

    const loader = new STLLoader()
    const geometry = loader.parse(arrayBuffer)

    // Remove old mesh
    if (loadedMesh) {
      scene.remove(loadedMesh)
      disposeObject(loadedMesh)
    }

    // Center and scale
    geometry.computeBoundingBox()
    const box = geometry.boundingBox!
    const center = new THREE.Vector3()
    box.getCenter(center)
    geometry.translate(-center.x, -center.y, -center.z)

    const size = new THREE.Vector3()
    box.getSize(size)
    const maxDim = Math.max(size.x, size.y, size.z)
    const scale = 3.0 / maxDim
    geometry.scale(scale, scale, scale)

    // Auto-size the FE grid so cells come out (near-)cubic by default:
    // pick a uniform cell edge from a fixed element budget, then derive
    // nelx/nely/nelz proportional to the scaled bounding box.
    autoSizeGrid(size.x * scale, size.y * scale, size.z * scale)

    // Re-center so the model sits on the build platform (Z-up: rest on z = 0)
    geometry.computeBoundingBox()
    const newBox = geometry.boundingBox!
    geometry.translate(0, 0, -newBox.min.z)

    const material = createModelMaterial('primary')

    geometry.computeVertexNormals()
    loadedMesh = new THREE.Mesh(geometry, material)
    loadedMesh.castShadow = true
    loadedMesh.receiveShadow = true
    scene.add(loadedMesh)
    store.stlMesh = loadedMesh

    // Clear existing markers + stale voxels when loading a new mesh
    clearMarkers()
    clearVoxels()

    // Look at the model's vertical (Z) centre — newBox is already scaled
    controls.target.set(0, 0, (newBox.max.z - newBox.min.z) * 0.5)
    controls.update()
  }
  reader.readAsArrayBuffer(file)
}

function clearMarkers() {
  markerObjects.forEach((obj) => {
    markerGroup.remove(obj)
    disposeObject(obj)
  })
  markerObjects.clear()
  store.clearAll()
  selectMarker(null)
}

function displayResult(buffer: ArrayBuffer) {
  // Remove old result if any
  clearResult()

  const loader = new STLLoader()
  const geometry = loader.parse(buffer)
  geometry.computeVertexNormals()

  const material = createModelMaterial('result')

  resultMesh = new THREE.Mesh(geometry, material)
  resultMesh.castShadow = true
  resultMesh.receiveShadow = true
  scene.add(resultMesh)

  // Fade original mesh back so the optimized result reads clearly
  if (loadedMesh) {
    const mat = loadedMesh.material as THREE.MeshStandardMaterial
    mat.transparent = true
    mat.opacity = 0.18
    mat.needsUpdate = true
  }
}

function clearResult() {
  if (resultMesh) {
    scene.remove(resultMesh)
    disposeObject(resultMesh)
    resultMesh = null
  }
  // Restore original mesh opacity
  if (loadedMesh) {
    const mat = loadedMesh.material as THREE.MeshStandardMaterial
    mat.transparent = false
    mat.opacity = 1.0
    mat.needsUpdate = true
  }
}

function toggleOriginal(visible: boolean) {
  if (loadedMesh) loadedMesh.visible = visible
}

function toggleResult(visible: boolean) {
  if (resultMesh) resultMesh.visible = visible
}

function toggleGrid(visible: boolean) {
  if (gridHelper) gridHelper.visible = visible
}

// ============ FE VOXEL DENSITY FIELD ============
function handleVoxelMessage(data: any) {
  if (data.type === 'grid') setupVoxelGrid(data)
  else if (data.type === 'voxels') updateVoxelDensity(data)
}

function setupVoxelGrid(meta: { cell: [number, number, number]; centers: string; count: number }) {
  clearVoxels()
  voxelCenters = b64ToFloat32(meta.centers)
  voxelCell = meta.cell

  // Unit box scaled to full cell size per-instance -> tightly packed grid
  const geo = new THREE.BoxGeometry(1, 1, 1)
  const mat = new THREE.MeshStandardMaterial({
    metalness: 0.0,
    roughness: 0.9,
    flatShading: true,
  })
  voxelMesh = new THREE.InstancedMesh(geo, mat, meta.count)
  voxelMesh.count = 0
  voxelMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  voxelMesh.visible = voxelsVisible
  scene.add(voxelMesh)
}

const _vm = new THREE.Matrix4()
const _vp = new THREE.Vector3()
const _vq = new THREE.Quaternion()
const _vs = new THREE.Vector3()
const _vc = new THREE.Color()

function updateVoxelDensity(frame: { density: string }) {
  if (!voxelMesh || !voxelCenters) return
  const density = b64ToUint8(frame.density)
  const [cx, cy, cz] = voxelCell
  let k = 0
  for (let i = 0; i < density.length; i++) {
    const d = density[i] / 255
    if (d < VOXEL_THRESHOLD) continue
    _vp.set(voxelCenters[i * 3], voxelCenters[i * 3 + 1], voxelCenters[i * 3 + 2])
    // Full cell size -> elements sit flush against their neighbours
    _vs.set(cx, cy, cz)
    _vm.compose(_vp, _vq, _vs)
    voxelMesh.setMatrixAt(k, _vm)
    // Density -> colour ramp: dark blue (low) -> cyan -> yellow (high)
    _vc.setHSL(0.66 - d * 0.5, 0.85, 0.3 + d * 0.32)
    voxelMesh.setColorAt(k, _vc)
    k++
  }
  voxelMesh.count = k
  voxelMesh.instanceMatrix.needsUpdate = true
  if (voxelMesh.instanceColor) voxelMesh.instanceColor.needsUpdate = true
}

function clearVoxels() {
  if (voxelMesh) {
    scene.remove(voxelMesh)
    voxelMesh.geometry.dispose()
    ;(voxelMesh.material as THREE.Material).dispose()
    voxelMesh.dispose()
    voxelMesh = null
  }
  voxelCenters = null
}

function toggleVoxels(visible: boolean) {
  voxelsVisible = visible
  if (voxelMesh) voxelMesh.visible = visible
}

// Expose for parent
defineExpose({
  loadSTL, clearMarkers, displayResult, clearResult,
  toggleOriginal, toggleResult, toggleGrid,
  handleVoxelMessage, clearVoxels, toggleVoxels,
  rebuildMarker, removeMarkerById,
})

const initError = ref<string>('')

onMounted(() => {
  try {
    initScene()
    animate()
  } catch (err) {
    initError.value = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err)
    console.error('AbyssCanvas init failed:', err)
  }
})

onBeforeUnmount(() => {
  cancelAnimationFrame(animationId)
  renderer.domElement.removeEventListener('click', onClick)
  window.removeEventListener('resize', onResize)

  // Dispose everything
  markerObjects.forEach((obj) => disposeObject(obj))
  markerObjects.clear()
  if (loadedMesh) disposeObject(loadedMesh)
  clearVoxels()
  renderer.dispose()
  gizmoRenderer?.domElement.removeEventListener('click', onGizmoClick)
  gizmoContainer.value?.removeEventListener('mousedown', onGizmoDragStart)
  document.removeEventListener('mousemove', onGizmoDragMove)
  document.removeEventListener('mouseup', onGizmoDragEnd)
  gizmoRenderer?.dispose()
})
</script>

<template>
  <div ref="canvasContainer" class="abyss-canvas">
    <div ref="gizmoContainer" class="gizmo-wrap"></div>
    <pre v-if="initError" class="init-error">{{ initError }}</pre>
  </div>
</template>

<style scoped>
.abyss-canvas {
  width: 100%;
  height: 100%;
  overflow: hidden;
}
.abyss-canvas canvas {
  display: block;
}
.init-error {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  max-width: 70%;
  max-height: 70%;
  overflow: auto;
  padding: 16px 20px;
  background: rgba(239, 68, 68, 0.12);
  border: 1px solid rgba(239, 68, 68, 0.4);
  border-radius: 8px;
  color: #fca5a5;
  font-family: 'JetBrains Mono', monospace;
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  z-index: 50;
}
.gizmo-wrap {
  position: absolute;
  top: 16px;
  right: 16px;
  width: 160px;
  height: 160px;
  overflow: visible;
  background: transparent;
  cursor: grab;
  z-index: 10;
  user-select: none;
}
</style>
