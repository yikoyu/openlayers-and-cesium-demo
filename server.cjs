const express = require('express')
const WebSocket = require('ws')
const http = require('http')

const PORT = 3000
const TICK_INTERVAL_MS = 2000
const EARTH_RADIUS_KM = 6371

const ROUTES = [
  {
    id: 'DLH400',
    callsign: 'DLH400',
    airline: 'Lufthansa',
    origin: 'FRA',
    destination: 'JFK',
    from: { lon: 8.5622, lat: 50.0379 },
    to: { lon: -73.7781, lat: 40.6413 },
    speedKmh: 890,
    cruiseAltitudeM: 11000,
  },
  {
    id: 'BAW15',
    callsign: 'BAW15',
    airline: 'British Airways',
    origin: 'LHR',
    destination: 'SIN',
    from: { lon: -0.4543, lat: 51.47 },
    to: { lon: 103.9894, lat: 1.3644 },
    speedKmh: 905,
    cruiseAltitudeM: 11500,
  },
  {
    id: 'UAE202',
    callsign: 'UAE202',
    airline: 'Emirates',
    origin: 'JFK',
    destination: 'DXB',
    from: { lon: -73.7781, lat: 40.6413 },
    to: { lon: 55.3644, lat: 25.2532 },
    speedKmh: 905,
    cruiseAltitudeM: 11300,
  },
  {
    id: 'QFA11',
    callsign: 'QFA11',
    airline: 'Qantas',
    origin: 'SYD',
    destination: 'LAX',
    from: { lon: 151.1772, lat: -33.9461 },
    to: { lon: -118.4085, lat: 33.9416 },
    speedKmh: 900,
    cruiseAltitudeM: 11200,
  },
  {
    id: 'CPA252',
    callsign: 'CPA252',
    airline: 'Cathay Pacific',
    origin: 'LHR',
    destination: 'HKG',
    from: { lon: -0.4543, lat: 51.47 },
    to: { lon: 113.9185, lat: 22.308 },
    speedKmh: 895,
    cruiseAltitudeM: 11200,
  },
  {
    id: 'AAL61',
    callsign: 'AAL61',
    airline: 'American Airlines',
    origin: 'NRT',
    destination: 'DFW',
    from: { lon: 140.3929, lat: 35.7767 },
    to: { lon: -97.0403, lat: 32.8998 },
    speedKmh: 900,
    cruiseAltitudeM: 11100,
  },
  {
    id: 'AFR275',
    callsign: 'AFR275',
    airline: 'Air France',
    origin: 'CDG',
    destination: 'NRT',
    from: { lon: 2.55, lat: 49.0097 },
    to: { lon: 140.3929, lat: 35.7767 },
    speedKmh: 910,
    cruiseAltitudeM: 11400,
  },
  {
    id: 'SIA326',
    callsign: 'SIA326',
    airline: 'Singapore Airlines',
    origin: 'SIN',
    destination: 'AMS',
    from: { lon: 103.9894, lat: 1.3644 },
    to: { lon: 4.7639, lat: 52.3091 },
    speedKmh: 905,
    cruiseAltitudeM: 11300,
  },
]

const app = express()
const server = http.createServer(app)
const wss = new WebSocket.Server({ server })

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'international-flight-stream',
    now: new Date().toISOString(),
    websocket: `ws://localhost:${PORT}`,
  })
})

app.get('/', (req, res) => {
  res.json({
    message: 'International flight stream service is running.',
    websocket: `ws://localhost:${PORT}`,
  })
})

function toRadians(value) {
  return (value * Math.PI) / 180
}

function toDegrees(value) {
  return (value * 180) / Math.PI
}

function normalizeLongitude(lon) {
  let next = lon
  while (next > 180) next -= 360
  while (next < -180) next += 360
  return next
}

