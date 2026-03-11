<template>
  <section class="map-section">
    <div ref="mapRef" class="map"></div>

    <div class="track-tip">已开启轨迹线（最近 {{ MAX_TRAIL_POINTS }} 个采样点）</div>

    <div v-if="!hasTdtToken" class="token-tip">
      未检测到天地图 Token，请在 <code>.env.local</code> 中设置
      <code>VITE_TDT_KEY</code>。
    </div>

    <div v-if="errorMessage" class="error-tip">OpenSky 请求失败：{{ errorMessage }}</div>
  </section>
</template>

<script lang="ts" setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import Feature from 'ol/Feature'
import LineString from 'ol/geom/LineString'
import Point from 'ol/geom/Point'
import TileLayer from 'ol/layer/Tile'
import VectorLayer from 'ol/layer/Vector'
import OLMap from 'ol/Map'
import View from 'ol/View'
import { fromLonLat } from 'ol/proj'
import VectorSource from 'ol/source/Vector'
import XYZ from 'ol/source/XYZ'
import { Circle as CircleStyle, Fill, Stroke, Style, Text } from 'ol/style'
import type { FlightInfo } from '../composables/useOpenSkyFlights'

interface FlightMapPanelProps {
  flights: FlightInfo[]
  activeFlightId: string
  selectedFlight: FlightInfo | null
  tdtToken: string
  errorMessage: string
}

const props = defineProps<FlightMapPanelProps>()

const emit = defineEmits<{
  (event: 'select-flight', flight: FlightInfo): void
}>()

/** 航班轨迹最多保留的采样点数量。 */
const MAX_TRAIL_POINTS = 20
/** 两个采样点最小距离（米），用于降低重复点噪音。 */
const MIN_TRAIL_SEGMENT_METERS = 1200

const mapRef = ref<HTMLDivElement | null>(null)
const hasTdtToken = computed(() => props.tdtToken.trim().length > 0)

let map: OLMap | null = null

/** 点位 `VectorSource`：管理所有航班位置点。 */
const flightSource = new VectorSource()
/** 点位索引：flight id -> Point feature。 */
const pointFeatureIndex = new Map<string, Feature<Point>>()

/** 轨迹 `VectorSource`：管理所有航班轨迹线。 */
const trackSource = new VectorSource()
/** 轨迹索引：flight id -> LineString feature。 */
const trackFeatureIndex = new Map<string, Feature<LineString>>()
/** 轨迹历史：flight id -> 历史坐标数组（EPSG:3857）。 */
const trackHistoryIndex = new Map<string, number[][]>()

/**
 * 航班轨迹线图层样式。
 * - 默认半透明蓝色
 * - 当前选中航班高亮为橙色
 */
const trackLayer = new VectorLayer({
  source: trackSource,
  style: (feature) => {
    const flightId = String(feature.get('flightId') ?? '')
    const isActive = flightId === props.activeFlightId

    return new Style({
      stroke: new Stroke({
        color: isActive ? 'rgba(249, 115, 22, 0.95)' : 'rgba(37, 99, 235, 0.45)',
        width: isActive ? 3 : 2,
      }),
    })
  },
})

/**
 * 航班点位图层样式。
 * - 默认蓝色
 * - 当前选中航班高亮为橙色
 */
const flightLayer = new VectorLayer({
  source: flightSource,
  style: (feature) => {
    const callsign = String(feature.get('callsign') ?? '')
    const isActive = String(feature.get('flightId') ?? '') === props.activeFlightId

    return new Style({
      image: new CircleStyle({
        radius: isActive ? 8 : 6,
        fill: new Fill({ color: isActive ? '#f97316' : '#2563eb' }),
        stroke: new Stroke({ color: '#ffffff', width: 2 }),
      }),
      text: new Text({
        text: callsign,
        offsetY: -16,
        font: '12px "Segoe UI", sans-serif',
        fill: new Fill({ color: '#0f172a' }),
        stroke: new Stroke({ color: '#f8fafc', width: 3 }),
      }),
    })
  },
})

/**
 * 创建天地图瓦片图层。
 * @param type 图层类型：`vec_w` 底图，`cva_w` 中文注记。
 * @returns OpenLayers 瓦片图层实例。
 */
function createTiandituLayer(type: 'vec_w' | 'cva_w' | 'img_w' | 'cia_w'): TileLayer<XYZ> {
  const tokenQuery = hasTdtToken.value ? `&tk=${props.tdtToken}` : ''

  return new TileLayer({
    source: new XYZ({
      url: `https://t0.tianditu.gov.cn/DataServer?T=${type}&x={x}&y={y}&l={z}${tokenQuery}`,
      crossOrigin: 'anonymous',
      wrapX: true,
      maxZoom: 18,
    }),
  })
}

/**
 * 初始化地图：挂载容器、底图图层、轨迹图层、航班点位图层以及初始视角。
 */
function initializeMap(): void {
  if (!mapRef.value) return

  map = new OLMap({
    target: mapRef.value,
    layers: [
      createTiandituLayer('img_w'),
      createTiandituLayer('cia_w'),
      trackLayer,
      flightLayer,
    ],
    view: new View({
      center: fromLonLat([10, 20]),
      zoom: 2,
      minZoom: 2,
      maxZoom: 18,
    }),
  })

  // 点击地图点位/轨迹时，向父组件抛出选中事件。
  map.on('singleclick', (event) => {
    if (!map) return

    const feature = map.forEachFeatureAtPixel(event.pixel, (hitFeature) => hitFeature)
    if (!feature) return

    const featureType = String(feature.get('featureType') ?? 'point')
    const flightId =
      featureType === 'track'
        ? String(feature.get('flightId') ?? '')
        : String(feature.get('flightId') ?? feature.getId() ?? '')

    if (!flightId) return

    const flight = props.flights.find((item) => item.id === flightId)
    if (flight) {
      emit('select-flight', flight)
    }
  })
}

