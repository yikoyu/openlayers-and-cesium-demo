<template>
  <section class="map-section">
    <div ref="mapRef" class="map"></div>

    <div class="track-tip">
      <div>
        渲染模式:
        <strong>{{ renderModeLabel }}</strong>
        <span class="dot">|</span>
        视野点位: {{ visiblePointCount }}
      </div>
      <div>轨迹线: 最近 {{ MAX_TRAIL_POINTS }} 个采样点（zoom >= {{ TRACK_MIN_ZOOM }} 显示）</div>
    </div>

    <div v-if="!hasTdtToken" class="token-tip">
      未检测到天地图 Token，请在 <code>.env.local</code> 中设置
      <code>VITE_TDT_KEY</code>。
    </div>

    <div v-if="errorMessage" class="error-tip">OpenSky 请求失败：{{ errorMessage }}</div>
  </section>
</template>

<script lang="ts" setup>
/**
 * OpenLayers 初学者注释版
 * - 目标：把每个关键 OL / WebGL 调用都解释清楚用途
 * - 逻辑不变，只增强可读性
 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import Feature from 'ol/Feature'
import type { FeatureLike } from 'ol/Feature'
import MapBrowserEvent from 'ol/MapBrowserEvent'
import { buffer as bufferExtent, containsCoordinate, createEmpty, extend as extendExtent } from 'ol/extent'
import type { Extent } from 'ol/extent'
import LineString from 'ol/geom/LineString'
import Point from 'ol/geom/Point'
import TileLayer from 'ol/layer/Tile'
import VectorLayer from 'ol/layer/Vector'
import WebGLPointsLayer from 'ol/layer/WebGLPoints'
import OLMap from 'ol/Map'
import View from 'ol/View'
import { fromLonLat } from 'ol/proj'
import Cluster from 'ol/source/Cluster'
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
/** 聚合模式下的点聚合距离（像素）。 */
const CLUSTER_DISTANCE = 40
/** 聚合模式的最小点间距（像素）。 */
const CLUSTER_MIN_DISTANCE = 20
/** 低于或等于该缩放级别时使用聚合渲染。 */
const CLUSTER_MODE_MAX_ZOOM = 5
/** 轨迹线显示的最小缩放级别。 */
const TRACK_MIN_ZOOM = 4
/** 基于当前视野扩展后的渲染缓冲比例。 */
const VIEWPORT_BUFFER_RATIO = 0.2

const mapRef = ref<HTMLDivElement | null>(null)
const hasTdtToken = computed(() => props.tdtToken.trim().length > 0)
const renderMode = ref<'cluster' | 'webgl'>('cluster')
const visiblePointCount = ref(0)
const renderModeLabel = computed(() => (renderMode.value === 'cluster' ? '聚合 Cluster' : 'WebGL 点'))

let map: OLMap | null = null

/** 当前参与渲染的点位 source（仅视野内+缓冲区）。 */
// VectorSource 是矢量数据容器，这里只存“当前需要绘制”的点位。
const renderPointSource = new VectorSource()
/** 聚合 source：绑定渲染点位 source。 */
// Cluster 会把 renderPointSource 中的临近点自动聚成一个“聚合要素”。
const clusterSource = new Cluster({
  // distance: 聚合半径（像素），越大越容易合并成团。
  distance: CLUSTER_DISTANCE,
  // minDistance: 聚合中心之间的最小像素间隔，避免图标过度重叠。
  minDistance: CLUSTER_MIN_DISTANCE,
  // source: 指定要被聚合的原始点数据源。
  source: renderPointSource,
})
/** 所有航班点位索引（全量、未裁剪）。 */
const allPointFeatureIndex = new Map<string, Feature<Point>>()
/** 当前选中航班的高亮点位 source（单要素）。 */
// 选中态单独一个 source，避免和聚合/WebGL 图层逻辑互相干扰。
const selectedPointSource = new VectorSource()

