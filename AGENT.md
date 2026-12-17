# AGENT.md — PaperPuppet (SOPP / 「纸偶」) AI 协作开发指南

本指南面向参与 **PaperPuppet（Sakarwei Open PaperPuppet / SOPP）** 角色模型制作与前端页面集成的 AI 编程助手及开发者。阅读本文档即可在不改动核心引擎代码的前提下，准确完成新角色建模、配置调优及宿主网页交互开发。

---

## 0. 绝对红线（所有 AI 执行任务前必读）

在执行任何角色建模或前端页面集成任务时，**必须严格遵守以下三条规则**：

1. **不得修改项目运行时 JS 文件**：`js/` 目录下的全部 11 个 JS 文件为只读核心引擎代码，**严禁修改、删除或重命名**（除非用户明确发起针对引擎源码的专项重构任务）。
2. **不得修改无关模型**：只操作当前任务指定的目标角色目录（例如 `characters/<new-character>/`），**严禁修改或污染 `characters/demo/`、`characters/maneki-neko-girl-zyl/` 等其他已有角色目录及素材**。
3. **制作完新模型必须更新角色清单 `characters/manifest.json`**：新角色目录建好后，**务必在 `characters/manifest.json` 的 `available` 数组中登记该角色的条目**（含 `id`、`folder`、`name`、`author`、`files`），否则运行时无法识别与加载该模型；如需设为默认角色或演示角色，同步确认 `manifest.json` 的 `default`、`config.json` 的 `model` 或宿主页 `sopp_config.model`。

---

## 1. 项目概览与架构速查

SOPP 是一个零构建、纯原生 ES Modules 的网页虚拟形象呈现程序，受皮影戏与纸偶启发：不使用网格变形，而是通过 **SVG 舞台 + 图层拼装 + 树状骨骼 + 关键帧变换 + 变体/显隐切换 + 多组视线追踪 + 气泡对话 + 日程调度** 驱动角色。

### 1.1 目录结构

```text
PaperPuppet/
├── config.json                  # 全局默认配置（画布尺寸、渲染模式、对话/日程/视线开关）
├── stage.html                   # 独立全屏演示舞台（开发与调试模型首选入口）
├── doc-demo.html                # 宿主页面内嵌角色演示（含 sopp_config 注入与窄屏隐藏示例）
├── characters/
│   ├── manifest.json            # 【必改】角色总清单（所有可用角色必须在此登记）
│   ├── demo/                    # 官方参考全功能示例角色（覆盖全部 JSON 写法，勿改！）
│   └── maneki-neko-girl-zyl/    # 第二个示例角色及原始 PSD/导出 JSON（勿改！）
├── js/                          # 【禁止修改】核心运行时 ES Modules（11 个文件）
└── tools/
    ├── psd2layers.py            # 步骤 1 工具：PSD → 图集 PNG + 同名层树 JSON
    └── layers2model.py          # 步骤 2 工具：层树 JSON → image / layout / skeleton 三件套
```

### 1.2 核心 JS 模块职责与依赖拓扑（只读参考）

理解引擎行为时可查阅对应模块（如需查看详细函数注释，可先在本地副本应用根目录的 `paperpuppet-comments.patch`）：

```text
stage.html / 宿主页面
  └─ js/app.js                    # 启动装配、配置合并、资源加载、挂载 window.sopp_* / window.sopp
       ├─ js/character-model.js   # SVG 舞台挂载、帧循环、表情/眨眼/视线/指针命中总控
       │    ├─ js/asset-source.js # 三种素材载体适配（png-atlas / svg-defs / svg-flat）
       │    │    └─ js/svg-convert.js  # 运行时强依赖（解析 SVG）+ lib/flat 互转工具
       │    ├─ js/skeleton.js     # 树状骨骼与分组（each / rigid）世界矩阵求值
       │    ├─ js/action-engine.js# 常驻循环 / 开场 / 一次性动作 / 拖拽交互调度
       │    │    └─ js/animation-engine.js # 纯函数关键帧插值与 SVG transform 编译
       │    └─ js/segment-store.js# 多来源 SVG transform 片段存储与按序拼接
       ├─ js/dialogue.js          # 气泡 UI、台词池合并/抽签、变量插值、逐段表情与打字机
       │    └─ js/sopp_bbcode.js  # 白名单 BBCode 解析（[b]/[color]/[url]/[next]/[container=]）
       └─ js/schedule.js          # 时区日程调度（Schedule）与暂离替身遮罩（ScheduleOverlay）
```

### 1.3 本地运行与调试前提

- **必须通过 HTTP 服务器访问**（直接用 `file://` 打开 HTML 会因浏览器跨域限制导致 `fetch` 加载 JSON 失败）：
  ```bash
  # 在项目根目录运行任意静态服务器，例如：
  python -m http.server 8000
  # 随后在浏览器打开：
  # http://localhost:8000/stage.html
  # http://localhost:8000/doc-demo.html
  ```