/**
 * 计算两个坐标点之间的平面距离（单位：米，EPSG:3857 近似值）。
 * @param from 起点坐标。
 * @param to 终点坐标。
 */
function planarDistanceMeters(from: number[], to: number[]): number {
  const dx = (to[0] ?? 0) - (from[0] ?? 0)
  const dy = (to[1] ?? 0) - (from[1] ?? 0)
  return Math.hypot(dx, dy)
}

/**
 * 向指定航班轨迹追加一个采样点，并自动截断历史长度。
 * @param flightId 航班 ID。
 * @param coordinate 新坐标（EPSG:3857）。
 */
function appendTrackCoordinate(flightId: string, coordinate: number[]): void {
  const history = trackHistoryIndex.get(flightId) ?? []
  const lastCoordinate = history[history.length - 1]

  const shouldAppend =
    !lastCoordinate || planarDistanceMeters(lastCoordinate, coordinate) >= MIN_TRAIL_SEGMENT_METERS

  if (!shouldAppend) return

  const nextHistory = [...history, coordinate].slice(-MAX_TRAIL_POINTS)
  trackHistoryIndex.set(flightId, nextHistory)
}

/**
 * 同步航班点位与轨迹要素：更新、创建、删除。
 * @param nextFlights 最新航班数组。
 */
function syncFlightFeatures(nextFlights: FlightInfo[]): void {
  const activeIds = new Set<string>()

  for (const flight of nextFlights) {
    activeIds.add(flight.id)
    const nextCoordinate = fromLonLat([flight.lon, flight.lat])

    // 1) 同步点位要素
    const existingPoint = pointFeatureIndex.get(flight.id)
    if (existingPoint) {
      existingPoint.set('callsign', flight.callsign)
      const geometry = existingPoint.getGeometry()
      if (geometry instanceof Point) {
        geometry.setCoordinates(nextCoordinate)
      }
    } else {
      const pointFeature = new Feature({
        geometry: new Point(nextCoordinate),
        callsign: flight.callsign,
        featureType: 'point',
        flightId: flight.id,
      })
      pointFeature.setId(flight.id)
      pointFeatureIndex.set(flight.id, pointFeature)
      flightSource.addFeature(pointFeature)
    }

    // 2) 同步轨迹历史与轨迹线
    appendTrackCoordinate(flight.id, nextCoordinate)
    const history = trackHistoryIndex.get(flight.id) ?? []

    if (history.length >= 2) {
      const existingTrack = trackFeatureIndex.get(flight.id)
      if (existingTrack) {
        const geometry = existingTrack.getGeometry()
        if (geometry instanceof LineString) {
          geometry.setCoordinates(history)
        }
      } else {
        const trackFeature = new Feature({
          geometry: new LineString(history),
          featureType: 'track',
          flightId: flight.id,
        })
        trackFeature.setId(`track-${flight.id}`)
        trackFeatureIndex.set(flight.id, trackFeature)
        trackSource.addFeature(trackFeature)
      }
    }
  }

  // 清理本次快照里不存在的旧航班点位/轨迹。
  for (const [id, pointFeature] of pointFeatureIndex) {
    if (activeIds.has(id)) continue

    pointFeatureIndex.delete(id)
    flightSource.removeFeature(pointFeature)

    const trackFeature = trackFeatureIndex.get(id)
    if (trackFeature) {
      trackFeatureIndex.delete(id)
      trackSource.removeFeature(trackFeature)
    }

    trackHistoryIndex.delete(id)
  }

  flightLayer.changed()
  trackLayer.changed()
}

/**
 * 将地图聚焦到指定航班位置。
 * @param flight 需要聚焦的航班。
 */
function focusFlight(flight: FlightInfo): void {
  if (!map) return

  const feature = pointFeatureIndex.get(flight.id)
  const geometry = feature?.getGeometry()
  if (!(geometry instanceof Point)) return

  map.getView().animate({
    center: geometry.getCoordinates(),
    duration: 350,
    zoom: Math.max(map.getView().getZoom() ?? 2, 4),
  })
}

watch(
  () => props.flights,
  (nextFlights) => {
    syncFlightFeatures(nextFlights)
  },
  { immediate: true },
)

watch(
  () => props.activeFlightId,
  () => {
    flightLayer.changed()
    trackLayer.changed()
  },
)

watch(
  () => props.selectedFlight,
  (flight) => {
    if (!flight) return
    focusFlight(flight)
  },
)

onMounted(() => {
  initializeMap()
})

onUnmounted(() => {
  map?.setTarget(undefined)
  map = null
})
</script>

<style scoped>
.map-section {
  position: relative;
  border-radius: 14px;
  overflow: hidden;
  box-shadow: 0 6px 20px rgb(15 23 42 / 0.08);
  border: 1px solid #d7e2ef;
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
  font-size: 12px;
  color: #1e3a8a;
  background: rgb(219 234 254 / 0.95);
  border: 1px solid #bfdbfe;
  border-radius: 10px;
  padding: 8px 10px;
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
}

.token-tip code {
  background: #ffe4e6;
  border-radius: 4px;
  padding: 1px 5px;
}
</style>