/** 轨迹 source：管理所有航班轨迹线。 */
// 轨迹线是矢量线要素，也放在 VectorSource 中管理。
const trackSource = new VectorSource()
/** 轨迹索引：flight id -> LineString feature。 */
const trackFeatureIndex = new Map<string, Feature<LineString>>()
/** 轨迹历史：flight id -> 历史坐标数组（EPSG:3857）。 */
const trackHistoryIndex = new Map<string, number[][]>()
/** 聚合样式缓存，避免每帧重复 new Style。 */
const clusterStyleCache = new Map<string, Style>()

/**
 * 航班轨迹线图层样式。
 * - 默认半透明蓝色
 * - 当前选中航班高亮为橙色
 */
const trackLayer = new VectorLayer({
  // source: 告诉图层去哪个 VectorSource 读取要素。
  source: trackSource,
  style: (feature) => {
    // feature.get(): 读取要素属性（这里拿 flightId 用于判断是否高亮）。
    const flightId = String(feature.get('flightId') ?? '')
    const isActive = flightId === props.activeFlightId

    // new Style(): 定义该要素如何绘制。
    return new Style({
      // new Stroke(): 线要素描边样式（颜色/宽度）。
      stroke: new Stroke({
        color: isActive ? 'rgba(249, 115, 22, 0.95)' : 'rgba(37, 99, 235, 0.45)',
        width: isActive ? 3 : 2,
      }),
    })
  },
})

/**
 * 聚合图层：
 * - 低 zoom 时展示聚合点
 * - 单点聚合时可直接选中航班
 */
const clusterLayer = new VectorLayer({
  // source 使用 Cluster，而不是原始点 source。
  source: clusterSource,
  // style 回调：每次渲染聚合要素时调用，用来决定该聚合点的外观。
  style: (feature) => getClusterStyle(feature),
  // declutter: 让文本/符号做避让，减少重叠。
  declutter: true,
})

/**
 * WebGL 点图层：
 * - 高 zoom 时展示原始点
 * - 关闭复杂文本/图标，提升吞吐
 */
const webglPointLayer = new WebGLPointsLayer({
  // WebGL 图层直接读取当前可见点 source。
  source: renderPointSource,
  // style: WebGL 点渲染参数（圆半径、填充色、描边等）。
  style: {
    'circle-radius': 6,
    'circle-fill-color': '#2563eb',
    'circle-opacity': 0.9,
    'circle-stroke-color': '#ffffff',
    'circle-stroke-width': 1.5,
  } as Record<string, unknown>,
  // disableHitDetection=false: 保留点选命中检测能力（可点击）。
  disableHitDetection: false,
})

