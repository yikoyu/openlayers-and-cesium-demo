<template>
  <div class="flight-page">
    <header class="topbar">
      <h1>Cesium 3D 国际实时航班</h1>
      <div class="meta">
        <span class="status-tag" :class="loadState">{{ statusLabel }}</span>
        <span>数据源: OpenSky</span>
        <span>航班数: {{ flights.length }}</span>
        <span>刷新间隔: {{ refreshIntervalSeconds }}s</span>
        <span v-if="lastUpdated">更新时间: {{ lastUpdated }}</span>
      </div>
    </header>

    <main class="layout">
      <CesiumMapPanel
        :flights="flights"
        :active-flight-id="activeFlightId"
        :selected-flight="selectedFlight"
        :error-message="errorMessage"
        :tdt-token="tdtToken"
        @select-flight="selectFlight"
      />

      <FlightListPanel
        :flights="flights"
        :active-flight-id="activeFlightId"
        :selected-flight="selectedFlight"
        @select-flight="selectFlight"
      />
    </main>
  </div>
</template>

<script lang="ts" setup>
import { onMounted } from 'vue'
import CesiumMapPanel from '../components/CesiumMapPanel.vue'
import FlightListPanel from '../components/FlightListPanel.vue'
import { useOpenSkyFlights } from '../composables/useOpenSkyFlights'

const tdtToken = (import.meta.env.VITE_TDT_KEY as string | undefined)?.trim() ?? ''

const {
  flights,
  lastUpdated,
  errorMessage,
  loadState,
  statusLabel,
  activeFlightId,
  selectedFlight,
  refreshIntervalSeconds,
  startPolling,
  selectFlight,
} = useOpenSkyFlights()

onMounted(() => {
  startPolling()
})
</script>

<style scoped>
.flight-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: radial-gradient(circle at top, #eef4fb 0%, #e6edf7 45%, #dde7f4 100%);
}

.topbar {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 20px;
  border-bottom: 1px solid #dbe4ef;
  background-color: #ffffff;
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

.status-tag.ready {
  color: #166534;
  background-color: #dcfce7;
  border-color: #86efac;
}

.status-tag.loading {
  color: #854d0e;
  background-color: #fef3c7;
  border-color: #fde68a;
}

.status-tag.error {
  color: #991b1b;
  background-color: #fee2e2;
  border-color: #fecaca;
}

.layout {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 1fr 340px;
  gap: 12px;
  padding: 12px;
}

@media (max-width: 1024px) {
  .layout {
    grid-template-columns: 1fr;
  }
}
</style>
