# 健身器材多图 AI 识别与入库方案（PLAN）

> 状态：已完成代码实现、测试验证与本地 Docker 打包部署（`http://localhost:8080`）  
> 目标版本：openGym 当前分支 `v1`  
> 核心原则：最小增量复用现有架构（不新增第三方 npm 依赖，不改动 `web/nginx.conf.template` 与 `api/Dockerfile`，不触碰 `.env` 与 `./data/`）
>
> **已确认决策**：
> 1. 识别入口按钮放在器材库页面「我的健身房」操作条（`.eq-gym-bar`）内；
> 2. 器材库右上角手动「+ 添加器材」按钮（`[data-eq-add]`）继续**仅对管理员可见**；普通用户仅通过识别弹窗新增缺失器械（新增后全站共享、所有人可访问）；
> 3. 图片识别采用独立滚动小时配额 **20 次/小时/人**（不扣减 AI Coach 每日配额），并提供**管理员总使用情况统计窗口**。

---

## 1. 需求概述与设计目标

在器材库页面（`/equipment`）的「我的健身房」操作条（`.eq-gym-bar`）内新增识别入口按钮，点击后弹出上传与识别界面，支持用户一次上传多张健身房照片并完成以下闭环：

1. **多图上传与预处理**：一次支持上传多张照片（建议最多 6 张），前端本地压缩并自动剥离 EXIF/GPS 隐私信息。
2. **后端 AI 视觉识别与格式化返回**：复用实例现有 AI 配置（`./data/coach.json`），调用具备视觉能力（Vision）的大模型识别画面中的所有健身器械，强制要求返回约定格式的 JSON。
3. **自动比对与双分组展示**：后端结合当前全站器材库（126 项内置器械 + 自定义共享器械）进行 ID 核验与名称/别名兜底匹配，将结果分为两组返回：
   - **系统中已有的器械（`matched`）**：用户可勾选或一键批量添加到「我的健身房」可用器材列表（直接影响后续 AI Coach / Starter Plan / Session Builder 训练计划生成）。
   - **系统中没有的器械（`unmatched`）**：用户可预览、微调字段并选择新增；新增后写入全站共享器材库（`DATA_DIR/equipment.json`），**所有已登录用户均可访问**，同时自动勾选加入当前用户的「我的健身房」。
4. **独立配额与管理员总用量监控**：对每位用户实施独立的 **20 次/小时** 滚动配额并持久化记录统计（不落盘原图）；管理员可在 `/equipment` 和 `/admin` 打开统计窗口查看全站总用量、分用户用量与最近调用记录。

---

## 2. 整体架构与数据流

```mermaid
flowchart TD
    A["器材库「我的健身房」操作条点击「识别器材」"] --> B["打开居中宽弹窗 EquipmentScanSheet"]
    B --> C["用户选择/拖拽 1~6 张图片"]
    C --> D["前端 decodeImage + Canvas 压缩 (≤1280px JPEG, 自动去 EXIF/GPS)"]
    D --> E["POST /api/equipment/recognize (同步请求 + AbortController)"]
    E --> F["后端校验: 登录态 / CSRF / 20次/小时配额 / 并发 / 图片魔数与大小 / AI 凭证"]
    F --> G["读取 equipStore 全库生成紧凑目录清单 (id | name | enName | category | aliases)"]
    G --> H["通过 httpAdapter 调用多模态 AI (携带 images + RECOGNIZE_SCHEMA)"]
    H --> I["extractJSON 解析 + 4 步校验/兜底匹配/去重"]
    I --> U["usage.js 写入持久化统计 equipment-scan-stats.json (仅统计元数据，不存图)"]
    I --> J{"返回结果分组"}
    J -->|matched 系统已有| K["用户勾选 → addGymEquipmentItems() 写入当前用户 S.equipProfiles"]
    J -->|unmatched 系统缺失| L["用户预览/编辑 → POST /api/equipment 写入共享 equipment.json"]
    L --> M["全站所有用户立即可见 + 自动加入当前用户 S.equipProfiles"]
    K --> N["刷新 /equipment 计数与列表，后续训练计划生成自动生效"]
    M --> N
    U --> O["GET /api/admin/equipment/usage (仅管理员)"]
    O --> P["管理员用量统计窗口 EquipmentUsageSheet (/equipment 与 /admin 入口)"]
```

### 为什么采用同步 `POST /api/equipment/recognize` + `AbortController`？

而不复用 `api/coach/jobs.js` 的异步文件队列轮询机制：

- **交互匹配**：拍照识别属于弹窗内的即时操作（典型耗时 5–30 秒）；`web/nginx.conf.template` 对 `/api/` 已配置 `proxy_read_timeout 300s`，`api/coach/node-fetch.js` 也已提供 `fetchFor(timeoutMs)`，可直接承载。
- **隐私边界更干净**：同步处理下，用户上传的健身房原图**完全不落盘**，仅在单次 HTTP 请求内存中流转，请求结束或取消即释放，避免产生临时图片文件残留和清理负担。
- **改动面最小**：无需为图片识别新增队列持久化格式、任务状态轮询接口或重启恢复逻辑。

---

## 3. 权限与共享模型调整（关键变更点）

### 当前代码现状