- **JSON 语法严格校验**：所有配置文件均由原生 `JSON.parse` 解析，**不可含尾随逗号或 `//` 注释**（如需说明请使用 `"$comment"` 或 `"description"` 字段）。

---

## 2. 教 AI 如何制作一个「纸偶」模型

制作新角色时，在 `characters/<char-id>/` 下创建独立目录（推荐使用小写英文/连字符 ID，如 `my-cat-girl`），并按以下流程推进。**以 `characters/demo/` 下的全套 JSON 作为最高参考样本**。

### 2.1 完整制作流水线

| 阶段 | 产出物 | 做法与关键要求 |
| :--- | :--- | :--- |
| 1. 美术拆层准备 | `<source>.psd` | 任何需要独立运动、眨眼、换表情或视线跟随的部位（如后发、发梢、眼白、瞳孔、闭眼、各口型、脸红、左右臂）必须拆为独立可见图层；隐藏层/隐藏组不会被导出。**图层名与组名不可重名，且组名不能与图层名交叉重名**。 |
| 2. 拆层生成图集 | `character.png` + `character.json` | 需 `pip install "psd-tools>=1.7.0"`，在根目录运行：<br>`python tools/psd2layers.py --datas path/to/art.psd characters/<char-id>/character.png`<br>（注意不要加 `--frame`，该参数会画品红调试边框）。 |
| 3. 生成基础三件套 | `image.json`、`layout.json`、`skeleton.json` | **推荐（AI 参考 demo 生成）**：先读 `characters/<char-id>/character.json`（`psd2layers.py --datas` 产物），并以 `characters/demo/` 的 `image.json`、`layout.json`、`skeleton.json` 为结构与命名范本，生成新角色三件套：把中文/杂乱图层名整理为语义英文 ID，将同部位多形态（如 `mouth-*`、`eye-pupil-*`）归并为 `layout.bindings[layerId].variants`，骨骼树 `pivot` 与 `layout.parts[href].place` 的写法照 demo 对齐。<br>**备选方案（脚本自动生成，仅在图层名已规范 / 只需快速出草稿时用）**：`python tools/layers2model.py --json characters/<char-id>/character.json --dir characters/<char-id> --scale <k> --origin <ox> <oy> --canvas 400 600 --write`；生成后仍需对照 demo 三件套复核语义 ID 与 variants。 |
| 4. 补全动态与交互配置 | `animations.json`、`actions.json`、`gaze.json` | 补写眨眼名单、命名表情预设、待机循环/互动关键帧动画、摸头/点击动作与视线分组参数。 |
| 5. 补全人设与日程 | `persona.json`、`schedule.json` | 编写人设资料、气泡样式、触发器、台词库、节日台词包及可选日程暂离规则。 |
| 6. 登记清单（必做！） | `characters/manifest.json` | **在 `available` 数组中新增该角色条目**。 |
| 7. 实测验证 | 浏览器 `stage.html` + DevTools | 切到新角色，逐项检查渲染层序、表情、眨眼、视线、拖拽/按钮动作、台词与虚拟时间日程。 |

---

### 2.2 八大角色 JSON 文件规范与核心要点

以下为 `png-atlas` 模式（SOPP 当前主推标准模式）下各文件的核心契约：

#### ① `image.json`（材质裁切与图层定义）
- `$schema`: `"SOPP/image@1"`
- `canvas`: `{ "width": 400, "height": 600, "viewBox": "0 0 400 600" }`（**务必与 `config.json` 的 `size` 保持一致**，因为 `app.js` 会用 `config.size` 覆盖 `image.canvas`，而坐标 `place`/`anchor`/`pivot` 均基于建模画布尺寸）。
- `source`: `{ "kind": "png-atlas", "file": "character.png", "atlas": { "width": <图集总宽>, "height": <图集总高>, "scale": 2 } }`。
- `elements`: 以 `"#<元素ID>"` 为键，声明图集内裁切框 `{ "box": [x, y, w, h] }`。
  - 若需要为单个元素使用独立图片文件，可写 `{ "path": "extra.png", "size": [w, h] }`（省略 `box` 即整图拉伸至 `place`）。
  - 可选定义 `"#blank": { "box": [0, 0, 1, 1] }` 指向图集中的 1×1 透明区，供隐藏独占层时兜底使用。
- `layers`: 数组，每项含 `{ "id", "label", "transform", "part": "#<元素ID>", "anchor": [ax, ay] }`。
  - `anchor` 是该层单独做关键帧旋转/缩放时的默认枢轴（一般取几何中心或发根悬挂点）。

