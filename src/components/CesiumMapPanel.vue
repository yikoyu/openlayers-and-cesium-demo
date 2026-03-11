<template>
  <section class="map-section">
    <div ref="mapRef" class="map"></div>

    <div class="track-tip">
      3D 轨迹线已开启（最近 {{ MAX_TRAIL_POINTS }} 个采样点）
      <span class="mode">底图：{{ hasTdtToken ? '天地图' : 'OSM 回退' }}</span>
    </div>

    <div v-if="!hasTdtToken" class="token-tip">
      未检测到 <code>VITE_TDT_KEY</code>，Cesium 已自动回退为 OSM 底图。
    </div>

    <div v-if="errorMessage" class="error-tip">OpenSky 请求失败：{{ errorMessage }}</div>
  </section>
</template>

<script lang="ts" setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  Cartesian2,
  Cartesian3,
  Color,
  ColorMaterialProperty,
  ConstantPositionProperty,
  ConstantProperty,
  defined,
  Entity,
  LabelStyle,
  OpenStreetMapImageryProvider,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  UrlTemplateImageryProvider,
  Viewer,
  WebMercatorTilingScheme,
  VerticalOrigin,
  Math as CesiumMath,
} from 'cesium'
import 'cesium/Build/Cesium/Widgets/widgets.css'
import type { FlightInfo } from '../composables/useOpenSkyFlights'

interface CesiumMapPanelProps {
  flights: FlightInfo[]
  activeFlightId: string
  selectedFlight: FlightInfo | null
  errorMessage: string
  tdtToken: string
}

const props = defineProps<CesiumMapPanelProps>()

const emit = defineEmits<{
  (event: 'select-flight', flight: FlightInfo): void
}>()

/** 轨迹最多保留的采样点数量。 */
const MAX_TRAIL_POINTS = 20
/** 相邻轨迹采样点最小距离（米），用于避免噪音点。 */
const MIN_TRAIL_SEGMENT_METERS = 1200

const mapRef = ref<HTMLDivElement | null>(null)
const hasTdtToken = computed(() => props.tdtToken.trim().length > 0)

let viewer: Viewer | null = null
let clickHandler: ScreenSpaceEventHandler | null = null

/** 航班实体索引：flight id -> 飞机点位实体。 */
const flightEntityIndex = new Map<string, Entity>()
/** 轨迹实体索引：flight id -> 折线实体。 */
const trailEntityIndex = new Map<string, Entity>()
/** 轨迹历史索引：flight id -> 历史位置数组。 */
const trailHistoryIndex = new Map<string, Cartesian3[]>()

/**
 * 创建天地图影像提供器。
 * @param layerType 图层类型：`img_w`(影像底图) 或 `cia_w`(中文注记)。
 */
function createTiandituProvider(layerType: 'img_w' | 'cia_w'): UrlTemplateImageryProvider {
  return new UrlTemplateImageryProvider({
    url: `https://t0.tianditu.gov.cn/DataServer?T=${layerType}&x={x}&y={y}&l={z}&tk=${props.tdtToken}`,
    tilingScheme: new WebMercatorTilingScheme(),
    minimumLevel: 1,
    maximumLevel: 18,
  })
}

/**
 * 根据配置加载底图。
 * - 有天地图 token：使用天地图影像 + 注记
 * - 无 token：回退到 OSM，保证 demo 可运行
 */
function loadBaseLayers(): void {
  if (!viewer) return

  viewer.imageryLayers.removeAll()

  if (hasTdtToken.value) {
    viewer.imageryLayers.addImageryProvider(createTiandituProvider('img_w'))
    viewer.imageryLayers.addImageryProvider(createTiandituProvider('cia_w'))
    return
  }

  viewer.imageryLayers.addImageryProvider(
    new OpenStreetMapImageryProvider({ url: 'https://tile.openstreetmap.org/' }),
  )
}

/**
 * 从 Cesium 实体中提取航班 ID。
 * @param entity 被点击的 Cesium 实体。
 * @returns 航班 ID；无法识别时返回空字符串。
 */
function extractFlightId(entity: Entity): string {
  const rawId = typeof entity.id === 'string' ? entity.id : ''

  if (rawId.startsWith('flight-')) return rawId.slice('flight-'.length)
  if (rawId.startsWith('track-')) return rawId.slice('track-'.length)

  return ''
}

/**
 * 绑定地图点击事件：点击点位或轨迹后，通知父组件选中对应航班。
 */
function bindClickHandler(): void {
  if (!viewer) return

  clickHandler = new ScreenSpaceEventHandler(viewer.scene.canvas)
  clickHandler.setInputAction((event: { position: Cartesian2 }) => {
    if (!viewer) return

    const picked = viewer.scene.pick(event.position)
    if (!defined(picked) || !defined(picked.id)) return

    const pickedEntity = picked.id as Entity
    const flightId = extractFlightId(pickedEntity)
    if (!flightId) return

    const flight = props.flights.find((item) => item.id === flightId)
    if (flight) {
      emit('select-flight', flight)
    }
  }, ScreenSpaceEventType.LEFT_CLICK)
}