- `api/equipment/routes.js` 中 `POST /api/equipment` 使用 `requireAdmin(req, res)`，普通用户调用会返回 `403`。
- `GET /api/equipment` 与 `GET /api/equipment/{id}` 返回 `canManage: isAdmin(user)`。
- 实际存储层 `DATA_DIR/equipment.json` 本身就是**全站共享**的，所有已登录用户都可通过 `GET /api/equipment` 读取内置 + 全部自定义器械。

### 调整方案

| 接口 | 原权限 | 新权限 | 说明 |
| --- | --- | --- | --- |
| `GET /api/equipment` | 已登录 | 已登录 | 保留 `canManage: isAdmin(user)` 控制编辑/删除/手动新增按钮；补充 `canAdd: true` 表示识别新增能力可用 |
| `GET /api/equipment/{id}` | 已登录 | 已登录 | 保持不变 |
| `POST /api/equipment` | 仅管理员（`requireAdmin`） | **所有已登录用户（`readSession`）** | 支持普通用户通过识别弹窗新增缺失器械，写入全站共享 `equipment.json`，所有人立即可见；仍保留 `createdBy: user.id` 与审计日志 `equipment.add` |
| `PATCH /api/equipment/{id}` | 仅管理员 | **仅管理员（不变）** | 防止普通用户篡改他人已选入健身房的共享器械 |
| `DELETE /api/equipment/{id}` | 仅管理员 | **仅管理员（不变）** | 防止普通用户误删全站共享器械导致引用丢失 |
| `POST /api/equipment/recognize` | 新增 | **所有已登录用户（`readSession`）** | 与 AI Coach 复用凭证与安全边界，受独立 `20 次/小时/人` 滚动配额限制 |
| `GET /api/admin/equipment/usage` | 新增 | **仅管理员（`requireAdmin`）** | 返回全站识别总使用情况、分用户统计与最近调用记录 |

> **UI 按钮可见性与接口权限的区分**：器材库右上角手动 `+ 添加器材` 按钮（`[data-eq-add]`）继续**仅对管理员用户可见**（由 `canManage` 控制）；普通用户从「我的健身房」内的识别入口上传图片，仅针对 AI 识别出的缺失器械触发新增（调用已放宽权限的 `POST /api/equipment`）。

### 防滥用与防重复

1. **新增限流**：对 `POST /api/equipment` 增加按用户滑动窗口限流 `createWindow({ max: 30, windowMs: 3600000 })`（每小时最多新增 30 条），并维持现有全站 `MAX_CUSTOM_ITEMS = 500` 上限。
2. **重名检测（防多人重复拍同一商业健身房）**：在 `api/equipment/store.js` 的 `add()` 中增加规范化重名检查（忽略大小写、空格、常见连字符，对比内置与自定义库的 `name`、`enName`）。若已存在同名器械，返回 `409 Conflict`：
   ```json
   {
     "error": "equipment already exists",
     "code": "duplicate",
     "item": { "id": "bi_...", "name": "...", "enName": "...", "...": "..." }
   }
   ```
   前端收到 `409 duplicate` 后不报硬错误，而是平滑提示「库中已存在该器械」，并提供直接加入「我的健身房」的动作（或自动归并勾选）。

---

## 4. AI 多模态通道与强制格式化返回规范

### 4.1 复用现有 AI Coach Provider 配置并扩展多模态能力

直接复用 `api/coach/config.js` 的 `./data/coach.json` 配置及工具函数（`isEnabled`、`isConnected`、`credentialFor`、`bindInstanceCredential`、`jobEnv`、`modelFor`、`extraHeadersFor`、`baseUrlFor`），**不新增独立 AI 配置页**。

对 `api/coach/core/adapters/http.js` 及其协议实现增加 3 个**可选参数**（默认值保持现有行为，确保现有 Coach 文本请求 **100% 字节级兼容**）：

- `images`：`Array<{ mime, base64 }>`（可选）
- `rawSystem`：`string`（可选；传入时作为完整 system prompt，不强行拼接 `You are the openGym Coach.`）
- `schemaName`：`string`（可选；默认 `'coach_answer'`，识别任务传 `'equipment_recognition'`）

各 Provider 适配矩阵：

| Provider | 适配文件 | 多模态格式处理 |
| --- | --- | --- |
| `openai` / `compatible` / `openrouter` / `minimax` | `api/coach/core/adapters/openai.js` | `images?.length` 时 `user.content` 改为 `[{ type: 'text', text: prompt }, ...images.map(img => ({ type: 'image_url', image_url: { url: 'data:<mime>;base64,<data>', detail: 'auto' } }))]`；天然继承 `http.js` 的流式 SSE、重试与 `compatLadder`（`strict` → `json_object` → `tokens` → `temperature` → `plain`） |
| `anthropic` | `api/coach/core/adapters/anthropic.js` | `user.content` 改为 `[{ type: 'image', source: { type: 'base64', media_type, data } }, ..., { type: 'text', text: prompt }]` |
| `gemini` | `api/coach/core/adapters/gemini.js` | `contents[0].parts` 改为 `[{ inlineData: { mimeType, data } }, ..., { text: prompt }]`，继续通过 `geminiSchema()` 输出约束 |
| `chatgpt`（可选预览通道） | `api/coach/adapters/chatgpt.js` + `api/coach/chatgpt-plan.js` | `input[0].content` 改为 `input_text` + `input_image` |
| `fixture`（测试用） | 独立测试桩 / `api/coach/fixture-cli.mjs` | 返回固定识别 JSON 供自动化测试使用 |
| `claude`（Agent SDK CLI） / `codex`（Codex CLI） | — | 纯文本 stdin 子进程，不支持直接传图，明确返回 `400 { code: 'vision-unsupported' }`，提示管理员切换为 HTTPS Provider |

