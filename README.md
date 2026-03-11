# Flight Map Lab（OpenLayers + Cesium + Three.js）

本项目提供三个路由页面：

- `/openlayers`：OpenLayers 2D 地图版（天地图底图）
- `/cesium`：Cesium 3D 地球版
- `/threejs`：Three.js 模型练习页（加载 `iphone-17-pro-max.glb`）

前两个页面都支持：

- 航班点位实时刷新
- 航班轨迹线（最近采样点）
- 点击地图或列表联动选中

## 安装

```bash
pnpm install
```

## 配置

在项目根目录创建 `.env.local`：

```ini
VITE_TDT_KEY=your_tianditu_token
```

说明：

- `VITE_TDT_KEY` 仅 `/openlayers` 页面需要
- `/cesium` 页面默认使用 OSM 影像，不依赖天地图 Token

## 启动

```bash
pnpm dev
```

访问：

- `http://localhost:5173/openlayers`
- `http://localhost:5173/cesium`
- `http://localhost:5173/threejs`

## 数据来源

- OpenSky：`https://opensky-network.org/api/states/all`
- 前端轮询间隔默认 30 秒