/**
 * 初始化 Cesium 3D 地图。
 * - 不依赖 Cesium Ion
 * - 关闭不必要控件，保持学习示例简洁
 */
function initializeViewer(): void {
  if (!mapRef.value) return

  viewer = new Viewer(mapRef.value, {
    animation: false,
    timeline: false,
    baseLayerPicker: false,
    geocoder: false,
    homeButton: true,
    fullscreenButton: false,
    navigationHelpButton: false,
    sceneModePicker: false,
    infoBox: false,
    selectionIndicator: false,
    shouldAnimate: true,
  })

  loadBaseLayers()

  viewer.camera.flyTo({
    destination: Cartesian3.fromDegrees(10, 20, 22000000),
    duration: 0,
  })

  bindClickHandler()
}

/**
 * 计算两个三维点的空间距离（米）。
 * @param from 起点。
 * @param to 终点。
 */
function distanceMeters(from: Cartesian3, to: Cartesian3): number {
  return Cartesian3.distance(from, to)
}

/**
 * 向航班轨迹追加采样点，并自动截断长度。
 * @param flightId 航班 ID。
 * @param position 航班当前位置。
 */
function appendTrailPosition(flightId: string, position: Cartesian3): void {
  const history = trailHistoryIndex.get(flightId) ?? []
  const lastPosition = history[history.length - 1]

  const shouldAppend =
    !lastPosition || distanceMeters(lastPosition, position) >= MIN_TRAIL_SEGMENT_METERS

  if (!shouldAppend) return

  const nextHistory = [...history, Cartesian3.clone(position)].slice(-MAX_TRAIL_POINTS)
  trailHistoryIndex.set(flightId, nextHistory)
}

/**
 * 更新单架航班的高亮状态。
 * @param flightId 航班 ID。
 */
function applyActiveStyle(flightId: string): void {
  const isActive = flightId === props.activeFlightId

  const flightEntity = flightEntityIndex.get(flightId)
  if (flightEntity?.point) {
    flightEntity.point.pixelSize = new ConstantProperty(isActive ? 11 : 9)
    flightEntity.point.color = new ConstantProperty(
      isActive ? Color.fromCssColorString('#f97316') : Color.fromCssColorString('#2563eb'),
    )
    flightEntity.point.outlineColor = new ConstantProperty(Color.WHITE)
    flightEntity.point.outlineWidth = new ConstantProperty(2)
  }

  if (flightEntity?.label) {
    flightEntity.label.fillColor = new ConstantProperty(
      isActive ? Color.fromCssColorString('#c2410c') : Color.fromCssColorString('#0f172a'),
    )
    flightEntity.label.backgroundColor = new ConstantProperty(
      isActive
        ? Color.fromCssColorString('rgba(255, 237, 213, 0.9)')
        : Color.fromCssColorString('rgba(248, 250, 252, 0.85)'),
    )
  }

  const trailEntity = trailEntityIndex.get(flightId)
  if (trailEntity?.polyline) {
    trailEntity.polyline.width = new ConstantProperty(isActive ? 4 : 2)
    trailEntity.polyline.material = new ColorMaterialProperty(
      isActive
        ? Color.fromCssColorString('rgba(249, 115, 22, 0.95)')
        : Color.fromCssColorString('rgba(37, 99, 235, 0.5)'),
    )
  }
}

/**
 * 同步航班实体与轨迹实体。
 * - 新航班：创建点位实体
 * - 老航班：更新位置与文本
 * - 轨迹：按历史点更新折线
 * - 失效航班：清理实体和历史
 * @param nextFlights 最新航班数组。
 */