#### 模型不支持视觉的友好错误处理

若上游 HTTPS API 返回 `400` 且错误消息命中 `/image_url|vision|multimodal|does not support image|image input|cannot read image/i`，统一映射为错误码 `model-no-vision`（HTTP `400`），前端提示用户/管理员在 AI Coach 设置中切换支持视觉的模型（例如 GPT-4o、Gemini Flash、Claude Sonnet/Opus、Qwen-VL 等）。

### 4.2 提示词策略与目录上下文

每次识别请求动态从 `equipStore.list()` 导出精简目录表放入 User Prompt：

```text
id | name | enName | category | aliases
```

- 每项约 40 字符，126–300 项合计约 1500–3500 tokens，开销可控且不会漏掉新添加的自定义共享器械。
- System Prompt 核心指令：
  1. 综合查看全部上传图片，识别画面中出现的所有真实健身器械；
  2. 同一器械出现在多张图片中必须合并去重，并在 `imageIndexes` 中标注出现的 0-based 图片索引；
  3. 忽略人物、镜子反射的重复同一物体、装饰、储物柜、普通椅子/地板等非健身器材；
  4. 若某器械与提供目录中的某项为同一器械，**必须**填写目录中对应的精确 `matchedId`；
  5. 若目录中确实没有该器械，将 `matchedId` 设为空字符串 `""`，并给出规范的中英文名、分类 `category`、锻炼部位 `bodyParts`、常见别名 `aliases` 和简短中文描述 `description`；
  6. 严格只输出符合 Schema 的 JSON，不要输出额外解释。

### 4.3 强制格式化 JSON Schema（`RECOGNIZE_SCHEMA`）

> **关键兼容性约束**：严禁使用 `["string", "null"]` 等联合类型！因为 `api/coach/core/adapters/gemini.js` 中的 `geminiSchema()` 遇到 union type 会返回 `MISS` 并放弃 `responseSchema` 约束。因此 `matchedId` 使用 `"type": "string"`（未匹配时传 `""`），从而同时兼容 OpenAI `json_schema`、Gemini `responseSchema`、OpenRouter `strictSchema` 与本地 Ollama/vLLM。

```json
{
  "type": "object",
  "required": ["items", "notes"],
  "properties": {
    "items": {
      "type": "array",
      "maxItems": 40,
      "items": {
        "type": "object",
        "required": [
          "matchedId",
          "name",
          "enName",
          "category",
          "bodyParts",
          "aliases",
          "description",
          "confidence",
          "imageIndexes"
        ],
        "properties": {
          "matchedId": {
            "type": "string",
            "description": "Exact id from the provided catalog, or empty string if not present."
          },
          "name": { "type": "string" },
          "enName": { "type": "string" },
          "category": {
            "type": "string",
            "enum": ["core", "machine", "accessory", "attachment", "specialty", "extension", "other"]
          },
          "bodyParts": {
            "type": "array",
            "items": {
              "type": "string",
              "enum": [
                "chest", "back", "shoulders", "upper arms", "lower arms",
                "waist", "upper legs", "lower legs", "neck", "full body", "cardio"
              ]
            }
          },
          "aliases": {
            "type": "array",
            "maxItems": 6,
            "items": { "type": "string" }
          },
          "description": { "type": "string" },
          "confidence": {
            "type": "string",
            "enum": ["high", "medium", "low"]
          },
          "imageIndexes": {
            "type": "array",
            "items": { "type": "integer" }
          }
        }
      }
    },
    "notes": { "type": "string" }
  }
}
```

### 4.4 后端解析、校验与分类拆分逻辑（`api/equipment/recognize.js`）

调用 `extractJSON(text)`（复用 `api/coach/core/parse.js`，自动剥离 `<think>` 与 Markdown 代码块）后，执行 4 步严格清洗：

1. **`matchedId` 核验**：仅当 `matchedId` 非空且 `equipStore.get(matchedId)` 真实存在时才采信，彻底杜绝 AI 幻觉 ID。
2. **名称/别名兜底匹配**：对于未给出有效 `matchedId` 的条目，将其 `name`、`enName`、`aliases` 规范化（转小写、去多余空白与连字符）后与全库（含 `id`、`name`、`enName`、`catalogueKey`、`aliases`）做精确匹配，命中则自动归入 `matched`。
3. **去重合并与字段清洗**：
   - `matched`：按 `equipment.id` 合并去重，合并 `imageIndexes` 并取最高 `confidence`（`high > medium > low`）；
   - `unmatched`：过滤空名称，按规范化 `enName || name` 去重；长度裁剪（`name`/`enName` ≤ 80、`description` ≤ 500、`aliases` ≤ 10×40），`category` 非法时回落 `'other'`，`bodyParts` 按 `EQUIPMENT_BODY_PARTS` 顺序过滤去重，`imageIndexes` 过滤至 `[0, images.length - 1]`。