#### ② `layout.json`（摆放坐标、变体绑定、点击热区与绘制顺序）
- `$schema`: `"SOPP/layout@1"`
- `parts`: 以 `"#<元素ID>"` 为键，声明画布摆放框 `{ "place": [x, y, w, h] }`。**凡在 `image.layers` 或变体中引用的 `#id`，必须同时存在于 `image.elements` 与 `layout.parts`（缺一即挂载报错）**。
- `bindings`: 按 `layer.id` 配置部件映射、多变体与默认显隐：
  ```json
  "mouth": {
    "part": "#mouth-normal",
    "default": "normal",
    "variants": {
      "normal": "#mouth-normal",
      "smile": "#mouth-smile",
      "surprised": "#mouth-surprised"
    }
  },
  "blush": {
    "part": "#blush",
    "visible": false
  }
  ```
  > 初始隐藏的层（如 `eye-closed`、`blush`、`face-flush`）请设 `"visible": false`，引擎启动时不建 DOM，切换表情或眨眼时会自动按 `order` 惰性插入正确层级。
- `hitRegions`: 虚拟透明点击热区数组（**推荐用它替代直接依赖可见像素点击**），支持用 `layers` / `parts` 代理底层元素命中：
  ```json
  {
    "id": "hit-head",
    "region": "head",
    "place": [50, 35, 300, 190],
    "part": "#hit-head",
    "layers": ["hair-outer", "hair-bang"]
  }
  ```
- `order`: **唯一决定绘制层级（背景 → 前景）的图层 ID 数组**。未列入 `order` 的常规图层**不会被绘制**！（仅 `hitRegions` 会自动追加到最顶层）。

#### ③ `skeleton.json`（骨骼树与分组，可选）
- 若角色不需要骨骼联动，可写空对象 `{}`（引擎自动建画布中心兜底 `root` 骨骼）。
- 需要点头、身体前倾、双臂摆动、整体转身时，按 `SOPP/skeleton@1` 编写：
  - `bones`: 每根骨骼**必须显式声明 `pivot: [x, y]`**（关节点坐标，如颈部底部、肩点、髋点，**不要盲目照搬图层的几何中心 `anchor`**！），并用 `layers: [...]` 声明直属图层；同一图层不可归属两根骨骼；未认领层自动挂 `root`；**骨骼 ID 不得与图层 ID 重名**（动作解析时骨骼优先于图层）。
  - `groups`: 支持两种模式：
    - `"mode": "each"`：成员各自绕自己的 `pivot` 运动（如双臂 `"arms"`、双腿 `"legs"`）。
    - `"mode": "rigid"`：以分组自身 `pivot` 为统一父矩阵带动成员及其全部子骨骼（如整体镜像 `"all"`、上半身前倾 `"upperBody"`）。
  - `layerOverrides`: 优先级高于 `image.json`，可修正个别层的 `anchor` 或 `transform`。
  - `initialPose`: 可选开场非中性姿态 `{ "bones": { ... }, "groups": { ... } }`。
  - 注意：`skeleton.json` **绝不控制绘制顺序**，不写 `drawOrder`。

#### ④ `animations.json`（眨眼、命名表情预设、关键帧片段与自动播放）
- `blink`（`$schema: "SOPP/blink@3"`）：
  - `elements`: 登记所有参与眨眼的图层及其归属眼别 `[{ "id": "eye-pupil", "eye": "both" }, ...]`。
  - `eyes`: 为每个眼别定义 `open: [...]` 与 `closed: [...]` 图层名单（均可覆盖独立 `timing`：`intervalMs`、`closeMs`、`doubleBlinkChance`、`doubleBlinkGapMs`、`phaseMs`）。
  - 可选 `pattern: { "loopMs": 4000, "steps": [{ "at": 0, "states": { "both": "open" } }, ...] }` 替代随机定时。
- `expressions`: 命名表情预设映射表，支持 `$label`、`$comment`，键值可为：
  - 布尔显隐（`"blush": true` / `"eye-closed": false`）；
  - 变体名（`"mouth": "smile"`，要求 `layout.bindings.mouth.variants` 中存在 `"smile"`）；
  - 直换素材 ID（`"mouth": "#mouth-smile"`）；
  - 复合对象（`{ "variant": "smile", "visible": true, "keep": false }`）。
- `initialExpression`: 初始表情名（须存在于 `expressions` 中，默认 `"normal"`）。
- `clips`: 关键帧动画字典，每个片段含：
  - `timing`:
    - 循环：`{ "mode": "loop", "periodMs": 2500, "wave": "cosine" | "triangle" | "saw" | "linear", "phase": 0, "easing": "linear" | "smooth" }`
    - 一次性：`{ "mode": "once", "durationMs": 700, "easing": "smooth" }`
    - 拖拽输入：`{ "mode": "input", "from": "dx" | "dy" | "travel" | "press" | "wave", "scale": 1, "clamp": [-1, 1], "easing": "linear" }`
  - `center`（可选）：`[x, y]`、`'anchor'`、`'place'`、`'pivot'`/`'local'`（骨骼目标默认局部 `[0,0]` 即绕骨骼 `pivot`）。
  - `keyframes`: `{ "<targetId>": [{ "at": 0, "rotation": 0, "location": [x,y], "relative_position": [dx,dy], "move": [dx,dy], "scale": 1, "scaleX": 1, "scaleY": 1, "flip": "x"|"y"|"xy", "flipX": 0, "flipY": 0 }, ...] }`。
    - `<targetId>` 可为 `'figure'`、骨骼/分组 ID 或图层 ID。
