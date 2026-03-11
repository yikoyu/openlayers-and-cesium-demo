<template>
  <aside class="side-panel">
    <h2>实时航班列表</h2>
    <p v-if="selectedFlight" class="selected">
      当前选中：<strong>{{ selectedFlight.callsign }}</strong>
    </p>

    <ul v-if="flights.length" class="flight-list">
      <li
        v-for="flight in flights"
        :key="flight.id"
        class="flight-item"
        :class="{ active: flight.id === activeFlightId }"
        @click="emit('select-flight', flight)"
      >
        <div class="flight-main">
          <strong>{{ flight.callsign }}</strong>
          <span>{{ flight.originCountry }}</span>
        </div>
        <div class="flight-route">ICAO24: {{ flight.id.toUpperCase() }}</div>
        <div class="flight-meta">
          <span>{{ Math.round(flight.speedKmh) }} km/h</span>
          <span>{{ Math.round(flight.altitudeM) }} m</span>
          <span>{{ Math.round(flight.headingDeg) }} deg</span>
        </div>
      </li>
    </ul>

    <p v-else class="empty">暂无可显示的航班数据</p>
  </aside>
</template>

<script lang="ts" setup>
import type { FlightInfo } from '../composables/useOpenSkyFlights'

interface FlightListPanelProps {
  flights: FlightInfo[]
  activeFlightId: string
  selectedFlight: FlightInfo | null
}

defineProps<FlightListPanelProps>()

const emit = defineEmits<{
  (event: 'select-flight', flight: FlightInfo): void
}>()
</script>

<style scoped>
.side-panel {
  background: #ffffff;
  border: 1px solid #d7e2ef;
  border-radius: 14px;
  padding: 12px;
  overflow-y: auto;
  box-shadow: 0 6px 20px rgb(15 23 42 / 0.08);
}

.side-panel h2 {
  margin: 0 0 8px;
  font-size: 18px;
  color: #1e293b;
}

.selected {
  margin: 0 0 10px;
  color: #334155;
  font-size: 14px;
}

.flight-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.flight-item {
  border: 1px solid #dbe4ef;
  border-radius: 10px;
  padding: 10px;
  cursor: pointer;
  background-color: #f8fbff;
}

.flight-item.active {
  border-color: #fb923c;
  box-shadow: inset 0 0 0 1px #fdba74;
  background-color: #fff7ed;
}

.flight-main {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  color: #0f172a;
  font-size: 14px;
}

.flight-route {
  margin-top: 6px;
  font-size: 13px;
  color: #334155;
}

.flight-meta {
  margin-top: 6px;
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  color: #64748b;
  font-size: 12px;
}

.empty {
  margin: 12px 0 0;
  color: #64748b;
  font-size: 14px;
}

@media (max-width: 1024px) {
  .side-panel {
    max-height: 36vh;
  }
}
</style>