4. **投影包装**：`matched` 每项直接附带 `store` 投影后的完整 `equipment` 对象，前端免二次请求即可展示缩略图、部位标签并一键加入「我的健身房」。

---

## 5. 后端接口契约（API Contract）

### 5.1 新增：`POST /api/equipment/recognize`

- **鉴权**：`readSession(req)`（未登录返回 `401`）；自动受 `api/server.js` 现有 CSRF Origin 与 `Content-Type: application/json` 校验保护。
- **路由冲突确认**：`api/server.js` 中 `eqId` 正则 `/^\/api\/equipment\/((?:bi_[a-z0-9-]+|eq_[0-9a-f]{16}))$/` 仅匹配内置/自定义 ID，不会拦截 `/api/equipment/recognize`。
- **请求体**：
  ```json
  {
    "images": [
      { "mime": "image/jpeg", "data": "data:image/jpeg;base64,/9j/4AAQ..." }
    ],
    "lang": "zh-CN"
  }
  ```
- **图片校验规则**：
  - `1 <= images.length <= 6`；
  - 仅允许 `image/jpeg`、`image/png`、`image/webp`，**复用 `store.js` 的魔数校验**；
  - **明确拒绝 SVG**（不向视觉模型传入矢量标记文本）；
  - 单张解码后 ≤ `1.5 MB`，全部图片解码总计 ≤ `3.5 MB`（Base64 编码后整包 JSON 严格小于 5 MiB，无需修改 Nginx `client_max_body_size 5m` 或 `api/server.js` `MAX_BODY`）。
- **成功响应（`200 OK`）**：
  ```json
  {
    "provider": "openai",
    "model": "gpt-4o-mini",
    "imageCount": 2,
    "matched": [
      {
        "equipment": {
          "id": "bi_dumbbell",
          "name": "哑铃",
          "enName": "dumbbell",
          "category": "core",
          "bodyParts": ["chest", "back", "shoulders", "upper arms"],
          "image": "/api/equipment/media/dumbbell.svg",
          "builtin": true
        },
        "confidence": "high",
        "imageIndexes": [0, 1]
      }
    ],
    "unmatched": [
      {
        "name": "钟摆深蹲架",
        "enName": "pendulum squat machine",
        "category": "machine",
        "bodyParts": ["upper legs"],
        "aliases": ["钟摆深蹲机"],
        "description": "采用钟摆轨迹进行股四头肌与臀腿训练的固定器械。",
        "confidence": "medium",
        "imageIndexes": [1]
      }
    ],
    "notes": "图 1 左下角部分器械被遮挡，未纳入列表。",
    "quota": {
      "used": 3,
      "limit": 20,
      "remaining": 17,
      "resetAt": "2026-12-30T08:15:00.000Z"
    }
  }
  ```
- **错误码表**：

  | HTTP | `code` | 含义 |
  | --- | --- | --- |
  | `400` | `invalid-input` / `invalid-image` / `unsupported-image-type` / `image-too-large` / `too-many-images` | 请求参数或图片格式/数量/大小不合法 |
  | `400` | `vision-unsupported` | 当前配置的是纯文本 CLI Provider（`claude`/`codex`） |
  | `400` | `model-no-vision` | 上游模型拒绝图片输入（非多模态模型） |
  | `401` | — | 未登录 |
  | `409` | `busy` | 当前用户已有一个识别请求在进行中 |
  | `409` | `shared` | 实例绑定了个人订阅凭证，其他账号不可使用 |
  | `413` | — | 请求体超过 5 MiB |
  | `429` | `rate-limited` | 触发每用户 `20 次/小时` 滚动配额上限（响应体附带 `retryAfter`、`used`、`limit: 20`、`resetAt`） |
  | `502` | `ai-failed` / `parse-failed` | 上游模型调用失败或返回内容无法解析为合法 JSON |
  | `503` | `ai-not-configured` | 实例未启用或未连接 AI Provider |
  | `504` | `timeout` | AI 识别超时 |

- **配额、并发与持久化用量记录**：
  - **独立滚动 1 小时配额**：`20 次/小时/用户`（**不消耗** AI Coach 的 `caps.perProfileDaily` / `caps.instanceDaily` 每日训练计划配额）；
  - **持久化存储**：新建 `api/equipment/usage.js`，使用 `api/durable.js` 的 `atomicWrite()` 写入 `DATA_DIR/equipment-scan-stats.json`，同时支撑跨容器重启的 20 次/小时滚动计数与管理员总使用情况查询；
  - **不混入 `coachConfig.logJob`**：因 `frontend/src/views/AdminCoach.jsx` 会将所有非 `create` 的 job 记录统一渲染为 `Review`，将识别调用独立记录于 `api/equipment/usage.js` 可避免污染 AI Coach 活动日志；
  - **进程内并发控制**：全局最大并发 `2`，同一用户串行防重入（`inflight` Set）。

### 5.2 调整：`POST /api/equipment`

- 权限改为 `readSession(req)`（所有已登录用户可调用，前端手动「+ 添加器材」按钮仍仅对管理员渲染）。
- 新增重名检查，冲突时返回 `409 { error: 'equipment already exists', code: 'duplicate', item }`。
- 新增每用户限流（30 次/小时）。

