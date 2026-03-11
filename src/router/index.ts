import { createRouter, createWebHistory } from 'vue-router'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/',
      redirect: '/openlayers',
    },
    {
      path: '/openlayers',
      name: 'openlayers',
      component: () => import('../views/OpenLayersView.vue'),
    },
    {
      path: '/cesium',
      name: 'cesium',
      component: () => import('../views/CesiumView.vue'),
    },
    {
      path: '/threejs',
      name: 'threejs',
      component: () => import('../views/ThreeJsView.vue'),
    },
  ],
})

export default router