- `play`: 页面启动即常驻循环播放的 `clipId` 字符串数组（如 `["hairTipSwing", "hairBackSway"]`）。

#### ⑤ `actions.json`（动作调度、拖拽互动与点击表情回退，可选）
- `actions`: 动作字典，每个动作必须引用 `animations.json` 的有效 `clipId`：
  - **一次性动作**：`{ "label", "animation": "<clipId>", "exclusive": true, "ui": { "button": true, "label": "点头" }, "trigger": { "regions": [...], "layers": [...], "parts": [...] }, "onStart": {...}, "onStop": {...} }`。
  - **拖拽交互动作**（如摸头 `pat-head`）：
    ```json
    "drag": {
      "trigger": { "regions": ["head"], "layers": ["hair-outer"], "startThresholdPx": 6 },
      "input": { "referencePx": 400, "travelPx": 160, "wavePeriodMs": 900 },
      "animations": ["pat-head_dx_1"],
      "releaseMs": 260,
      "holdOnRelease": false,
      "emitMoveMs": 150
    }
    ```
  - `onStart` / `onStop` 联动字段：`{ "restore": true|false, "emotion": "enjoy"|{...}, "lines": { "content": "...", "emotion": "..." } }`。执行顺序恒为 `restore` → `emotion` → `lines`。
- `tapExpression`（可选）：当点击某区域未触发对话（或对话未消耗事件）时的兜底切表情规则，支持 `byPart` > `byLayer` > `byRegion` > 根级默认，以及 `mode: "random" | "cycle" | "fixed"`、`pool: [...]`、`expression: "..."`。

#### ⑥ `gaze.json`（多组视线追踪，可选）
- `$schema`: `"SOPP/gaze@3"`
- `groups`: 数组，每组独立控制一组图层的逐帧平移（如瞳孔、眼白、嘴、后发各用不同 `followScale` 形成伪 2.5D 视差）：
  - 核心参数：`id`、`layers`、`single`、`maxX`、`maxY`、`ease`（平滑系数，越小越柔）、`deadzonePx`、`eyeCenterY`（眼部在舞台中的纵向比例，默认 `0.32`）、`followScale`、`offset: { x, y }`、`bounds: { mode: "rect"|"ellipse"|"part", minX, maxX, minY, maxY, framePart, padding }`。
- `modes`: 定义可用模式配置（推荐至少配齐 `off`、`mouse`、`user`；`click` 模式引擎原生支持，未单配时自动复用 `mouse`）。
- 原则：`gaze.json` **只做平移偏移，不干涉显隐与素材切换**。

#### ⑦ `persona.json`（人设、气泡样式、台词库与特殊日期包，必需）
- 必需字段：`id`、`name`、`lines`、`triggers`。
- `bubble`: `{ "showNameplate": true, "accent": "#443399", "charMs": 42, "holdMs": 3000 }`（`charMs <= 0` 关闭打字机效果）。
- `profile` & `variables`: 扁平模板变量源，台词中可用 `{name}`、`{id}`、`{user}`、`{region}`、`{expression}`、`{expressionLabel}` 等占位符。
- `introAnimation`（可选）：开场动画配置，支持单字符串 `"clipA"`、字符串数组（随机挑 1 个）或二维数组 `[["clipA", "clipB"], ["clipC"]]`（随机挑 1 组串行播放）。
- `lines`: 台词池字典（支持数组池和对象分桶池），每条台词支持：
  - 纯字符串 `"你好，{user}"`（**注意：纯字符串不会继承外层台词包的兜底 `pack.emotion`**）；
  - 对象 `{ "content": "文案" | ["段1", null, "段3"], "emotion": "smile" | ["a","b"] | "--random" | "--cycle" | { "$expression": "happy", "blush": true } | null, "mode": "random"|"cycle", "holdSeconds": 3 | [3, -1, 4], "long_interaction": false }`。
    - 分段数组中 `null` 或空串表示沉默段（隐藏气泡等待对应秒数后继续）；
    - `holdSeconds` 为负数（如 `-1`）表示永久停留，等待 BBCode `[next]`/`[close]` 或外部 JS 推进；
    - 兼容别名 `seconds`、`durations`。
- `triggers`: 事件键映射到台词池，常用键名：
  - `"intro"`：启动时自动触发；
  - `"tap:<region>"`：点击 `layout.hitRegions` 中对应 `region` 时触发（如 `"tap:head"`、`"tap:body"`、`"tap:mouth"`）；
  - 每项格式：`{ "pool": "general" | "byExpression.body", "indexBy": "expression", "order": "sequence"|"random"|"shuffle" }`。
- `specialDays`（可选）：按日期/时段自动激活的节日台词包数组，字段包含 `id`、`label`、`when`（语法同 `schedule.json`）、`priority`（越大越优先）、`mode`（`"mix"`/`"prepend"`/`"append"`/`"override"`）、`emotion`、`emotionMode`、`variables`、`triggers`、`lines`。