### 5.3 新增：`GET /api/admin/equipment/usage`

- **鉴权**：`requireAdmin(req, res)`（未登录返回 `401`，普通用户返回 `403`）。
- **用途**：供管理员统计窗口展示全站器材图片识别总使用情况。
- **成功响应（`200 OK`）**：
  ```json
  {
    "hourlyLimit": 20,
    "totals": {
      "requests": 42,
      "success": 39,
      "failed": 3,
      "images": 118,
      "matched": 186,
      "unmatched": 24
    },
    "lastHour": {
      "requests": 5,
      "images": 14
    },
    "today": {
      "requests": 12,
      "images": 31
    },
    "byUser": [
      {
        "uid": "u_abc123",
        "name": "alice",
        "lastHourUsed": 3,
        "hourlyLimit": 20,
        "todayRequests": 6,
        "totalRequests": 18,
        "totalSuccess": 17,
        "totalFailed": 1,
        "totalImages": 50,
        "lastAt": "2026-12-30T07:15:00.000Z"
      }
    ],
    "recent": [
      {
        "at": "2026-12-30T07:15:00.000Z",
        "uid": "u_abc123",
        "userName": "alice",
        "imageCount": 3,
        "matchedCount": 5,
        "unmatchedCount": 1,
        "provider": "openai",
        "model": "gpt-4o-mini",
        "ms": 6420,
        "outcome": "ok",
        "errorClass": null
      }
    ]
  }
  ```
- **隐私边界**：仅返回聚合统计与调用元数据（时间、用户、图片张数、命中/缺失数、模型、耗时、状态），**绝不保存或返回任何图片内容与识别出的文本明细**；`recent` 仅保留最近 200 条记录以控制 JSON 体积。

### 5.4 文档同步：`api/openapi.yaml`

- 新增 `/api/equipment/recognize` 的完整 `post` 定义；
- 新增 `/api/admin/equipment/usage` 的完整 `get` 定义；
- 更新 `/api/equipment` `post` 描述（由管理员改为已登录用户，补充 `409`、`429` 响应）；
- 保证 `api/test/openapi-routes.test.js` 校验全绿。

---

## 6. 前端界面与交互设计

### 6.1 器材库页面入口（`frontend/src/views/Equipment.jsx`）

- **识别入口按钮**：固定放在器材库页面 `.eq-gym-bar`（「我的健身房」操作条）内（图标 `camera` 或 `sparkles`，属性 `data-eq-scan`），无论当前是否已选器材均对所有已登录用户可见可点；点击通过 `useUI.getState().openSheet(close => <EquipmentScanSheet ... />, { kind: 'center', wide: true })` 打开居中的宽弹窗（移动端自动适配滚动）。
- **手动「+ 添加器材」按钮（`[data-eq-add]`）**：保持在右上角并**仅对管理员用户可见**（`canManage`）。
- **管理员「识别用量」按钮（`[data-eq-usage]`）**：在器材库页（`canManage` 控制，位于 `.eq-gym-bar` 或右上角操作组）与 `/admin` 管理后台（`frontend/src/views/Admin.jsx` 新增精简卡片/快捷按钮）提供入口，点击打开同一个 `EquipmentUsageSheet` 统计窗口。

### 6.2 识别弹窗四阶段交互（`frontend/src/components/EquipmentScanSheet.jsx`）

1. **阶段 1：上传与预处理**
   - `<input type="file" multiple accept="image/jpeg,image/png,image/webp,image/heic,image/heif" />`，支持多选、连续追加与拖拽上传；
   - 复用 `frontend/src/lib/media-ingest.js` 的 `decodeImage()` + `<canvas>` 将每张图压至最长边 `1280px`、JPEG 质量 `0.80`（若单张仍超 `450 KB`，自动降档到 `1024px` / `0.70`）；天然剥离 EXIF/GPS；
   - 展示缩略图网格、已选数量（`X / 6`）、单张移除与清空按钮；
   - 若已知当前小时配额（识别后返回 `quota`），展示本小时剩余次数（如 `X / 20`）；若触发 `429 rate-limited`，明确展示 `used / 20` 及距下次配额恢复的提示（`retryAfter` / `resetAt`）；
   - 若后端未配置 AI（`!config?.coach?.enabled`），顶部显示清晰提示，管理员可点击跳转 AI 设置页。

2. **阶段 2：分析中**
   - 展示加载状态文案（如「正在识别照片中的器械…」）与 **取消** 按钮（调用 `AbortController.abort()`）；
   - 前端请求 `timeout: 180000`（3 分钟）。