/** 选中航班高亮图层，独立于聚合/WebGL 模式。 */
const selectedPointLayer = new VectorLayer({
  // 高亮点只渲染 selectedPointSource 中的“一个要素”。
  source: selectedPointSource,
  style: (feature) => {
    // feature.get('callsign'): 读取航班呼号用于标签文字。
    const callsign = String(feature.get('callsign') ?? '')
    return new Style({
      // CircleStyle + Fill + Stroke: 绘制选中橙色圆点。
      image: new CircleStyle({
        radius: 9,
        fill: new Fill({ color: '#f97316' }),
        stroke: new Stroke({ color: '#ffffff', width: 2 }),
      }),
      // Text: 点位上方文字标签（呼号）。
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

  // new TileLayer(): OpenLayers 瓦片图层对象。
  return new TileLayer({
    // new XYZ(): 告诉 OL 如何按 {z}/{x}/{y} 规则请求瓦片。
    source: new XYZ({
      // url: 瓦片服务模板地址，OL 会自动替换 {x}{y}{z}。
      url: `https://t0.tianditu.gov.cn/DataServer?T=${type}&x={x}&y={y}&l={z}${tokenQuery}`,
      // crossOrigin: 允许跨域图片参与 WebGL / canvas 渲染流程。
      crossOrigin: 'anonymous',
      // wrapX: true 表示经度可循环（世界地图横向连续）。
      wrapX: true,
      // maxZoom: 最多请求到 18 级瓦片。
      maxZoom: 18,
    }),
  })
}

/**
 * 初始化地图：挂载容器、底图图层、轨迹图层、聚合图层和 WebGL 点图层。
 */
function initializeMap(): void {
  if (!mapRef.value) return

  // new OLMap(): 创建地图实例（容器 + 图层 + 视图）。
  map = new OLMap({
    // target: 指定挂载 DOM 容器。
    target: mapRef.value,
    // layers: 图层绘制顺序，前面是底图，后面是业务图层。
    layers: [
      createTiandituLayer('img_w'),
      createTiandituLayer('cia_w'),
      trackLayer,
      clusterLayer,
      webglPointLayer,
      selectedPointLayer,
    ],
    // view: 地图视角对象（中心点、缩放级别、约束）。
    view: new View({
      // fromLonLat: 把经纬度坐标转换成 Web Mercator（EPSG:3857）。
      center: fromLonLat([10, 20]),
      zoom: 2,
      minZoom: 2,
      maxZoom: 18,
    }),
  })

  // map.on('singleclick'): 监听地图单击事件。
  map.on('singleclick', (event) => {
    // MapBrowserEvent: OL 的地图交互事件对象（含像素、坐标等信息）。
    handleSingleClick(event as MapBrowserEvent<PointerEvent>)
  })
  // map.on('moveend'): 地图平移/缩放结束后触发。
  map.on('moveend', () => {
    handleMoveEnd()
  })

  // 首次渲染前先同步模式和可见点，避免页面初始“空一帧”。
  updateRenderMode()
  updateVisiblePoints()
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
 * 返回聚合图层样式（复用缓存，减少频繁创建对象）。
 * @param clusterFeature 聚合要素。
 */
function getClusterStyle(clusterFeature: FeatureLike): Style {
  // clusterFeature.get('features'): 取出这个聚合点里包含的原始点数组。
  const members = clusterFeature.get('features') as Feature<Point>[] | undefined
  const size = members?.length ?? 1
  // 单点聚合时可拿到真实 flightId，用于“选中态”高亮。
  const singleFlightId = size === 1 ? String(members?.[0]?.get('flightId') ?? members?.[0]?.getId() ?? '') : ''
  const isActive = singleFlightId !== '' && singleFlightId === props.activeFlightId
  const cacheKey = `${size}-${isActive ? 'active' : 'normal'}`
  // Map.get: 从样式缓存取，避免重复 new Style 降低 GC 压力。
  const cachedStyle = clusterStyleCache.get(cacheKey)
  if (cachedStyle) return cachedStyle

  const style =
    size === 1
      ? new Style({
          // 单点时画成普通航班点（可高亮）。
          image: new CircleStyle({
            radius: isActive ? 8 : 6,
            fill: new Fill({ color: isActive ? '#f97316' : '#2563eb' }),
            stroke: new Stroke({ color: '#ffffff', width: 2 }),
          }),
        })
      : new Style({
          // 多点聚合时半径随数量增长，提升可读性。
          image: new CircleStyle({
            radius: Math.min(24, 10 + Math.log2(size) * 3),
            fill: new Fill({ color: 'rgba(37, 99, 235, 0.88)' }),
            stroke: new Stroke({ color: '#ffffff', width: 2 }),
          }),
          text: new Text({
            text: String(size),
            fill: new Fill({ color: '#ffffff' }),
            font: '600 12px "Segoe UI", sans-serif',
          }),
        })

  // Map.set: 缓存当前样式，下次相同 key 直接复用。
  clusterStyleCache.set(cacheKey, style)
  return style
}

/**
 * 根据当前视野计算扩展后的 bbox（EPSG:3857）。
 */
function getBufferedViewportExtent(): Extent | null {
  if (!map) return null
  // map.getSize(): 获取当前地图容器像素尺寸 [width, height]。
  const size = map.getSize()
  if (!size) return null

  // map.getView(): 取出视图对象；calculateExtent(size) 计算“当前可视范围”。
  const extent = map.getView().calculateExtent(size)
  const [minX = 0, minY = 0, maxX = 0, maxY = 0] = extent
  const width = maxX - minX
  const height = maxY - minY
  const bufferDistance = Math.max(width, height) * VIEWPORT_BUFFER_RATIO
  // bufferExtent: 在可视范围外再扩一圈缓冲区，减少拖图时频繁进出视野导致闪动。
  return bufferExtent([minX, minY, maxX, maxY], bufferDistance)
}

/**
 * 视野裁剪：仅把当前视野附近点位放进渲染 source。
 */
function updateVisiblePoints(): void {
  const bufferedExtent = getBufferedViewportExtent()
  if (!bufferedExtent) return

  const visibleFeatures: Feature<Point>[] = []
  // 遍历“全量点索引”，只挑选落在当前视野+缓冲区内的要素。
  for (const feature of allPointFeatureIndex.values()) {
    // feature.getGeometry(): 读取要素几何对象（这里应是 Point）。
    const geometry = feature.getGeometry()
    if (!(geometry instanceof Point)) continue
    // geometry.getCoordinates(): 读取点坐标；containsCoordinate 判断是否在 bbox 内。
    if (containsCoordinate(bufferedExtent, geometry.getCoordinates())) {
      visibleFeatures.push(feature)
    }
  }

  visiblePointCount.value = visibleFeatures.length
  // renderPointSource.clear(true): 清空旧的“当前渲染点”。
  renderPointSource.clear(true)
  // renderPointSource.addFeatures(...): 批量放入新一批可见点。
  renderPointSource.addFeatures(visibleFeatures)
  // clusterSource.refresh(): 通知聚合源重新计算聚合结果。
  clusterSource.refresh()
}

/**
 * 同步聚合 / WebGL 显示模式与轨迹线可见性。
 */
function updateRenderMode(): void {
  if (!map) return
  // getZoom(): 获取当前缩放级别，用于切换渲染策略。
  const zoom = map.getView().getZoom() ?? 2
  const useCluster = zoom <= CLUSTER_MODE_MAX_ZOOM

  renderMode.value = useCluster ? 'cluster' : 'webgl'
  // setVisible(): 控制图层显隐（同一时刻只显示一种点渲染模式）。
  clusterLayer.setVisible(useCluster)
  webglPointLayer.setVisible(!useCluster)
  // 轨迹线低缩放不显示，减少视觉噪音和渲染开销。
  trackLayer.setVisible(zoom >= TRACK_MIN_ZOOM)
}

/**
 * 根据聚合成员计算包围盒并自动放大。
 */
function zoomToClusterMembers(members: Feature<Point>[]): void {
  if (!map || members.length === 0) return

  // createEmpty(): 创建一个空 extent，后续不断扩大覆盖所有成员点。
  const extent = createEmpty()
  for (const member of members) {
    // getGeometry(): 拿到成员点几何对象。
    const geometry = member.getGeometry()
    if (!(geometry instanceof Point)) continue
    // geometry.getExtent(): 点的包围盒；extendExtent(): 合并到总包围盒。
    extendExtent(extent, geometry.getExtent())
  }

  // view.fit(): 让地图自动缩放和平移，完整显示该聚合内所有点。
  map.getView().fit(extent, {
    duration: 280,
    padding: [48, 48, 48, 48],
    maxZoom: CLUSTER_MODE_MAX_ZOOM + 2,
  })
}

/**
 * 从要素解析航班 ID。
 */
function resolveFlightId(feature: FeatureLike): string {
  // feature.get(): 优先从属性上读取 flightId。
  const byProp = feature.get('flightId')
  if (typeof byProp === 'string' && byProp.length > 0) return byProp

  const maybeFeature = feature as Feature
  // feature.getId(): 如果属性没有，再尝试 OpenLayers 要素 ID。
  const byId = typeof maybeFeature.getId === 'function' ? maybeFeature.getId() : undefined
  if (typeof byId === 'string' && byId.length > 0) return byId
  if (typeof byId === 'number') return String(byId)

  return ''
}

/**
 * 点击逻辑：
 * - 聚合多点：自动放大
 * - 单点/轨迹：选中航班
 */
function handleSingleClick(event: MapBrowserEvent<PointerEvent>): void {
  if (!map) return

  // map.forEachFeatureAtPixel: 根据点击像素做要素命中测试。
  const hitFeature = map.forEachFeatureAtPixel(event.pixel, (feature) => feature)
  if (!hitFeature) return

  // hitFeature.get('features'): 只有聚合要素才有这个成员数组属性。
  const members = hitFeature.get('features') as Feature<Point>[] | undefined
  if (Array.isArray(members)) {
    if (members.length > 1) {
      // 聚合里有多个点时，先放大到这个聚合范围，帮助用户继续下钻。
      zoomToClusterMembers(members)
      return
    }

    const singleMember = members[0]
    if (!singleMember) return

    const clusterFlightId = resolveFlightId(singleMember as FeatureLike)
    const clusterFlight = props.flights.find((item) => item.id === clusterFlightId)
    if (clusterFlight) {
      // emit('select-flight'): 把“选中航班”事件发给父组件。
      emit('select-flight', clusterFlight)
    }
    return
  }

  const flightId = resolveFlightId(hitFeature)
  if (!flightId) return

  const flight = props.flights.find((item) => item.id === flightId)
  if (flight) {
    // 普通点位或轨迹命中时也走同一套选中事件。
    emit('select-flight', flight)
  }
}

/**
 * 地图移动/缩放后刷新渲染模式和视野点位。
 */
function handleMoveEnd(): void {
  updateRenderMode()
  updateVisiblePoints()
}

/**
 * 同步选中高亮点位。
 */
function syncSelectedPoint(flight: FlightInfo | null): void {
  if (!flight) {
    // selectedPointSource.clear(true): 清空选中高亮点。
    selectedPointSource.clear(true)
    // clusterLayer.changed(): 让聚合层重新计算“是否高亮单点”样式。
    clusterLayer.changed()
    return
  }

  // fromLonLat: 经度/纬度 -> 地图投影坐标(EPSG:3857)。
  const coordinate = fromLonLat([flight.lon, flight.lat])
  // getFeatureById: 尝试复用已有高亮要素，避免重复创建对象。
  let feature = selectedPointSource.getFeatureById('selected-flight') as Feature<Point> | null

  if (!feature) {
    // new Feature: 创建一个新的矢量要素（包含 geometry + 属性）。
    feature = new Feature({
      // new Point: 创建点几何对象。
      geometry: new Point(coordinate),
      flightId: flight.id,
      callsign: flight.callsign,
      featureType: 'selected-point',
    })
    // setId: 设定稳定 ID，后续可通过 getFeatureById 直接查到它。
    feature.setId('selected-flight')
    // addFeature: 把新建高亮点加入 selectedPointSource。
    selectedPointSource.addFeature(feature)
  } else {
    // getGeometry: 获取已有要素的几何对象。
    const geometry = feature.getGeometry()
    if (geometry instanceof Point) {
      // setCoordinates: 更新点坐标到最新位置。
      geometry.setCoordinates(coordinate)
    }
    // feature.set: 更新属性供样式函数读取（如 callsign 文本）。
    feature.set('flightId', flight.id)
    feature.set('callsign', flight.callsign)
  }

  // changed(): 主动通知图层重绘。
  selectedPointLayer.changed()
  clusterLayer.changed()
  trackLayer.changed()
}

/**
 * 同步航班点位与轨迹要素：更新、创建、删除。
 * @param nextFlights 最新航班数组。
 */
function syncFlightFeatures(nextFlights: FlightInfo[]): void {
  const activeIds = new Set<string>()

  for (const flight of nextFlights) {
    activeIds.add(flight.id)
    // fromLonLat: 每架航班都把经纬度转换为 OL 地图坐标。
    const nextCoordinate = fromLonLat([flight.lon, flight.lat])

    // 1) 同步点位要素（全量索引，不直接进图层）
    // Map.get: 用 flight.id 查找已有 Point Feature。
    const existingPoint = allPointFeatureIndex.get(flight.id)
    if (existingPoint) {
      // feature.set: 更新要素属性（呼号/ID）。
      existingPoint.set('callsign', flight.callsign)
      existingPoint.set('flightId', flight.id)
      // getGeometry: 读取该要素对应的几何对象。
      const geometry = existingPoint.getGeometry()
      if (geometry instanceof Point) {
        // setCoordinates: 更新点几何的位置。
        geometry.setCoordinates(nextCoordinate)
      }
    } else {
      // new Feature + new Point: 新建一个航班点要素。
      const pointFeature = new Feature({
        geometry: new Point(nextCoordinate),
        callsign: flight.callsign,
        featureType: 'point',
        flightId: flight.id,
      })
      // setId: 给要素绑定稳定 ID。
      pointFeature.setId(flight.id)
      // Map.set: 存入全量点索引。
      allPointFeatureIndex.set(flight.id, pointFeature)
    }

    // 2) 同步轨迹历史与轨迹线
    appendTrackCoordinate(flight.id, nextCoordinate)
    const history = trackHistoryIndex.get(flight.id) ?? []

    if (history.length >= 2) {
      // Map.get: 查找该航班已有轨迹线要素。
      const existingTrack = trackFeatureIndex.get(flight.id)
      if (existingTrack) {
        // getGeometry: 获取线要素的几何对象。
        const geometry = existingTrack.getGeometry()
        if (geometry instanceof LineString) {
          // setCoordinates: 用最新历史坐标重绘整条线。
          geometry.setCoordinates(history)
        }
      } else {
        // new Feature + new LineString: 首次创建轨迹线要素。
        const trackFeature = new Feature({
          geometry: new LineString(history),
          featureType: 'track',
          flightId: flight.id,
        })
        trackFeature.setId(`track-${flight.id}`)
        // Map.set: 记入轨迹索引。
        trackFeatureIndex.set(flight.id, trackFeature)
        // addFeature: 加入轨迹 source，地图即可绘制该线。
        trackSource.addFeature(trackFeature)
      }
    }
  }

  // 清理本次快照里不存在的旧航班点位/轨迹。
  for (const [id, pointFeature] of allPointFeatureIndex) {
    if (activeIds.has(id)) continue

    // Map.delete: 从全量点索引移除消失航班。
    allPointFeatureIndex.delete(id)
    // removeFeature: 同步从当前渲染 source 移除点要素。
    renderPointSource.removeFeature(pointFeature)

    const trackFeature = trackFeatureIndex.get(id)
    if (trackFeature) {
      trackFeatureIndex.delete(id)
      // removeFeature: 删除对应轨迹线要素。
      trackSource.removeFeature(trackFeature)
    }

    trackHistoryIndex.delete(id)
  }

  updateVisiblePoints()
  // changed(): 点位/轨迹更新后，触发图层重绘。
  clusterLayer.changed()
  trackLayer.changed()
}

/**
 * 将地图聚焦到指定航班位置。
 * @param flight 需要聚焦的航班。
 */
function focusFlight(flight: FlightInfo): void {
  if (!map) return

  // Map.get: 从全量点索引读取这个航班的点要素。
  const feature = allPointFeatureIndex.get(flight.id)
  // getGeometry: 读取要素的几何对象。
  const geometry = feature?.getGeometry()
  if (!(geometry instanceof Point)) return

  // view.animate: 平滑移动地图中心并适当放大。
  map.getView().animate({
    // getCoordinates: 取点坐标作为动画目标中心。
    center: geometry.getCoordinates(),
    duration: 350,
    // getZoom: 如果当前太小，至少拉到 4 级方便观察。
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
    // 选中航班变化后，三个图层都需要刷新一次样式。
    clusterLayer.changed()
    selectedPointLayer.changed()
    trackLayer.changed()
  },
)

watch(
  () => props.selectedFlight,
  (flight) => {
    syncSelectedPoint(flight)
    if (!flight) return
    focusFlight(flight)
  },
  { immediate: true },
)

onMounted(() => {
  initializeMap()
})

onUnmounted(() => {
  if (map) {
    // setTarget(undefined): 解除地图与 DOM 的绑定，释放渲染资源。
    map.setTarget(undefined)
  }

  // clear(true): 组件销毁时主动清空 source，防止残留要素对象。
  renderPointSource.clear(true)
  selectedPointSource.clear(true)
  trackSource.clear(true)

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
  display: grid;
  gap: 4px;
}

.track-tip .dot {
  margin: 0 8px;
  color: #93c5fd;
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