#### ⑧ `schedule.json`（日程暂离与时段台词包，可选）
- `$schema`: `"SOPP/schedule@1"`
- `timezone`: IANA 时区名（如 `"Asia/Shanghai"`）。
- `onClick`: 默认替身遮罩点击行为：`"ignore"`（忽略）| `"summon"`（永久召唤）| `"summon_and_back"`（召唤 N 秒后自动回到暂离）。
- `summon`: `{ "expression": "happy" }`，召唤回来时切换的表情；`summonSeconds` 可配默认限时秒数（默认 `6`）。
- `rules`: 规则数组：
  - `when`: 支持 `date`（`"MM-DD"`/`"YYYY-MM-DD"`）、`dates[]`、`fromDate`+`toDate`（支持跨年）、`months[]`（1~12）、`days[]`（0=周日…6=周六）、`from`+`to`（`"HH:MM"`，支持跨午夜如 `"23:00"`~`"07:00"`）、`at`+`durationMin`；无时间字段默认全天。
  - `action`（可选）：有 `action` 才触发暂离替身遮罩（按数组顺序取首条命中规则），含 `art`（相对角色目录图片路径）、`text`、`caption`、`hint`、`onClick`、`summonSeconds`。
  - `dialogue`（可选）：仅含 `dialogue` 的规则不会让角色暂离，只会把时段台词包注入 `Dialogue`（所有命中规则的 `dialogue` 均生效）。

---

### 2.3 登记到 `characters/manifest.json`（必做步骤）

完成模型文件后，**必须**编辑 `characters/manifest.json`，在 `available` 数组中追加新条目：

```json
{
  "id": "my-new-character",
  "folder": "my-new-character",
  "name": "我的新角色",
  "author": "AuthorName",
  "files": {
    "art": { "png": "character.png" },
    "image": "image.json",
    "layouts": { "png": "layout.json" },
    "animations": "animations.json",
    "persona": "persona.json",
    "gaze": "gaze.json",
    "actions": "actions.json",
    "skeleton": "skeleton.json",
    "schedule": "schedule.json"
  }
}
```

- **默认文件名省略规则**：若文件均按标准名存放（`character.png`、`image.json`、`layout.json`、`animations.json`、`persona.json`、`gaze.json`、`actions.json`、`skeleton.json`、`schedule.json`），`files` 中省略的键会自动使用默认文件名；若某角色**不需要**骨骼或日程，可显式设为 `"skeleton": false` / `"schedule": false`。
- **切勿破坏现有条目**：保留 `available` 中原有的 `demo` 与 `maneki-neko-girl-zyl` 条目不变。

---

## 3. 教 AI 如何将模型结合前端页面进行开发

### 3.1 最小 HTML 嵌入骨架与配置注入

将角色嵌入任意业务页面时，只需放置四个约定的 `sopp_*` 容器、引入 `./js/app.js` 模块脚本，并声明 `sopp_config` 覆写配置（完整示例见 `doc-demo.html` 与 `stage.html`）：

```html
<div id="sopp_ni_html_element">
  <!-- 1. 舞台容器（气泡也会自动挂载到 #sopp_app 内） -->
  <div id="sopp_app">
    <svg id="sopp_stage" xmlns="http://www.w3.org/2000/svg" aria-label="角色立绘"></svg>
  </div>
  <!-- 2. 日程暂离替身遮罩（不需要日程时仍建议保留 hidden 占位） -->
  <div id="sopp_schedule_overlay" hidden></div>
  <!-- 3. 动作按钮栏（actions.json 中 ui.button=true 的动作会自动挂入此处） -->
  <div id="sopp_action_buttons"></div>

  <!-- 4. 加载入口模块与页面级配置 -->
  <script type="module" src="./js/app.js"></script>
  <script>
    const sopp_config = {
      model: "my-new-character",
      size: [400, 600],
      ignore_mouse: false,
      gaze: { enabled: true, mode: "mouse" },
      dialogue: {
        speak: true,
        enable_bbcode: true,
        lineOrder: "shuffle"
      },
      schedule: { enabled: true, pollMs: 60000 }
    };
  </script>
</div>
```

**配置生效机制与优先级**：
- 合并顺序：`DEFAULT_CONFIG`（`app.js` 内置） ← 根目录 `config.json` ← 页面 `sopp_config`（同时支持顶层 `const sopp_config` 和 `window.sopp_config`）。
- 由于 `<script type="module">` 默认带 `defer` 延迟执行特性，紧跟其后的同步 `<script>const sopp_config = ...</script>` 会在模块执行前求值完毕，能够可靠生效。
- 命名隔离：所有 DOM ID、CSS 类与全局 API 均使用 `sopp_` / `sopp.` 前缀，防止与宿主页已有框架或脚本冲突。

### 3.2 宿主页面必备 CSS 类参考

引擎 JS **不会自动向页面注入 CSS**，宿主页面必须自行定义（或从 `stage.html` / `doc-demo.html` 拷贝定制）以下选择器样式：

