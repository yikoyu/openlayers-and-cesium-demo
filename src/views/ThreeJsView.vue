<template>
  <div class="three-page">
    <header class="topbar">
      <h1>Three.js 练习场（GLB 模型）</h1>
      <div class="meta">
        <span class="status-tag" :class="loadState">{{ statusText }}</span>
        <span>模型: iphone-17-pro-max.glb</span>
        <span>控制: 左键旋转 / 右键平移 / 滚轮缩放</span>
      </div>
    </header>

    <main class="viewer-wrap">
      <div ref="canvasHostRef" class="canvas-host"></div>

      <div v-if="loadState !== 'ready'" class="floating-tip">
        <p v-if="loadState === 'loading'">模型加载中 {{ loadingProgress }}%</p>
        <p v-else-if="loadState === 'error'">模型加载失败：{{ errorMessage }}</p>
        <p v-else>等待初始化 Three.js 场景...</p>
      </div>
    </main>
  </div>
</template>

<script lang="ts" setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

/** 资源加载状态。 */
type LoadState = 'idle' | 'loading' | 'ready' | 'error'

/** 模型文件 URL。 */
const MODEL_URL = new URL('../assets/iphone-17-pro-max.glb', import.meta.url).href

const canvasHostRef = ref<HTMLDivElement | null>(null)
const loadState = ref<LoadState>('idle')
const loadingProgress = ref(0)
const errorMessage = ref('')

const statusText = computed(() => {
  if (loadState.value === 'loading') return '加载中'
  if (loadState.value === 'ready') return '已就绪'
  if (loadState.value === 'error') return '加载失败'
  return '未启动'
})

let scene: THREE.Scene | null = null
let camera: THREE.PerspectiveCamera | null = null
let renderer: THREE.WebGLRenderer | null = null
let controls: OrbitControls | null = null
let resizeObserver: ResizeObserver | null = null
let frameId: number | null = null
let loadedModel: THREE.Object3D | null = null

/**
 * 构建 Three.js 渲染器并挂载到容器中。
 * @param host 画布挂载容器。
 */
function createRenderer(host: HTMLDivElement): THREE.WebGLRenderer {
  const nextRenderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
  })
  nextRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  nextRenderer.setSize(host.clientWidth, host.clientHeight)
  nextRenderer.outputColorSpace = THREE.SRGBColorSpace
  nextRenderer.toneMapping = THREE.ACESFilmicToneMapping
  host.appendChild(nextRenderer.domElement)
  return nextRenderer
}

/**
 * 创建透视相机。
 * @param host 画布挂载容器。
 */
function createCamera(host: HTMLDivElement): THREE.PerspectiveCamera {
  const width = Math.max(host.clientWidth, 1)
  const height = Math.max(host.clientHeight, 1)
  const nextCamera = new THREE.PerspectiveCamera(50, width / height, 0.1, 2000)
  nextCamera.position.set(1.8, 1.2, 2.4)
  return nextCamera
}

/**
 * 构建默认灯光和辅助网格。
 * @param targetScene 目标场景。
 */
function setupEnvironment(targetScene: THREE.Scene): void {
  targetScene.background = new THREE.Color('#f1f5f9')

  const hemisphereLight = new THREE.HemisphereLight('#ffffff', '#94a3b8', 1.15)
  targetScene.add(hemisphereLight)

  const directionalLight = new THREE.DirectionalLight('#ffffff', 1.1)
  directionalLight.position.set(3, 5, 4)
  targetScene.add(directionalLight)

  const fillLight = new THREE.DirectionalLight('#dbeafe', 0.55)
  fillLight.position.set(-4, 1.5, -2.5)
  targetScene.add(fillLight)

  const gridHelper = new THREE.GridHelper(2.2, 24, '#94a3b8', '#dbe2ea')
  gridHelper.position.y = -0.001
  targetScene.add(gridHelper)
}

/**
 * 加载 glb 模型。
 * @param modelUrl 模型地址。
 */
function loadModel(modelUrl: string): Promise<THREE.Object3D> {
  const loader = new GLTFLoader()

  return new Promise((resolve, reject) => {
    loader.load(
      modelUrl,
      (gltf) => {
        resolve(gltf.scene)
      },
      (event) => {
        if (event.total > 0) {
          loadingProgress.value = Math.round((event.loaded / event.total) * 100)
        }
      },
      (error) => {
        reject(error)
      },
    )
  })
}

/**
 * 根据模型包围盒自动摆放相机和控制器目标点。
 * @param model 已加载模型。
 * @param nextCamera 透视相机。
 * @param nextControls 轨道控制器。
 */
function fitCameraToModel(
  model: THREE.Object3D,
  nextCamera: THREE.PerspectiveCamera,
  nextControls: OrbitControls,
): void {
  const box = new THREE.Box3().setFromObject(model)
  const center = box.getCenter(new THREE.Vector3())
  const size = box.getSize(new THREE.Vector3())

  const maxSize = Math.max(size.x, size.y, size.z)
  const fitHeightDistance = maxSize / (2 * Math.tan(THREE.MathUtils.degToRad(nextCamera.fov * 0.5)))
  const distance = fitHeightDistance * 1.45

  nextCamera.near = Math.max(distance / 150, 0.01)
  nextCamera.far = distance * 120
  nextCamera.position.set(center.x + distance * 0.85, center.y + distance * 0.35, center.z + distance)
  nextCamera.updateProjectionMatrix()

  nextControls.target.copy(center)
  nextControls.maxDistance = distance * 4
  nextControls.minDistance = distance * 0.25
  nextControls.update()
}