function syncEntities(nextFlights: FlightInfo[]): void {
  if (!viewer) return

  const activeIds = new Set<string>()

  for (const flight of nextFlights) {
    activeIds.add(flight.id)
    const position = Cartesian3.fromDegrees(flight.lon, flight.lat, Math.max(0, flight.altitudeM))

    const existingFlightEntity = flightEntityIndex.get(flight.id)
    if (existingFlightEntity) {
      existingFlightEntity.position = new ConstantPositionProperty(position)
      if (existingFlightEntity.label) {
        existingFlightEntity.label.text = new ConstantProperty(flight.callsign)
      }
    } else {
      const flightEntity = viewer.entities.add({
        id: `flight-${flight.id}`,
        position,
        point: {
          pixelSize: 9,
          color: Color.fromCssColorString('#2563eb'),
          outlineColor: Color.WHITE,
          outlineWidth: 2,
        },
        label: {
          text: flight.callsign,
          font: '13px "Segoe UI", sans-serif',
          style: LabelStyle.FILL,
          fillColor: Color.fromCssColorString('#0f172a'),
          showBackground: true,
          backgroundColor: Color.fromCssColorString('rgba(248, 250, 252, 0.85)'),
          pixelOffset: new Cartesian2(0, -24),
          verticalOrigin: VerticalOrigin.CENTER,
        },
      })
      flightEntityIndex.set(flight.id, flightEntity)
    }

    appendTrailPosition(flight.id, position)
    const history = trailHistoryIndex.get(flight.id) ?? []

    if (history.length >= 2) {
      const existingTrailEntity = trailEntityIndex.get(flight.id)
      if (existingTrailEntity?.polyline) {
        existingTrailEntity.polyline.positions = new ConstantProperty(history)
      } else {
        const trailEntity = viewer.entities.add({
          id: `track-${flight.id}`,
          polyline: {
            positions: history,
            width: 2,
            material: Color.fromCssColorString('rgba(37, 99, 235, 0.5)'),
            clampToGround: false,
          },
        })
        trailEntityIndex.set(flight.id, trailEntity)
      }
    }

    applyActiveStyle(flight.id)
  }

  for (const [flightId, flightEntity] of flightEntityIndex) {
    if (activeIds.has(flightId)) continue

    viewer.entities.remove(flightEntity)
    flightEntityIndex.delete(flightId)

    const trailEntity = trailEntityIndex.get(flightId)
    if (trailEntity) {
      viewer.entities.remove(trailEntity)
      trailEntityIndex.delete(flightId)
    }

    trailHistoryIndex.delete(flightId)
  }
}

/**
 * 将 3D 相机飞到指定航班位置。
 * @param flight 要聚焦的航班。
 */
function focusFlight(flight: FlightInfo): void {
  if (!viewer) return

  viewer.camera.flyTo({
    destination: Cartesian3.fromDegrees(
      flight.lon,
      flight.lat,
      Math.max(220000, flight.altitudeM + 180000),
    ),
    orientation: {
      heading: CesiumMath.toRadians(flight.headingDeg),
      pitch: CesiumMath.toRadians(-45),
      roll: 0,
    },
    duration: 0.9,
  })
}

/** 重新应用全部航班的选中态样式。 */
function refreshAllStyles(): void {
  for (const flightId of flightEntityIndex.keys()) {
    applyActiveStyle(flightId)
  }
}

watch(
  () => props.flights,
  (nextFlights) => {
    syncEntities(nextFlights)
  },
  { immediate: true },
)

watch(
  () => props.activeFlightId,
  () => {
    refreshAllStyles()
  },
)

watch(
  () => props.selectedFlight,
  (flight) => {
    if (!flight) return
    focusFlight(flight)
  },
)

watch(
  () => props.tdtToken,
  () => {
    // token 变化时重新加载底图，方便调试环境变量后热更新生效。
    loadBaseLayers()
  },
)

onMounted(() => {
  initializeViewer()
})

onUnmounted(() => {
  clickHandler?.destroy()
  clickHandler = null

  viewer?.destroy()
  viewer = null

  flightEntityIndex.clear()
  trailEntityIndex.clear()
  trailHistoryIndex.clear()
})
</script>

<style scoped>
.map-section {
  position: relative;
  border-radius: 14px;
  overflow: hidden;
  box-shadow: 0 6px 20px rgb(15 23 42 / 0.08);
  border: 1px solid #d7e2ef;
  background: #0b1220;
}

.map {
  width: 100%;
  height: 100%;
  min-height: 420px;
}

.track-tip {
  position: absolute;
  left: 12px;
  top: 12px;
  display: flex;
  gap: 8px;
  align-items: center;
  font-size: 12px;
  color: #1e3a8a;
  background: rgb(219 234 254 / 0.95);
  border: 1px solid #bfdbfe;
  border-radius: 10px;
  padding: 8px 10px;
  z-index: 5;
}

.track-tip .mode {
  color: #334155;
  background: #fff;
  border-radius: 999px;
  padding: 1px 8px;
  border: 1px solid #dbeafe;
}

.token-tip {
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: 56px;
  font-size: 12px;
  color: #7f1d1d;
  background: rgb(254 226 226 / 0.95);
  border: 1px solid #fecaca;
  border-radius: 10px;
  padding: 10px 12px;
  z-index: 5;
}

.error-tip {
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: 12px;
  font-size: 12px;
  color: #92400e;
  background: rgb(254 243 199 / 0.95);
  border: 1px solid #fde68a;
  border-radius: 10px;
  padding: 10px 12px;
  z-index: 5;
}

.token-tip code {
  background: #ffe4e6;
  border-radius: 4px;
  padding: 1px 5px;
}
</style>