| 选择器 / 变量 | 作用 |
| :--- | :--- |
| `#sopp_app` | 角色外层定位容器（全屏 flex 或侧边栏 `position: fixed`）；气泡相对它绝对定位，需设 `position: relative` 或 `fixed`。 |
| `#sopp_stage` | SVG 舞台元素；建议设置 `aspect-ratio: 2 / 3`、`user-select: none`、`touch-action: manipulation`。 |
| `.sopp_dialogue_bubble` / `.sopp_dialogue_visible` | 对话气泡容器及其显示过渡态（由 JS 切换 `.sopp_dialogue_visible` 与 `visibility`）。 |
| `.sopp_dialogue_nameplate` / `.sopp_dialogue_tail` / `.sopp_dialogue_text` | 角色名牌、气泡尖角、BBCode 富文本容器；气泡自动设置 CSS 变量 `--sopp_accent`（来自 `persona.bubble.accent`）。 |
| `.sopp_dialogue_button` / `.sopp_dialogue_container` | BBCode 生成的 `[button]` / `[prev]` / `[next]` / `[close]` / `[hide]` 按钮及 `[container=<id>]` 槽位。 |
| `#sopp_action_buttons` / `.sopp_action_btn` | 动作快捷按钮栏及按钮样式。 |
| `#sopp_schedule_overlay` / `[hidden]` / `[data-behavior="summon"]` | 日程暂离替身遮罩层及其内部 `.sopp_schedule_card`、`.sopp_schedule_text`、`.sopp_schedule_caption`、`.sopp_schedule_hint`。 |

> **小提示**：若要让角色作为文档页侧边挂件且在小屏设备自动隐藏，可参考 `doc-demo.html` 用 `@media screen and (max-width: 640px) { #sopp_ni_html_element { display: none; } }`。

---

### 3.3 外部前端 JS 交互开发 API 速查

启动完成后，`app.js` 会在 `window` 上注册平铺函数（`window.sopp_*`）和聚合对象（`window.sopp` / `window.__sopp`）。宿主业务脚本应等待 `window.sopp` 就绪后再调用（例如在异步模块或轮询/事件回调中调用）。

#### A. 生命周期、切换角色与配置热更新
| 全局接口 | 说明 |
| :--- | :--- |
| `sopp_start()` / `sopp_pause()` | 启动或暂停渲染循环与日程轮询。 |
| `sopp_quit()` | 彻底卸载角色、清理 DOM、停掉所有定时器并删除全局接口。 |
| `sopp_reload({ character?, keepTime? })` | 热重启引擎（可选切角色或保留虚拟调试时间）。 |
| `sopp_switchToCharacter(id, opts?)` | 切换到 `manifest.json` 中已登记的另一角色 ID（失败返回 `false`）。 |
| `sopp_applyConfig(patch)` / `sopp_getConfig()` | 热更新画布尺寸、`ignore_mouse`、`gaze`、`dialogue`、`schedule`；若改动 `model`/`render`/`skeleton`/`actions`，返回值会含 `needsReload: true` 提示需重启。 |
| `sopp_setCanvasSize(w, h)` | 动态调整逻辑画布尺寸并刷新裁剪区与默认骨骼中心。 |

#### B. 表情与细粒度部件覆写（含锁定机制）
| 全局接口 | 说明 |
| :--- | :--- |
| `sopp_setExpression(name)` | 切换命名表情预设（不存在时静默忽略，返回当前表情名）。 |
| `sopp_listExpressions()` / `sopp_getExpressionMap(name?)` | 列出所有预设名 / 读取指定表情的标准化部件覆写表。 |
| `sopp_setEmotion(v)` | 传字符串（含 `'--random'`/`'--cycle'`）或 `{ $expression, ...overrides }` 走 `applyEmotion`；传纯部件覆盖对象走 `setEmotion`。支持 `mode: 'keep'` / `mode: 'release'` 或单层 `{ variant, visible, keep, release }` 锁定部件不被表情切换和眨眼覆盖。 |
| `sopp_clearEmotion(opts?)` | 清除非 `keep` 覆写；传 `{ all: true }` 或 `true` 强制解锁全部；传 `['blush']` 或 `{ only: [...] }` 仅清指定层。 |
| `sopp_getEmotion()` | 获取当前覆盖表、`keeps`、预设表及全部图层挂载状态。 |

#### C. 主动发言、分页控制与 BBCode 自定义交互槽位
| 全局接口 | 说明 |
| :--- | :--- |
| `sopp_say(entry, opts?)` / `sopp_applyContent(entry, opts?)` | 主动让角色发言并同步切表情；传字符串或完整台词对象（支持分段 `content[]`、逐段 `emotion[]`、`holdSeconds`、`long_interaction: true`）。 |
| `sopp_dialogue_next(step=1)` / `sopp_dialogue_prev(step=1)` / `sopp_dialogue_move(step=1)` | 控制多段台词翻页（越过末段自动关闭气泡并释放长交互锁）。 |
| `sopp_dialogue_hide()` / `sopp_dialogue_show()` / `sopp_dialogue_close()` | 临时隐藏 / 恢复显示 / 彻底关闭气泡并结束当前序列。 |
| `sopp_bbcode2html(bbcode, opts?)` | 将 SOPP 白名单 BBCode 编译为安全转义 HTML 字符串。 |
| `sopp_getContainerId(shortId)` | 获取 `[container=<shortId>]` 对应的真实 DOM ID（`sopp_dialogue_container_<shortId>`）。 |