3. **阶段 3：分类结果确认与操作**
   - 顶部展示目标健身房名称（多健身房可切换）、本小时剩余配额（`X / 20`）以及 AI 返回的 `notes`（如有）；
   - **分组 1：系统中已有的器械（`matched`）**
     - 每行显示：器械缩略图、中英文名称、分类与锻炼部位标签、置信度徽标（高/中/低）、来源照片编号（如 `图 1, 图 3`）；
     - 若已在当前健身房中，标记为「已在健身房中」且禁用重复勾选；
     - 未在健身房中的条目默认勾选 `high` / `medium`，`low` 默认不勾选以防误加；
     - 提供「全选 / 取消全选」与 **「加入我的健身房 (N)」** 一键批量按钮（调用 `addGymEquipmentItems(S, items, catalog)`，单次 `update()` 原子更新 `equipProfiles`、开启 `equipFilterOn` 并清空过期的 `S.coach.profile.equipment`）。
   - **分组 2：系统中没有的器械（`unmatched`）**
     - 顶部醒目提示：「新增的器械会进入全站共享器械库，所有用户均可访问，并自动加入你的健身房」；
     - 每条卡片支持行内/展开编辑，默认预填 AI 返回的 `name`、`enName`、`category`、`bodyParts`（复用 `Equipment.jsx` 的 `BodyPartPicker`）、`aliases`、`description`，并支持可选上传该器械的单独配图；
     - 默认不强制全选，支持单条 **「新增并加入健身房」** 按钮，也支持勾选后 **「批量新增所选 (N)」**；
     - 新增成功后状态变为「已新增 ✓（已加入我的健身房）」，并同步刷新器材库列表与目录缓存；
     - 若后端返回 `409 duplicate`，卡片自动提示「库中已存在」并直接将返回的 `item` 加入我的健身房。

4. **阶段 4：完成与闭环**
   - 关闭或完成操作后弹出汇总 Toast（如「已加入 X 项到我的健身房，新增 Y 项共享器械」）；
   - 回到 `/equipment` 后自动刷新最新列表与「我的健身房」计数；后续 AI Coach / Starter Plan / Session Builder 生成计划时立即读取最新可用器材。

### 6.3 管理员识别用量统计窗口（`frontend/src/components/EquipmentUsageSheet.jsx`）

居中宽弹窗（`useUI.getState().openSheet(..., { kind: 'center', wide: true })`），调用 `GET /api/admin/equipment/usage` 并提供手动刷新按钮：

1. **顶部 KPI 概览卡片**：
   - 累计总调用次数（含成功 / 失败细分）；
   - 累计分析图片总张数；
   - 近 1 小时调用数 / 今日调用数；
   - 累计识别已有器械数 / 缺失器械数；
   - 当前配额规则提示（`20 次/小时/人`）。
2. **按用户用量统计表**：
   - 字段：用户名、近 1 小时已用（`X / 20`）、今日次数、累计总次数（成功/失败）、累计图片数、最近调用时间；
   - 按最近调用时间倒序展示，接近或达到 20 次上限的用户高亮提示。
3. **最近调用记录明细**：
   - 字段：时间、用户、图片张数、命中/缺失数、模型、耗时（秒）、状态（成功/失败及错误分类）；
   - 底部附隐私提示：「仅记录次数与元数据，不存储任何上传图片或识别内容」。
4. **打开入口**：
   - `/equipment` 页面（仅 `canManage` 管理员可见 `[data-eq-usage]` 按钮）；
   - `/admin` 管理后台（`frontend/src/views/Admin.jsx` 新增精简「器械识别用量」卡片，点击按钮打开同一窗口）。

### 6.4 国际化与无障碍规范

- 尽量复用现有 29 国语言包键名（如 `My gym`、`Add equipment`、`Cancel`、`Retry`、`Save`、`Body part`、`Category` 等）；
- 仅新增最精简的必要文案键，并同步补齐 `frontend/src/locales/*.js` 全部 29 个语言包，确保 `check-locales.mjs`、`check-source-strings.mjs --strict` 与 `locale-coverage.test.js` 全绿；
- 遵循 `Modals.jsx` 焦点管理与无障碍规范：无嵌套 `<button>`、明确的 `aria-label` / `aria-pressed` / `role="status"`、触控热区 ≥ 44px、不新增 `overflow-x: auto` 滚动条；
- 正式编码修改前端 UI/CSS 前，按项目约定先查阅 `modern-web-guidance` 最新规范。

---

## 7. 详细文件改动清单

### 新增文件

| 路径 | 职责 |
| --- | --- |
| `api/equipment/recognize.js` | 识别提示词、目录压缩、`RECOGNIZE_SCHEMA`、图片校验、并发控制、AI 调用、JSON 解析与 `matched`/`unmatched` 拆分去重 |
| `api/equipment/usage.js` | 独立 `20 次/小时/人` 滚动配额校验与持久化用量统计（`DATA_DIR/equipment-scan-stats.json`，原子写入，仅存统计元数据；位于 `api/equipment/` 下自动随 `api/Dockerfile` 复制） |
| `api/test/equipment-recognize.test.js` | 识别接口、20 次/小时滚动配额、持久化统计、管理员用量查询与协议适配测试 |
| `frontend/src/components/EquipmentScanSheet.jsx` | 多图压缩上传、识别中取消、双分组结果展示、批量加入健身房、新增共享器械弹窗 |
| `frontend/src/components/EquipmentScanSheet.test.jsx` | 识别弹窗组件交互与边界测试 |
| `frontend/src/components/EquipmentUsageSheet.jsx` | 管理员总使用情况统计窗口（KPI 概览、分用户用量表、最近调用明细、刷新） |
| `frontend/src/components/EquipmentUsageSheet.test.jsx` | 管理员用量统计窗口渲染与交互测试 |

### 修改文件