function haversineKm(from, to) {
  const lat1 = toRadians(from.lat)
  const lat2 = toRadians(to.lat)
  const dLat = toRadians(to.lat - from.lat)
  const dLon = toRadians(to.lon - from.lon)

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2)

  return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

function bearingDeg(from, to) {
  const lat1 = toRadians(from.lat)
  const lat2 = toRadians(to.lat)
  const lonDiff = toRadians(to.lon - from.lon)

  const y = Math.sin(lonDiff) * Math.cos(lat2)
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(lonDiff)

  return (toDegrees(Math.atan2(y, x)) + 360) % 360
}

function interpolatePosition(from, to, progress) {
  let lonDiff = to.lon - from.lon
  if (Math.abs(lonDiff) > 180) {
    lonDiff -= Math.sign(lonDiff) * 360
  }

  const lon = normalizeLongitude(from.lon + lonDiff * progress)
  const lat = from.lat + (to.lat - from.lat) * progress

  return { lon, lat }
}

function randomInRange(min, max) {
  return min + Math.random() * (max - min)
}

function createFlightState(route) {
  return {
    id: route.id,
    callsign: route.callsign,
    airline: route.airline,
    origin: route.origin,
    destination: route.destination,
    from: { ...route.from },
    to: { ...route.to },
    progress: randomInRange(0.05, 0.95),
    speedKmh: route.speedKmh + randomInRange(-35, 35),
    cruiseAltitudeM: route.cruiseAltitudeM,
  }
}

const flightStates = ROUTES.map((route) => createFlightState(route))

function advanceFlightState(state, elapsedHours) {
  const distanceKm = Math.max(haversineKm(state.from, state.to), 1)
  const progressDelta = (state.speedKmh * elapsedHours) / distanceKm

  state.progress += progressDelta

  if (state.progress >= 1) {
    state.progress -= 1

    const previousFrom = state.from
    state.from = state.to
    state.to = previousFrom

    const previousOrigin = state.origin
    state.origin = state.destination
    state.destination = previousOrigin
  }
}

function mapFlightState(state) {
  const position = interpolatePosition(state.from, state.to, state.progress)
  const headingDegValue = bearingDeg(state.from, state.to)

  const climbCurve = Math.sin(state.progress * Math.PI)
  const altitudeM = Math.max(2500, state.cruiseAltitudeM * climbCurve + 1200)

  return {
    id: state.id,
    callsign: state.callsign,
    airline: state.airline,
    origin: state.origin,
    destination: state.destination,
    lon: Number(position.lon.toFixed(6)),
    lat: Number(position.lat.toFixed(6)),
    speedKmh: Number(state.speedKmh.toFixed(1)),
    altitudeM: Number(altitudeM.toFixed(1)),
    headingDeg: Number(headingDegValue.toFixed(1)),
  }
}

function makeSnapshot(elapsedHours) {
  for (const state of flightStates) {
    if (elapsedHours > 0) {
      advanceFlightState(state, elapsedHours)
    }
  }

  return {
    type: 'snapshot',
    timestamp: new Date().toISOString(),
    flights: flightStates.map((state) => mapFlightState(state)),
  }
}

let latestSnapshot = makeSnapshot(0)

const clients = new Set()

function broadcastLatestSnapshot() {
  const payload = JSON.stringify(latestSnapshot)
  for (const client of clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload)
    }
  }
}

wss.on('connection', (socket) => {
  clients.add(socket)

  socket.send(JSON.stringify(latestSnapshot))

  socket.on('close', () => {
    clients.delete(socket)
  })

  socket.on('error', () => {
    clients.delete(socket)
  })
})

setInterval(() => {
  latestSnapshot = makeSnapshot(TICK_INTERVAL_MS / 3600000)
  broadcastLatestSnapshot()
}, TICK_INTERVAL_MS)

server.listen(PORT, () => {
  console.log(`Flight stream service: http://localhost:${PORT}`)
  console.log(`WebSocket endpoint: ws://localhost:${PORT}`)
})