**核心模式：用 `[container=<id>]` + `holdSeconds: -1` + `long_interaction: true` 在气泡内嵌入自定义交互组件（按钮组/表单/问卷）**

```js
// 前提：config.dialogue.enable_bbcode = true（或 sopp_applyConfig({ dialogue: { enable_bbcode: true } })）
window.sopp_say({
  content: '请选择你要执行的操作：[container=menu_slot]',
  emotion: 'smile',
  holdSeconds: -1,          // 负数：气泡不自动消失
  long_interaction: true    // 上锁：防止用户点击角色立绘时把交互气泡冲掉
});

// 立即获取槽位 DOM 并挂载业务自定义控件（不要硬编码 shortId，必须用 sopp_getContainerId）
const slot = document.getElementById(window.sopp_getContainerId('menu_slot'));
if (slot) {
  const btn = document.createElement('button');
  btn.textContent = '确认提交';
  btn.onclick = () => {
    // 交互完成后，关闭气泡（自动解除 long_interaction 锁）或发起新发言
    window.sopp_say({ content: '收到啦！', emotion: 'happy', holdSeconds: 3 });
  };
  slot.appendChild(btn);
}
```

#### D. 骨骼、动作、视线与虚拟时间调试
| 全局接口 | 说明 |
| :--- | :--- |
| `sopp_setBone(id, patch)` / `sopp_setBoneGroup(id, patch)` | 绝对设置单骨骼或分组姿态（`rotation`/`dx`/`dy`/`scaleX`/`scaleY`/`flipX`/`flipY`）。 |
| `sopp_rotateBone(id, deg)` / `sopp_rotateBoneGroup(id, deg)` | 增量旋转单骨骼或分组（度）。 |
| `sopp_flipGroupX(id, on?)` | 水平翻转分组（省略 `on` 为取反，如 `sopp_flipGroupX('all')` 实现转身镜像）。 |
| `sopp_getSkeleton()` / `sopp_resetSkeleton()` | 读取骨骼树完整诊断 / 重置全部骨骼至初始姿态。 |
| `sopp.model.playAction(name)` / `stopAction(name)` / `listActions()` | 通过 `window.sopp.model` 触发或中止 `actions.json` 定义的动作。 |
| `sopp_getGazeMode()` / `sopp_setGazeMode(mode)` | 查询/切换视线模式（`'off'`/`'mouse'`/`'click'`/`'user'`）。 |
| `sopp_getGazeParams()` / `sopp_setGazeParams(patch, group='primary')` | 调优视线参数（`group` 可传 `'primary'`、`'all'` 或具体分组 ID）。 |
| `sopp_setPointer(x, y)` / `sopp_clearPointer()` | 注入/清除模拟鼠标视口坐标（用于 `mouse`/`click` 模式测试）。 |
| `sopp_lookAt(x, y)` / `sopp_clearLookAt()` | 在 `'user'` 模式下定点注视页面某个元素坐标。 |
| `sopp_setIgnoreMouse(on)` / `sopp_getIgnoreMouse()` | 全局屏蔽/恢复鼠标指针交互。 |
| `sopp_nowis({ date?, at? })` / `sopp_realnow()` | 设定虚拟日期时间（如 `sopp_nowis({ date: '01-01', at: '23:30' })`）测试节日台词与日程暂离 / 恢复真实时钟。 |
| `sopp.resumeSchedule()` | 若当前已从暂离遮罩召唤出角色，调用此方法恢复按日程表自动判定。 |

#### E. 订阅模型与日程底层事件

宿主页面可以通过 `window.sopp.model.on(...)` 与 `window.sopp.schedule?.on(...)` 监听实时互动事件，与页面业务联动：

```js
// 监听角色点击（如想接管特定区域的点击反应并阻止默认 tapExpression，可设 payload.expressionHandled = true）
window.sopp.model.on('tap', (payload) => {
  console.log('点击区域:', payload.region, '命中层:', payload.layerIds);
});

// 监听任意位置点击（含点击角色外部 outside: true）
window.sopp.model.on('hit', ({ region, outside, point }) => { /* ... */ });

// 监听动作开始 / 拖拽移动 / 结束
window.sopp.model.on('action', ({ name, phase, input }) => { /* phase: 'start' | 'move' | 'end' */ });
window.sopp.model.on('actionend', ({ name, reason }) => { /* reason: 'complete' | 'stop' | 'release' | 'cancel' */ });

// 监听情绪变化与日程切换
window.sopp.model.on('emotion', (state) => { /* ... */ });
window.sopp.schedule?.on('change', ({ active, rule, packs }) => { /* ... */ });
```