| 路径 | 改动摘要 |
| --- | --- |
| `api/coach/core/adapters/http.js` | 支持透传可选 `images`、`rawSystem`、`schemaName` 到 `spec.body()`；默认行为不变 |
| `api/coach/core/adapters/openai.js` | `images?.length` 时构建 OpenAI Vision `image_url` 内容数组（覆盖 `openai`/`compatible`/`openrouter`/`minimax`） |
| `api/coach/core/adapters/anthropic.js` | `images?.length` 时构建 Anthropic `image` base64 内容块 |
| `api/coach/core/adapters/gemini.js` | `images?.length` 时构建 Gemini `inlineData` parts |
| `api/coach/adapters/chatgpt.js`、`api/coach/chatgpt-plan.js` | （可选）支持 Responses API `input_image` |
| `api/equipment/store.js` | 新增规范化重名检测（`duplicate` → 409），导出/复用图片魔数校验函数供 `recognize.js` 使用 |
| `api/equipment/routes.js` | 放宽 `POST /api/equipment` 为 `readSession` + 限流 + `409 duplicate`；新增 `POST /api/equipment/recognize` 与 `GET /api/admin/equipment/usage`（`requireAdmin`） |
| `api/server.js` | 创建 `usageStore`（传入 `userNameOf(uid)`），将 `coachConfig` / `fetchFor` / `usageStore` 注入 `equipmentRoutes`（无循环依赖），确认路由不冲突 |
| `api/openapi.yaml` | 补充 `/api/equipment/recognize`、`/api/admin/equipment/usage`，更新 `/api/equipment` `post` 权限与错误码 |
| `api/test/server-equipment.test.js` | 更新断言：普通用户可新增共享器械、全员可见、重复拦截 409、仍不可 `PATCH`/`DELETE`（403） |
| `frontend/src/lib/equipment-api.js` | 新增 `recognizeEquipmentImages({ images, lang, signal })`（`timeout: 180000`）与 `fetchEquipmentUsage()` |
| `frontend/src/lib/gym-equipment.js` | 新增纯函数 `addGymEquipmentItems(S, items, catalog)`（单次原子批量加入、幂等、更新 `equipFilterOn` 与清空过期 `S.coach.profile.equipment`） |
| `frontend/src/lib/gym-equipment.test.js` | 覆盖 `addGymEquipmentItems` 批量添加、重复幂等与字段推导 |
| `frontend/src/views/Equipment.jsx` | 在 `.eq-gym-bar` 内新增 `[data-eq-scan]` 识别入口按钮（全员可见）；保持 `[data-eq-add]` 仅管理员可见；增加管理员专用 `[data-eq-usage]` 用量按钮；新增成功后触发列表刷新 |
| `frontend/src/views/Equipment.test.jsx` | 覆盖普通用户可见 `[data-eq-scan]` 但看不到 `[data-eq-add]`/`[data-eq-usage]`，以及管理员可见并打开用量窗口 |
| `frontend/src/views/Admin.jsx` | 新增精简「器械识别用量」卡片/快捷按钮，点击打开 `EquipmentUsageSheet` |
| `frontend/src/index.css` | 新增 `.eq-scan-*` 与 `.eq-usage-*` 弹窗、缩略图网格、双分组卡片、编辑区与统计表样式 |
| `frontend/src/locales/*.js` | 为 29 个语言包同步补充精简的新增文案键 |

### 明确不改动

- `api/Dockerfile`、`web/Dockerfile`、`web/nginx.conf.template`、`package.json`、`.env`、`./data/`

---

## 8. 安全、隐私与性能边界

- **图片安全**：前端经 `<canvas>` 重绘剥离 EXIF/GPS；后端严格校验 `jpeg`/`png`/`webp` 魔数并拒绝 SVG，防止伪造 MIME 或 SVG 注入。
- **隐私与隔离**：上传的识别原图**不写入磁盘**；用量统计文件 `DATA_DIR/equipment-scan-stats.json` 仅存聚合计数与调用元数据（`recent` 上限 200 条），不存图片与识别文本，不污染 `coachConfig.logJob`；各用户的「我的健身房」选择列表仍按账号隔离存储在 `state-<uid>.json`。
- **共享器械治理**：普通用户仅允许**新增**（`POST`），编辑和删除仍由管理员独占（`PATCH`/`DELETE`）；全站保留 `MAX_CUSTOM_ITEMS = 500` 上限、按用户限流和重名检测，避免垃圾数据或误删影响他人。
- **体积与成本控制**：前端压缩后单张约 150–400 KB，6 张总上传通常 1–2.5 MB，既避免触发 Nginx 5 MiB `413`，也显著降低 Vision Token 消耗与响应延迟。
- **兼容性**：`RECOGNIZE_SCHEMA` 不含 union type，完美适配 Gemini `responseSchema` 与 OpenAI/OpenRouter `json_schema`；老网关不支持时自动由 `http.js` 的 `compatLadder` 逐级降级。

---

## 9. 测试与验收计划

### 后端测试（Docker `scratch/Dockerfile.apitest`）

