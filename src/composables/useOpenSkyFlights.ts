import { computed, onUnmounted, ref } from 'vue'

/** 航班在页面中的结构化数据。 */
export interface FlightInfo {
  id: string
  callsign: string
  originCountry: string
  lon: number
  lat: number
  speedKmh: number
  altitudeM: number
  headingDeg: number
  onGround: boolean
  lastContact: number | null
}

/**
 * OpenSky state vector 原始数组结构。
 * 索引定义见 OpenSky 文档：icao24/callsign/国家/经纬度/速度/航向/高度等。
 */
type OpenSkyStateVector = [
  string | null,
  string | null,
  string | null,
  number | null,
  number | null,
  number | null,
  number | null,
  number | null,
  boolean | null,
  number | null,
  number | null,
  number | null,
  number[] | null,
  number | null,
  string | null,
  boolean | null,
  number | null,
  number | null,
]

/** OpenSky `/states/all` 响应结构。 */
interface OpenSkyResponse {
  time: number
  states: OpenSkyStateVector[] | null
}

/** OpenSky 查询地址。 */
const OPENSKY_ENDPOINT = 'https://opensky-network.org/api/states/all'
/** 拉取间隔（毫秒）。 */
const REFRESH_INTERVAL_MS = 30000
/** 为了避免前端一次渲染过重，限制最大显示航班数。 */
const MAX_FLIGHTS = 500

/**
 * 判断值是否为有限数字。
 * @param value 待判断值。
 */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * 将 OpenSky 单条 state vector 转成页面可用航班对象。
 * @param state OpenSky 原始数组。
 * @returns 解析成功返回航班对象，无法使用时返回 null。
 */
function parseStateVector(state: OpenSkyStateVector): FlightInfo | null {
  const icao24 = typeof state[0] === 'string' ? state[0].trim() : ''
  const callsignRaw = typeof state[1] === 'string' ? state[1].trim() : ''
  const originCountry = typeof state[2] === 'string' ? state[2].trim() : 'Unknown'
  const lastContact = isFiniteNumber(state[4]) ? state[4] : null
  const lon = state[5]
  const lat = state[6]
  const baroAltitude = state[7]
  const onGround = state[8] === true
  const velocity = state[9]
  const trueTrack = state[10]
  const geoAltitude = state[13]

  if (!icao24 || !isFiniteNumber(lon) || !isFiniteNumber(lat)) {
    return null
  }

  const callsign = callsignRaw || `NO-CALL-${icao24.toUpperCase()}`
  const speedKmh = isFiniteNumber(velocity) ? velocity * 3.6 : 0
  const headingDeg = isFiniteNumber(trueTrack) ? trueTrack : 0
  const altitudeM = isFiniteNumber(geoAltitude)
    ? geoAltitude
    : isFiniteNumber(baroAltitude)
      ? baroAltitude
      : 0

  return {
    id: icao24,
    callsign,
    originCountry,
    lon,
    lat,
    speedKmh,
    altitudeM,
    headingDeg,
    onGround,
    lastContact,
  }
}

/**
 * 从 OpenSky 拉取当前航班快照并做字段映射。
 * @param signal 终止请求的 AbortSignal。
 */
async function fetchOpenSkyFlights(
  signal: AbortSignal,
): Promise<{ timestamp: number; flights: FlightInfo[] }> {
  const response = await fetch(OPENSKY_ENDPOINT, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  })

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`)
  }

  const payload = (await response.json()) as OpenSkyResponse
  const states = Array.isArray(payload.states) ? payload.states : []

  // 过滤无坐标数据，并优先显示最近更新的“空中”航班。
  const mappedFlights = states
    .map(parseStateVector)
    .filter((item): item is FlightInfo => item !== null)
    .filter((item) => !item.onGround)
    .sort((a, b) => (b.lastContact ?? 0) - (a.lastContact ?? 0))
    .slice(0, MAX_FLIGHTS)

  const timestamp = isFiniteNumber(payload.time) ? payload.time * 1000 : Date.now()

  return {
    timestamp,
    flights: mappedFlights,
  }
}

/**
 * 管理 OpenSky 航班数据的组合式 Hook。
 * 负责：轮询、错误处理、活跃航班选择。
 */
export function useOpenSkyFlights() {
  const flights = ref<FlightInfo[]>([])
  const lastUpdated = ref('')
  const errorMessage = ref('')
  const loadState = ref<'loading' | 'ready' | 'error'>('loading')
  const activeFlightId = ref('')

  const selectedFlight = computed(() =>
    flights.value.find((flight) => flight.id === activeFlightId.value) ?? null,
  )

  const statusLabel = computed(() => {
    if (loadState.value === 'ready') return '已连接'
    if (loadState.value === 'loading') return '加载中'
    return '请求失败'
  })

  let pollTimer: number | null = null
  let abortController: AbortController | null = null
  let destroyed = false

  /**
   * 设置当前选中的航班。
   * @param flight 要选中的航班对象。
   */
  function selectFlight(flight: FlightInfo): void {
    activeFlightId.value = flight.id
  }

  /**
   * 主刷新函数：请求 OpenSky 并更新状态。
   */
  async function refreshFlights(): Promise<void> {
    if (destroyed) return

    // 上一轮尚未结束时，避免并发请求。
    if (abortController) return

    loadState.value = 'loading'
    errorMessage.value = ''

    const controller = new AbortController()
    abortController = controller

    try {
      const result = await fetchOpenSkyFlights(controller.signal)
      if (controller.signal.aborted || destroyed) return

      flights.value = result.flights

      if (!flights.value.some((item) => item.id === activeFlightId.value)) {
        activeFlightId.value = flights.value[0]?.id ?? ''
      }

      lastUpdated.value = new Date(result.timestamp).toLocaleString()
      loadState.value = 'ready'
    } catch (error) {
      if (controller.signal.aborted || destroyed) return

      loadState.value = 'error'
      errorMessage.value = error instanceof Error ? error.message : '未知错误'
    } finally {
      if (abortController === controller) {
        abortController = null
      }
    }
  }

  /**
   * 启动轮询：先立即刷新，再定时刷新。
   */
  function startPolling(): void {
    if (pollTimer !== null) return

    void refreshFlights()
    pollTimer = window.setInterval(() => {
      void refreshFlights()
    }, REFRESH_INTERVAL_MS)
  }

  /**
   * 停止轮询并取消正在进行的请求。
   */
  function stopPolling(): void {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer)
      pollTimer = null
    }

    abortController?.abort()
    abortController = null
  }

  onUnmounted(() => {
    destroyed = true
    stopPolling()
  })

  return {
    flights,
    lastUpdated,
    errorMessage,
    loadState,
    statusLabel,
    activeFlightId,
    selectedFlight,
    refreshIntervalSeconds: Math.floor(REFRESH_INTERVAL_MS / 1000),
    selectFlight,
    refreshFlights,
    startPolling,
    stopPolling,
  }
}