---

## 4. 引擎行为关键注意事项与已知陷阱（避坑必看）

AI 在编写模型配置或前端对接脚本时，请特别留意以下已确认的引擎实现细节（因不得改动 `js/*.js`，请从配置与外部调用侧规避）：

1. **画布尺寸一致性**：`config.json` 的 `size` 会覆盖 `image.json` 的 `canvas`，务必确保新模型的 `image.canvas`、`layout.canvas`、`skeleton.canvas` 与宿主配置 `size` 一致（标准默认 `[400, 600]`），否则人物可能偏移或被裁剪。
2. **`[container=<id>]` 的真实 DOM ID**：页面查询容器时**必须**用 `window.sopp_getContainerId(id)`（会加上 `sopp_dialogue_container_` 前缀），且 `id` 不能含空格、标点或 CSS 选择器元字符，否则解析直接报错并在气泡显示“出错了！”。
3. **`[url]` 安全边界**：SOPP BBCode 不会过滤 `[url=javascript:...]` 协议，前端向 `sopp_say()` 拼接外部用户输入前须自行过滤链接协议或关闭 `enable_bbcode`。
4. **纯字符串台词 vs 对象台词的表情继承**：在 `persona.json` 中，纯字符串台词会被视为显式“不改表情”，从而**跳过**节日/日程台词包的兜底 `pack.emotion`；若希望继承包级表情，请写成省略 `emotion` 键的对象 `{ "content": "..." }`。
5. **非布尔显隐值不要传数字 `0`/`1`**：在 `animations.json` 表情表或 `sopp_setEmotion()` 中，显隐请统一使用标准布尔 `true`/`false`（引擎只兼容字符串 `'0'`/`'1'`/`'show'`/`'hide'` 等，传数字 `0`/`1` 会抛错）。
6. **`sopp_reload({ keepConfig: true })` 限制**：当前 `app.js` 中 `mergeConfig` 仅接收 2 个参数，传入的 `configPatch` 不会生效；若要持久改变配置再重启，请先更新页面 `sopp_config` 再重启，或在重启后调用 `sopp_applyConfig()`。
7. **`sopp_dialogue_hide()` 与 `sopp_dialogue_close()` 区别**：多段台词段间停顿间隙调用 `hide()` 仍可能被段间定时器唤醒下一段；需要彻底终止对话并解锁 `long_interaction` 时，应调用 `sopp_dialogue_close()`。
8. **`setIgnoreMouse(true)` 不会自动中止正在进行的拖拽**：若业务代码在拖拽中途需要强制禁用鼠标并立即结束当前拖拽，应同时调用 `sopp.model.stopAction(sopp.model.actions.dragName)`。
9. **眼睛眨眼与 `gaze` 职责分离**：眼部图层开闭只在 `animations.json` 的 `blink` 中声明，`gaze.json` 仅控制平移，且若 `gaze.bounds.mode === 'part'` 而角色眼白不叫 `#eye-white`，必须显式配置 `bounds.framePart`。

---

## 5. 交付前自检清单（AI 每次任务结束前逐项核对）

### 制作模型任务自检
- [ ] 未改动 `js/*.js` 中的任何文件，也未改动无关角色目录（`git status` / `git diff` 核验）。
- [ ] `characters/<new-id>/` 下所有 JSON 均为严格合法 JSON（无注释、无尾随逗号）。
- [ ] `image.elements` 与 `layout.parts` 键集合对应完整；`layout.order` 涵盖所有待显示常规层且背景到前景顺序正确。
- [ ] `skeleton.json` 中无重复骨骼 ID、无环路、图层归属唯一、骨骼 ID 与图层 ID 不重名；若无需骨骼则保持为 `{}`。
- [ ] `animations.json` 的 `initialExpression` 存在于 `expressions` 中；`actions.json` 引用的 `clipId` 均存在于 `animations.clips` 中。
- [ ] **已更新 `characters/manifest.json`，将新角色加入 `available` 数组**。
- [ ] 通过 HTTP 打开 `stage.html`（配合 `sopp_switchToCharacter('<new-id>')`）确认控制台无报错，眨眼、视线、表情、动作、对话及虚拟时间日程均表现正常。

### 前端页面集成任务自检
- [ ] 未改动 `js/*.js` 及无关角色目录。
- [ ] 宿主页已包含 `#sopp_app`、`#sopp_stage`、`#sopp_schedule_overlay`、`#sopp_action_buttons` 与完整配套 CSS。
- [ ] 已正确注入 `sopp_config` 并指定 `characters/manifest.json` 中存在的 `model` ID。
- [ ] 自定义气泡交互已开启 `dialogue.enable_bbcode: true`，通过 `sopp_getContainerId()` 查找容器，并在交互结束时关闭或刷新气泡以释放 `long_interaction` 锁。