/**
 * 响应容器尺寸变化，刷新渲染器和相机比例。
 */
function handleResize(): void {
  if (!canvasHostRef.value || !camera || !renderer) return

  const width = Math.max(canvasHostRef.value.clientWidth, 1)
  const height = Math.max(canvasHostRef.value.clientHeight, 1)

  camera.aspect = width / height
  camera.updateProjectionMatrix()
  renderer.setSize(width, height, false)
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
}

/**
 * 启动渲染循环。
 */
function startRenderLoop(): void {
  if (!scene || !camera || !renderer || !controls) return

  const activeScene = scene
  const activeCamera = camera
  const activeRenderer = renderer

  const tick = () => {
    controls?.update()
    activeRenderer.render(activeScene, activeCamera)
    frameId = window.requestAnimationFrame(tick)
  }

  frameId = window.requestAnimationFrame(tick)
}

/**
 * 初始化 Three.js 场景并加载模型。
 */
async function initializeThree(): Promise<void> {
  if (!canvasHostRef.value) return

  loadState.value = 'loading'
  loadingProgress.value = 0
  errorMessage.value = ''

  const host = canvasHostRef.value
  scene = new THREE.Scene()
  camera = createCamera(host)
  renderer = createRenderer(host)
  controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true
  controls.dampingFactor = 0.06

  setupEnvironment(scene)

  try {
    const model = await loadModel(MODEL_URL)
    loadedModel = model
    scene.add(model)
    fitCameraToModel(model, camera, controls)
    loadState.value = 'ready'
  } catch (error) {
    loadState.value = 'error'
    errorMessage.value = error instanceof Error ? error.message : '未知错误'
  }

  if (!renderer || !canvasHostRef.value) return

  resizeObserver = new ResizeObserver(() => {
    handleResize()
  })
  resizeObserver.observe(canvasHostRef.value)

  handleResize()
  startRenderLoop()
}

/**
 * 释放对象内的几何体、材质和纹理资源。
 * @param root 需要清理的对象。
 */
function disposeObjectResources(root: THREE.Object3D): void {
  root.traverse((child) => {
    const mesh = child as THREE.Mesh
    if (!mesh.geometry && !mesh.material) return

    mesh.geometry?.dispose()
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    for (const material of materials) {
      if (!material) continue

      const materialRecord = material as unknown as Record<string, unknown>
      for (const value of Object.values(materialRecord)) {
        if (value instanceof THREE.Texture) {
          value.dispose()
        }
      }

      material.dispose()
    }
  })
}

/**
 * 销毁场景与监听，避免路由切换时内存泄漏。
 */
function disposeThree(): void {
  if (frameId !== null) {
    window.cancelAnimationFrame(frameId)
    frameId = null
  }

  resizeObserver?.disconnect()
  resizeObserver = null

  controls?.dispose()
  controls = null

  if (scene) {
    if (loadedModel) {
      disposeObjectResources(loadedModel)
      scene.remove(loadedModel)
    }

    scene.traverse((child) => {
      if (child.type === 'GridHelper') {
        const grid = child as THREE.GridHelper
        grid.geometry.dispose()
        const material = grid.material
        if (Array.isArray(material)) {
          for (const item of material) item.dispose()
        } else {
          material.dispose()
        }
      }
    })
  }

  loadedModel = null
  scene = null
  camera = null

  if (renderer) {
    renderer.dispose()
    renderer.forceContextLoss()
    renderer.domElement.remove()
  }
  renderer = null
}

onMounted(() => {
  void initializeThree()
})

onUnmounted(() => {
  disposeThree()
})
</script>

<style scoped>
.three-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: radial-gradient(circle at top left, #f8fbff 0%, #edf3fb 42%, #e4ebf6 100%);
}

.topbar {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  padding: 16px 20px;
  border-bottom: 1px solid #dbe4ef;
  background: #ffffff;
}

.topbar h1 {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  color: #1e293b;
}

.meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  color: #334155;
  font-size: 13px;
}

.status-tag {
  border-radius: 999px;
  padding: 3px 10px;
  font-weight: 600;
  border: 1px solid transparent;
}

.status-tag.idle {
  color: #334155;
  background: #f1f5f9;
  border-color: #cbd5e1;
}

.status-tag.loading {
  color: #854d0e;
  background-color: #fef3c7;
  border-color: #fde68a;
}

.status-tag.ready {
  color: #166534;
  background-color: #dcfce7;
  border-color: #86efac;
}

.status-tag.error {
  color: #991b1b;
  background-color: #fee2e2;
  border-color: #fecaca;
}

.viewer-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  padding: 12px;
}

.canvas-host {
  width: 100%;
  height: 100%;
  min-height: 460px;
  border: 1px solid #dbe4ef;
  border-radius: 14px;
  overflow: hidden;
  box-shadow: 0 10px 24px rgb(15 23 42 / 0.08);
  background: linear-gradient(180deg, #f8fafc 0%, #eff4fb 100%);
}

.floating-tip {
  position: absolute;
  left: 24px;
  top: 24px;
  max-width: 320px;
  border-radius: 10px;
  border: 1px solid #cbd5e1;
  background: rgb(248 250 252 / 0.92);
  color: #334155;
  font-size: 12px;
  line-height: 1.5;
  padding: 9px 12px;
}

.floating-tip p {
  margin: 0;
}

@media (max-width: 1024px) {
  .topbar {
    flex-direction: column;
    gap: 10px;
  }
}
</style>
