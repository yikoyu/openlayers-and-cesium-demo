<template>
  <div class="app-shell">
    <header class="global-header">
      <div class="brand">
        <strong>Flight Map Lab</strong>
        <span>OpenSky Realtime Demo</span>
      </div>

      <nav class="nav-links">
        <RouterLink to="/openlayers" class="nav-link" active-class="active">OpenLayers 2D</RouterLink>
        <RouterLink to="/cesium" class="nav-link" active-class="active">Cesium 3D</RouterLink>
        <RouterLink to="/threejs" class="nav-link" active-class="active">Three.js GLB</RouterLink>
      </nav>
    </header>

    <main class="page-main">
      <RouterView />
    </main>
  </div>
</template>

<script lang="ts" setup>
import { RouterLink, RouterView } from 'vue-router'
</script>

<style scoped>
.app-shell {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.global-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  padding: 12px 18px;
  border-bottom: 1px solid #cfdceb;
  background: linear-gradient(90deg, #f8fbff 0%, #eef4fb 100%);
}

.brand {
  display: flex;
  flex-direction: column;
  gap: 2px;
  color: #1e293b;
}

.brand strong {
  font-size: 16px;
}

.brand span {
  font-size: 12px;
  color: #64748b;
}

.nav-links {
  display: flex;
  gap: 10px;
}

.nav-link {
  text-decoration: none;
  color: #334155;
  border: 1px solid #cbd5e1;
  border-radius: 999px;
  padding: 6px 12px;
  font-size: 13px;
  font-weight: 600;
  background: #ffffff;
}

.nav-link.active {
  color: #1d4ed8;
  border-color: #93c5fd;
  background: #dbeafe;
}

.page-main {
  flex: 1;
  min-height: 0;
}
</style>
