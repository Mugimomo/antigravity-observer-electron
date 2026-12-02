# Antigravity Observer Electron · 独立桌面猫娘额度与跨对话观察挂件

[![version](https://img.shields.io/badge/version-v0.3.3-6366f1.svg)](https://github.com/Mugimomo/antigravity-observer-electron)
[![Antigravity](https://img.shields.io/badge/Antigravity-2.36.0-8b5cf6.svg)](https://github.com/Mugimomo/antigravity-observer-electron)
[![Platform](https://img.shields.io/badge/Platform-Windows-10b981.svg)](#快速开始)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

基于 [yunjuanyunshu114-byte/antigravity-observer](https://github.com/yunjuanyunshu114-byte/antigravity-observer) 提取并重构的**独立 Electron 桌面版** Google Antigravity 猫娘挂件与额度 / 跨对话状态监测工具，详情面板布局与交互参考了 [libing93920/CodexStatus](https://github.com/libing93920/CodexStatus)。

**无需修改 Antigravity 客户端 `app.asar`**，脱离主窗口独立常驻桌面，可与原版应用内观察窗插件完全无冲突共存。

---

## 核心特性

1. **真正跨对话全局监测（适配 Antigravity `2.36.0`）**
   - 实时监测所有项目与工作区下的全部正式对话，按 `待确认 > 思考中 > 最近活跃` 自动调度猫娘状态。
   - 切到空白对话或切出 Antigravity 后，只要后台仍有对话思考，猫娘保持「吃大米」并显示迷你状态角标；待机时纯立绘零遮挡。
   - 自动过滤未提升的 `btw` 侧边对话与子代理（待提升为正式对话后再展示），同时保留其真实消耗计入总量与额度统计。
   - 适配 Antigravity `2.36.0` 轨迹懒加载，冷启动零活跃轨迹时同样秒连在线并加载完整正式对话列表与实时额度。
   - 每个对话独立维护 `turnBaseline`，后台回合完成自动弹出 **10 秒消耗播报气泡**（额度变化 + 本轮新增 Token）。

2. **三栏悬浮详情面板 & 桌面观察窗**
   - **额度页**：Gemini / Claude 等模型组切换、5h / 1周双额度卡片与重置倒计时、接入 `agyreset.com` 的**官方全局重置 / 预告情报条**（联动猫娘耳畔单槽位 RPG 优先级队列与 10 秒播报气泡）、**1天（3h 分桶）/ 7天 / 30天**交互柱状图（悬停查看新输入、缓存命中与输出明细）。
   - **对话页**：跨对话实时列表，点击行查看上下文与 Token 拆解，独立 `📌` 按钮控制猫娘气泡固定追踪，支持一键置前 Antigravity 窗口。
   - **设置页**：内置 **7 套五帧猫娘皮肤**一键切换（经典紫瞳 / 粉金异瞳 / 星夜睡衣 / 星语女仆 / 星海泳装 / 极光幻彩 / 冬日星语）、挂件/气泡缩放、气泡样式（**进度条 / 文字描述**）、互动气泡自动收起时长（悬停暂停）、透明度、自定义 5 帧立绘、离线音效、自定义台词、提醒与全屏避让开关、开机自启。
   - **底栏控制**：显式 **`↻ 刷新`** 按钮强制重扫 hub 并同步最新数据，休眠唤醒 / 锁屏解锁也会自动重连刷新。
   - **独立上下文观察窗口**：随时打开查看任意对话的 `System / Tools / Chat` 构成、活跃 `SKILL.md`、最重步骤与高频读写文件（并采用 `responseOutputTokens` 中位数采样，避免深度推理模型 `tok/s` 测速虚高）。

3. **多窗口透明悬浮 & 丝滑摸头交互**
   - 拆分 `petWindow` / `bubbleWindow` / `panelWindow` / `observerWindow` 与系统托盘，拖拽吸附屏幕四边，靠左自动镜像翻转。
   - **连续摸头三段循环**：左键连续点击猫娘或气泡均可在 `额度进度条 → 随机/自定义台词 → 收起` 间丝滑循环；支持可配置自动收起与悬停暂停，高阈值防误触拖拽。
   - 出现权限/命令审批或提问待确认时，**点击猫娘或提醒气泡自动将 Antigravity 拉到最前**。
   - **全屏避让**：全屏游戏或视频时自动隐藏挂件与普通播报，可配置是否放行待确认提醒。
   - **离线缓存模式**：Antigravity 关闭后自动展示上次同步的额度、实时倒计时与本地 Token 历史统计。

4. **与原插件安全共存**
   - 独立配置存储在 `%APPDATA%\antigravity-neko-desktop\prefs.json` 与 `quota_cache.json`。
   - 首次启动仅**只读**导入原插件的外观/音效偏好，**绝不写入或修改**原插件的 `hud_prefs.json`。

---

## 快速开始

### 前置要求
- Windows 10 / 11
- [Node.js](https://nodejs.org/) 18+
- 已安装并登录 Google Antigravity 客户端

### 从源码运行

```bash
git clone https://github.com/Mugimomo/antigravity-observer-electron.git
cd antigravity-observer-electron
npm install
npm start
```

Windows 下安装完依赖后，也可以直接双击根目录的 [`启动猫娘桌面挂件.bat`](./启动猫娘桌面挂件.bat) 无黑框后台启动。

---

## 一键打包

直接双击 [`双击一键打包.bat`](./双击一键打包.bat)，按回车即可生成支持应用内更新的 Windows 安装包（完成后自动打开 `dist\` 目录）：

```bash
npm run build:portable   # 绿色单文件版 (.exe，双击即用，适合分享给朋友)
npm run build:nsis       # Windows 安装包 (.exe)
npm run build:dir        # 免安装文件夹 (dist/win-unpacked)
npm run build:all        # 同时打包单文件版 + 安装包
```

### 应用内更新

安装版和便携版会在启动后自动检查 GitHub Release，也可以在托盘或「设置 → 版本与更新」手动检查。检测到新版本时，猫娘耳畔会自动弹出 RPG 任务叹号与漫画风强调线提示（附可选静音提示音，左键直达更新卡片、右键暂时忽略当前版本）；安装版可在应用内下载并点击「立即安装并重启」静默覆盖安装，便携版则可一键打开 Release 页面手动下载替换。

### 发布新版本

将 `package.json` 的版本更新到 `X.Y.Z`，提交后运行 `git tag vX.Y.Z && git push origin vX.Y.Z`。GitHub Actions 会创建草稿 Release，构建并上传 Windows 安装包、便携版和更新文件，然后发布 Release。也可以在 Actions 中手动运行 Release 工作流，使用所选分支或标签的版本，可选填匹配的标签并标记为预发布。

---

## 校验与测试

```bash
npm run check   # 全部 JS 语法检查
npm test        # 状态机、离线/在线遥测和更新器单元测试
```

---

## 开源致谢

本项目站在以下优秀开源项目的肩膀上构建，特此致谢：
- [yunjuanyunshu114-byte/antigravity-observer](https://github.com/yunjuanyunshu114-byte/antigravity-observer)（MIT License）：提供核心猫娘 7 套内置皮肤立绘、离线音效、五帧互动机制、进度条气泡与 Antigravity Language Server / Transcript 观测思路（并一并致谢原仓库社区贡献者 `@a5307314`、`@shaojiuli`、`@NAGOTOXIMU`、`@Akar1Sk` 等）。
- [libing93920/CodexStatus](https://github.com/libing93920/CodexStatus)：多窗口透明悬浮架构、三栏详情面板与用量统计卡片视觉参考。
- 原仓库致谢的上游灵感项目：`MeteorNOX/DeepSeek-Balance-Whale-Widget`、`Void-LifeStream/dsh-gemini-kitten-widget`、`Sutera-Diffusus/dsh-whale-musume` 等。

## 开源协议

基于 [MIT License](./LICENSE) 开源。