1. **`api/test/equipment-recognize.test.js`**（新增）：
   - 未登录返回 `401`；
   - AI 未启用/未连接返回 `503 ai-not-configured`；
   - `claude` / `codex` CLI Provider 返回 `400 vision-unsupported`；
   - 0 张/超 6 张、SVG、伪造魔数、单张/总字节超限均返回 `400`；
   - 断言 OpenAI、Anthropic、Gemini 适配器在传 `images` 时的请求体结构正确；
   - 验证 `extractJSON` 对 `<think>`、代码围栏的兼容性，以及 `matchedId` 核验、防幻觉 ID、别名兜底匹配、跨图去重合并、非法枚举回落；
   - 同用户并发请求返回 `409 busy`；
   - **独立 `20 次/小时` 滚动配额**：第 20 次放行、第 21 次返回 `429 rate-limited`（含 `retryAfter`/`used`/`limit: 20`/`resetAt`），时间推进超过 1 小时后自动恢复，且重新实例化 `usageStore` 后计数不丢失；
   - **`GET /api/admin/equipment/usage`**：未登录 `401`、普通用户 `403`、管理员 `200`（断言 `totals`、`lastHour`、`today`、`byUser`、`recent` 结构与隐私字段边界）。
2. **`api/test/server-equipment.test.js`**（更新）：
   - 验证普通用户可 `POST /api/equipment` 成功且另一账号可立即查询到；
   - 重复名称返回 `409 duplicate` 且附带 `item`；
   - 普通用户调用 `PATCH` / `DELETE` 仍返回 `403`。
3. **回归测试**：
   - `openapi-routes.test.js`、`dockerfile-copy.test.js`、`gym-equipment-plan.test.js` 以及现有 Coach 适配器测试（确保纯文本请求无任何回归）。

### 前端测试（Docker `scratch/Dockerfile.test`）

1. **`gym-equipment.test.js`**：测试 `addGymEquipmentItems` 批量添加、去重幂等、局部目录保留、`accV` 与 `equipFilterOn` 更新。
2. **`EquipmentScanSheet.test.jsx`**（新增）：覆盖多图上传与删除、超限/非法类型提示、分析中取消、本小时配额显示与 `429` 提示、已有器械批量加入我的健身房、缺失器械编辑与新增共享器械、`409 duplicate` 自动复用、AI 未配置提示。
3. **`EquipmentUsageSheet.test.jsx`**（新增）：覆盖 KPI 概览、分用户用量表（含 `X / 20` 接近上限态）、最近调用明细、刷新按钮与错误重试。
4. **`Equipment.test.jsx`**：覆盖普通用户看得到「我的健身房」内的 `[data-eq-scan]` 但看不到 `[data-eq-add]` 和 `[data-eq-usage]`；管理员可见 `[data-eq-add]` 与 `[data-eq-usage]` 并可打开统计窗口；识别新增后列表自动刷新。
5. **门禁检查**：`check-locales.mjs`、`check-source-strings.mjs --strict`、`locale-coverage.test.js`、`npm run build`。

### 本地 Docker 端到端手测清单

1. 重建并启动本地 `api` + `web` 容器（`http://localhost:8080`），确认健康检查正常；
2. 管理员配置支持视觉的 HTTPS AI 模型；
3. 进入 `/equipment`，点击识别按钮，一次上传多张含多种器材的健身房照片；
4. 验证识别结果正确分为「系统中已有的器械」与「系统中没有的器械」；
5. 勾选已有器械并批量加入「我的健身房」，确认计数立即增加；
6. 编辑并新增至少 1 个缺失器械，切换另一个普通用户账号登录，确认所有用户均可检索并看到该新器械；
7. 使用更新后的「我的健身房」生成 AI 训练计划，确认新选器械生效。

---

## 10. 实施顺序与已确认决策

### 建议实施顺序

1. **Phase 1**：扩展 `api/coach/core/adapters/`（`http.js`、`openai.js`、`anthropic.js`、`gemini.js`）多模态传图支持（保持向后兼容）。
2. **Phase 2**：实现 `api/equipment/usage.js`（滚动 `20 次/小时/人` 配额 + 持久化统计）与 `api/equipment/recognize.js`，调整 `store.js`、`routes.js`、`server.js` 与 `openapi.yaml`（开放已登录用户新增 + 重名防呆 + 识别接口 + 管理员用量查询接口）。
3. **Phase 3**：补充前端 `equipment-api.js`（识别与用量查询接口）与 `gym-equipment.js` 的 `addGymEquipmentItems()`。
4. **Phase 4**：实现 `EquipmentScanSheet.jsx`、`EquipmentUsageSheet.jsx`、`Equipment.jsx` 入口联动、`Admin.jsx` 统计入口、`.eq-scan-*`/`.eq-usage-*` 样式与 29 国语言包键。
5. **Phase 5**：运行前后端自动化测试与 i18n/构建门禁，本地 Docker 重建部署并完成端到端验收。

### 已确认决策记录

1. **入口按钮位置**：固定放在器材库页面「我的健身房」操作条（`.eq-gym-bar`）内。
2. **手动「+ 添加器材」按钮**：`[data-eq-add]` 继续**仅对管理员用户可见**（`canManage`）；普通用户通过识别弹窗新增缺失器械（新增后写入全站共享库，所有已登录用户均可访问）。
3. **配额与用量监控**：设置独立滚动配额 **20 次/小时/人**（不消耗 AI Coach 每日配额），持久化统计至 `DATA_DIR/equipment-scan-stats.json`；提供管理员专用统计窗口（`EquipmentUsageSheet`），可在 `/equipment` 和 `/admin` 打开查看总使用情况。
