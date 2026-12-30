# openGym 动作库健身器械全景清单

> 本文档基于仓库当前版本动作库（`catalogue/exercises/*.json`）与前后端器械建模源码静态分析整理而成，供查阅动作库器械覆盖范围、配置健身房器械档案（`equipProfiles`），以及后续对接“健身房器材清单导入 / 图片识别映射”时作为权威对照字典使用。

---

## 1. 概览与核心统计

- **动作库文件总数**：**6,554** 个 JSON 文件（`catalogue/exercises/*.json`）
  - **标准独立动作（canonical）**：**5,632** 个
  - **性别体型插画变体（含 `variantOf` 字段）**：**922** 个（无独立器械属性，统计均按独立动作口径计算）
- **主器械标签（`equipment`）**：词表共声明 **35** 种，动作库实际使用 **34** 种 + 预留 **1** 种（`clubbell`）
- **固定器械细分类型（`machineKind`）**：针对 4 类固定/辅助器械主标签（共 **464** 个动作），细分为 **28** 个枚举值（**27 张实体器械卡片**覆盖 423 个动作 + **`none`** 标记 41 个无需机器的辅助动作）
- **必选附加设施（`ACCESSORIES`）**：**3** 项——`bench`（428 个动作）、`adjustable bench`（180 个动作）、`pull-up bar`（138 个动作）
- **配套纯器械 SVG 示意图**：[docs/assets/equipment/](assets/equipment/) 共 **126** 张 `72×72 px` 轻量矢量示意图（覆盖 35 主标签、28 固定器械子类、3 附加设施、龙门架附件、隐含架台、混合器材拆解，以及本次补充的 **22 种动作库隐含专项器械** + **12 种动作库暂无内置条目的常见健身房扩展器械**）
- **相关权威源码**：
  - 词表与校验：[validate.mjs](../scripts/catalogue/validate.mjs)（`EQUIPMENT`、`NEEDS`、`MACHINE_EQUIPMENT`、`MACHINE_KINDS`）
  - 前端器械档案与过滤：[equipment.js](../frontend/src/lib/equipment.js)、[machine-kinds.js](../frontend/src/lib/machine-kinds.js)
  - 计重与抗阻分类：[exercises.ts](../frontend/src/lib/exercises.ts)
  - AI 教练候选池过滤：[library.js](../api/coach/core/library.js)（`equipmentAllows`、`machineAllows`、`benchAllows`、`ownsNoDumbbells`）
  - 单馆重量库存与配重计算：[gym-inventory.ts](../frontend/src/lib/gym-inventory.ts)、[bar.ts](../frontend/src/lib/bar.ts)、[plates.ts](../frontend/src/lib/plates.ts)、[dumbbells.ts](../frontend/src/lib/dumbbells.ts)
  - 官方中文词条：[zh.js](../frontend/src/locales/zh.js)、[zh.json](../catalogue/i18n/zh.json)

---

## 2. openGym 器械五层数据模型

openGym 并非只用一个字段描述器械，而是通过 **5 层结构** 共同决定一个动作在健身房里是否可执行、以及如何计算配重与渐进超负荷：

```text
第 1 层：equipment (35 种主器械标签，body weight 恒可用)
   └── 第 2 层：machineKind (针对 4 类器械主标签细分的 27 张实体卡片 + none)
第 3 层：ACCESSORIES / needs (bench / adjustable bench / pull-up bar，显式 + 名称推断)
第 4 层：Per-Gym Inventory (杠铃杆自重、杠铃片 pairs、哑铃架、插销配重栈、单/双只计重)
第 5 层：kit 自定义小器械标签 (用户自由文本) + 隐藏在动作名/步骤中的隐含器械与配件
```

### 过滤与可用性规则要点
1. **`body weight`（自重）恒可用**：无论器械档案如何勾选，徒手动作不会被主标签屏蔽（`ALWAYS_AVAILABLE`），仅受第 3 层附加设施（如 `pull-up bar`、`bench`）约束。
2. **`machineKind` 优先级高于宽泛主标签**：当器械档案配置了 `machines` 列表后，针对 `leverage machine`、`sled machine`、`smith machine`、`assisted` 这 4 类动作改为按 `machineKind` 精确判断，可跨主标签聚合（例如勾选 `leg-press` 会同时放行 45° 滑车倒蹬 `sled machine` 和杠杆坐姿腿举 `leverage machine`）；`machineKind: "none"` 的辅助动作视同自重保留。
3. **凳子与“我没有哑铃”独立开关**：
   - 未启用器械档案时，仍可通过 `S.bench`（`'adjustable' | 'flat' | 'none'`）与 `S.dumbbells.none.on` 全局过滤斜板凳动作和哑铃动作。
   - **AI 教练侧注意事项**：[library.js](../api/coach/core/library.js) 已同步支持 `equipment`、`machines`、`bench` 与 `ownsNoDumbbells`，但不会直接检查 `pull-up bar` 附加设施。
4. **计重与渐进超负荷语义（[exercises.ts](../frontend/src/lib/exercises.ts)）**：
   - **无外部千克负重类（`BODYWEIGHT_EQ`）**：`body weight`、`band`、`resistance band`（默认按次数/时间递增，不要求填重量）。
   - **标准负重类（`LOADED_EQ`，13 种）**：`barbell`、`ez barbell`、`olympic barbell`、`trap bar`、`dumbbell`、`kettlebell`、`clubbell`、`macebell`、`cable`、`leverage machine`、`smith machine`、`sled machine`、`weighted`。
   - **减重助力类（`isAssisted`）**：`leverage machine` 且名称含 `assisted`，或 JSON 显式标有 `"assisted": true`。记录的重量代表“机器托举的辅助力”，数值越小难度越大，渐进方向相反。

---

## 3. 第一层：35 种主器械标签（`equipment`）全量统计表

按独立动作数量降序排列（合计 **5,632** 个独立动作；官方中文名取自 [zh.js](../frontend/src/locales/zh.js)）：

| # | 示意图 | 英文枚举值 | 官方中文名 | 动作数 | 占比 | 计重/记录模式 | 代表动作示例（ID + 中英文名） |
|---:|:---:|---|---|---:|---:|---|---|
| 1 | <img src="assets/equipment/body-weight.svg" width="72" height="72" alt="自重" /> | `body weight` | 自重 | 2,246 | 39.88% | 自重 / 次数或计时（`hold`） | `0251` chest dip（胸部双杠臂屈伸）、`0463` front plank（前平板支撑）、`0652` pull-up（引体向上） |
| 2 | <img src="assets/equipment/dumbbell.svg" width="72" height="72" alt="哑铃" /> | `dumbbell` | 哑铃 | 757 | 13.44% | 负重（支持单/双只、哑铃架库存） | `0289` dumbbell bench press（哑铃卧推）、`0293` dumbbell bent over row（哑铃俯身划船）、`0308` dumbbell fly（哑铃飞鸟） |
| 3 | <img src="assets/equipment/cable.svg" width="72" height="72" alt="绳索" /> | `cable` | 绳索 | 446 | 7.92% | 负重（支持插销配重片栈） | `0861` cable seated row（绳索坐姿划船）、`0150` cable bar lateral pulldown（绳索杠高位下拉）、`0196` cable pull through（绳索胯下拉） |
| 4 | <img src="assets/equipment/barbell.svg" width="72" height="72" alt="杠铃" /> | `barbell` | 杠铃 | 389 | 6.91% | 负重（双侧算片，默认杆 20 kg / 45 lb） | `0025` barbell bench press（杠铃卧推）、`0043` barbell full squat（杠铃全蹲）、`0027` barbell bent over row（杠铃俯身划船） |
| 5 | <img src="assets/equipment/leverage-machine.svg" width="72" height="72" alt="杠杆器械" /> | `leverage machine` | 杠杆器械 | 279 | 4.95% | 负重 / 助力（需 `machineKind`，支持配重栈） | `0585` 坐姿腿屈伸、`0586` 俯卧腿弯举、`0596` 蝴蝶机夹胸 |
| 6 | <img src="assets/equipment/band.svg" width="72" height="72" alt="弹力带" /> | `band` | 弹力带 | 261 | 4.63% | 等同自重（按次数递增） | `0005` band alternate biceps curl（弹力带交替二头弯举）、`0784` squat (with band)（弹力带深蹲）、`0793` band standing lateral raise（弹力带站姿侧平举） |
| 7 | <img src="assets/equipment/kettlebell.svg" width="72" height="72" alt="壶铃" /> | `kettlebell` | 壶铃 | 187 | 3.32% | 负重（支持单只/总重） | `4133` kettlebell suitcase deadlift（壶铃手提箱硬拉）、壶铃摇摆、高脚杯深蹲 |
| 8 | <img src="assets/equipment/resistance-band.svg" width="72" height="72" alt="阻力带" /> | `resistance band` | 阻力带 | 149 | 2.65% | 等同自重（按次数递增） | 环形臀圈/长阻力带激活、拉伸与抗阻训练 |
| 9 | <img src="assets/equipment/weighted.svg" width="72" height="72" alt="负重" /> | `weighted` | 负重 | 148 | 2.63% | 负重（单叠算片 `SINGLE_EQ`） | `0841` weighted pull-up（负重引体向上）、`0830` weighted bench dip（负重凳上臂屈伸）、`0838` 颈部头带侧卧抬头、`10676` 负重背包行走 |
| 10 | <img src="assets/equipment/suspension-trainer.svg" width="72" height="72" alt="悬挂训练带" /> | `suspension trainer` | 悬挂训练带 | 133 | 2.36% | 自重 / 次数 | TRX 反向划船、悬挂俯卧撑、`10663` ring skin the cat（吊环穿猫式，含 26 个吊环动作） |
| 11 | <img src="assets/equipment/smith-machine.svg" width="72" height="72" alt="史密斯机" /> | `smith machine` | 史密斯机 | 94 | 1.67% | 负重（默认杆 9 kg / 20 lb 或 `0`；`mk: smith`） | `0748` smith bench press（史密斯推胸）、`0746` smith back shrug（史密斯机背后耸肩） |
| 12 | <img src="assets/equipment/stability-ball.svg" width="72" height="72" alt="健身球" /> | `stability ball` | 健身球 | 71 | 1.26% | 自重 / 核心稳定 | 瑞士球卷腹、瑞士球臀桥腿弯举、靠墙球深蹲 |
| 13 | <img src="assets/equipment/ez-barbell.svg" width="72" height="72" alt="曲杆杠铃" /> | `ez barbell` | 曲杆杠铃 | 50 | 0.89% | 负重（双侧算片，默认杆 10 kg / 25 lb） | EZ 杆牧师凳弯举、`1748` ez bar lying close grip triceps extension behind head（曲杆仰卧臂屈伸/碎颅者） |
| 14 | <img src="assets/equipment/medicine-ball.svg" width="72" height="72" alt="药球" /> | `medicine ball` | 药球 | 50 | 0.89% | 爆发力 / 核心抛砸 | 药球砸地、俄罗斯转体、胸前推掷 |
| 15 | <img src="assets/equipment/roller.svg" width="72" height="72" alt="滚轴" /> | `roller` | 滚轴 | 49 | 0.87% | 筋膜放松 / 灵活性 | `11572` lying thoracic extensions on foam roller（泡沫轴仰卧胸椎伸展）、`2947` 滚压小腿前侧泡沫轴放松 |
| 16 | <img src="assets/equipment/sled-machine.svg" width="72" height="72" alt="雪橇" /> | `sled machine` | 雪橇 | 48 | 0.85% | 负重（单叠算片，支持配重栈/距离记录） | `0739` 45° 滑车腿举、`1382` sled hack squat（滑车哈克深蹲）、`2563` power sled pull row（动力雪橇拉划） |
| 17 | <img src="assets/equipment/massage-ball.svg" width="72" height="72" alt="按摩球" /> | `massage ball` | 按摩球 | 46 | 0.82% | 局部筋膜释放（`accV=2` 从泡沫轴拆分） | `3568` roll ball piriformis release（球滚梨状肌放松）、`4462` roll ball foot（按摩球滚压足部） |
| 18 | <img src="assets/equipment/weight-plate.svg" width="72" height="72" alt="杠铃片" /> | `weight plate` | 杠铃片 | 45 | 0.80% | 片重直持训练 | `1044` plate pinch（杠铃片捏握）、`10114` weighted plate lu raise（负重杠铃片卢式上举）、斯文推胸 |
| 19 | <img src="assets/equipment/rope.svg" width="72" height="72" alt="绳" /> | `rope` | 绳 | 44 | 0.78% | 有氧 / 爆发 / 攀爬 / 拉伸 | `0128` battling ropes（战绳）、`2612` jump rope（跳绳）、`0680` rope climb（爬绳）、`1378` calf stretch with rope（绳子小腿拉伸） |
| 20 | <img src="assets/equipment/assisted.svg" width="72" height="72" alt="辅助" /> | `assisted` | 辅助 | 43 | 0.76% | 2 个助力机 + 41 个无机器辅助 | `1028` assisted standing triceps dip（辅助站姿三头肌臂屈伸）、`9510` partner assisted pull up（搭档辅助引体）、`0018` 毛巾辅助三头伸展 |
| 21 | <img src="assets/equipment/landmine.svg" width="72" height="72" alt="地雷管" /> | `landmine` | 地雷管 | 33 | 0.59% | 杠铃一端插入旋转底座 | `2976` landmine squat and press（地雷管深蹲推举）、`10052` landmine cossack squat（地雷杆哥萨克深蹲）、`11092` 跪姿 180° 转体 |
| 22 | <img src="assets/equipment/bosu-ball.svg" width="72" height="72" alt="波速球" /> | `bosu ball` | 波速球 | 12 | 0.21% | 不稳定平面平衡 / 核心 | `0653` push-up (bosu ball)（俯卧撑/波速球）、`10868` bosu ball squat（波速球深蹲） |
| 23 | <img src="assets/equipment/sandbag.svg" width="72" height="72" alt="沙袋" /> | `sandbag` | 沙袋 | 12 | 0.21% | 功能性负重 / 扛运 | `10383` weighted sandbag deadlift（负重沙袋硬拉）、`10386` 沙袋扛肩行走、`2712` strongman sandbag walk（大力士沙袋行走） |
| 24 | <img src="assets/equipment/trap-bar.svg" width="72" height="72" alt="六角杠" /> | `trap bar` | 六角杠 | 10 | 0.18% | 负重（双侧算片，默认杆 25 kg / 55 lb） | `0811` trap bar deadlift（六角杠硬拉）、`2912` trap bar farmers carry（六角杠农夫行走） |
| 25 | <img src="assets/equipment/olympic-barbell.svg" width="72" height="72" alt="奥杆" /> | `olympic barbell` | 奥杆 | 8 | 0.14% | 负重（双侧算片，默认杆 20 kg / 45 lb） | `5122` barbell clean and jerk（杠铃高翻挺举）、`5704` barbell hang power clean（杠铃悬垂力量翻） |
| 26 | <img src="assets/equipment/stationary-bike.svg" width="72" height="72" alt="动感单车" /> | `stationary bike` | 动感单车 | 5 | 0.09% | 有氧计时 / 速度 | `2138` stationary bike run v. 3（固定自行车）、`3893` assault bike run（战斗风阻单车）；含历史异常 `2197` 跑步机跑步 |
| 27 | <img src="assets/equipment/elliptical-machine.svg" width="72" height="72" alt="椭圆机" /> | `elliptical machine` | 椭圆机 | 5 | 0.09% | 有氧计时 / 速度 | `2141` walk elliptical cross trainer（椭圆机步行）、`2140` walk wave machine（步行波浪机） |
| 28 | <img src="assets/equipment/wheel-roller.svg" width="72" height="72" alt="健腹轮" /> | `wheel roller` | 健腹轮 | 4 | 0.07% | 自重抗伸展核心 | `0857` wheel rollerout（腹轮前推）、`0796` standing wheel rollerout（站姿腹轮前推） |
| 29 | <img src="assets/equipment/macebell.svg" width="72" height="72" alt="锤铃" /> | `macebell` | 锤铃 | 2 | 0.04% | 负重旋转 / 摆动 | `10410` steel mace squat（钢制重锤深蹲）、`10411` steel mace halo（钢制重锤绕头） |
| 30 | <img src="assets/equipment/tire.svg" width="72" height="72" alt="轮胎" /> | `tire` | 轮胎 | 2 | 0.04% | 大力士翻轮胎 | `2459` tire flip（翻轮胎）、`2730` strongman tire flip（大力士翻轮胎） |
| 31 | <img src="assets/equipment/hammer.svg" width="72" height="72" alt="锤" /> | `hammer` | 锤 | 1 | 0.02% | 爆发力砸轮胎 | `1496` sledge hammer（大锤） |
| 32 | <img src="assets/equipment/upper-body-ergometer.svg" width="72" height="72" alt="上肢功率车" /> | `upper body ergometer` | 上肢功率车 | 1 | 0.02% | 上肢有氧 / 康复 | `2139` hands bike（手摇车） |
| 33 | <img src="assets/equipment/skierg-machine.svg" width="72" height="72" alt="滑雪机" /> | `skierg machine` | 滑雪机 | 1 | 0.02% | 全身 / 上肢有氧 | `2142` ski ergometer（滑雪测功仪） |
| 34 | <img src="assets/equipment/stepmill-machine.svg" width="72" height="72" alt="爬楼机" /> | `stepmill machine` | 爬楼机 | 1 | 0.02% | 下肢有氧 | `2311` walking on stepmill（踏步机步行） |
| 35 | <img src="assets/equipment/clubbell.svg" width="72" height="72" alt="棍铃" /> | `clubbell` | 棍铃 | 0 | 0.00% | 负重（预留支持） | 动作库暂无内置条目，`validate.mjs` 与 `ALL_EQUIPMENT` 已内置（issue #393），供器械档案和自定义动作使用 |

> 合计：`2,246 + 757 + 446 + 389 + 279 + 261 + 187 + 149 + 148 + 133 + 94 + 71 + 50 + 50 + 49 + 48 + 46 + 45 + 44 + 43 + 33 + 12 + 12 + 10 + 8 + 5 + 5 + 4 + 2 + 2 + 1 + 1 + 1 + 1 + 0 = 5,632`。

---

## 4. 第二层：28 种固定器械细分类型（`machineKind`）分组详解

针对 `leverage machine`（279）+ `smith machine`（94）+ `sled machine`（48）+ `assisted`（43）= **464** 个动作，[machine-kinds.js](../frontend/src/lib/machine-kinds.js) 按 **5 大分组** 提供了 **27 张实体器械卡片**（覆盖 **423** 个动作），外加 **`none`**（**41** 个非机器辅助动作）。

### 4.1 腿部（`legs`，10 类，共 123 个动作）

| 示意图 | `machineKind` | 官方中文名 | 动作数 | 跨主标签构成 | 常见别名 / 覆盖器械 |
|:---:|---|---|---:|---|---|
| <img src="assets/equipment/mk-leg-press.svg" width="72" height="72" alt="腿举机" /> | `leg-press` | 腿举机 | 29 | `sled machine` 16 + `leverage machine` 13 | 45° 斜蹬倒蹬机、水平坐姿腿举、垂直蹬腿 |
| <img src="assets/equipment/mk-hack-squat.svg" width="72" height="72" alt="哈克深蹲" /> | `hack-squat` | 哈克深蹲 | 15 | `sled machine` 9 + `leverage machine` 6 | 正/反向哈克深蹲机、哈克提踵 |
| <img src="assets/equipment/mk-calf-raise.svg" width="72" height="72" alt="提踵机" /> | `calf-raise` | 提踵机 | 15 | `leverage machine` 12 + `sled machine` 3 | 站姿、坐姿、驴式提踵机 |
| <img src="assets/equipment/mk-squat-machine.svg" width="72" height="72" alt="深蹲机" /> | `squat-machine` | 深蹲机 | 11 | `leverage machine` 9 + `sled machine` 2 | 钟摆深蹲（Pendulum）、V-Squat、杠杆全蹲机 |
| <img src="assets/equipment/mk-leg-curl.svg" width="72" height="72" alt="腿弯举" /> | `leg-curl` | 腿弯举 | 11 | `leverage machine` 11 | 俯卧、坐姿、站姿单腿腘绳肌弯举机 |
| <img src="assets/equipment/mk-belt-squat.svg" width="72" height="72" alt="腰带深蹲" /> | `belt-squat` | 腰带深蹲 | 10 | `leverage machine` 10 | 腰带深蹲、腰带分腿蹲、腰带硬拉机 |
| <img src="assets/equipment/mk-hip-abduction.svg" width="72" height="72" alt="髋外展与内收" /> | `hip-abduction` | 髋外展与内收 | 10 | `leverage machine` 10 | 坐姿/站姿大腿内外侧开合机 |
| <img src="assets/equipment/mk-leg-extension.svg" width="72" height="72" alt="腿屈伸" /> | `leg-extension` | 腿屈伸 | 8 | `leverage machine` 8 | 坐姿股四头肌伸膝机 |
| <img src="assets/equipment/mk-hip-thrust.svg" width="72" height="72" alt="臀推机" /> | `hip-thrust` | 臀推机 | 8 | `leverage machine` 8 | 插销/挂片式臀桥臀推机 |
| <img src="assets/equipment/mk-glute-machine.svg" width="72" height="72" alt="臀部后踢" /> | `glute-machine` | 臀部后踢 | 6 | `leverage machine` 6 | 后踢腿机、反向山羊挺身机（Reverse Hyper） |

### 4.2 推类（`push`，5 类，共 56 个动作）

| 示意图 | `machineKind` | 官方中文名 | 动作数 | 跨主标签构成 | 常见别名 / 覆盖器械 |
|:---:|---|---|---:|---|---|
| <img src="assets/equipment/mk-chest-press.svg" width="72" height="72" alt="推胸机" /> | `chest-press` | 推胸机 | 26 | `leverage machine` 26 | 坐姿/上斜/下斜/仰卧推胸机 |
| <img src="assets/equipment/mk-pec-deck.svg" width="72" height="72" alt="蝴蝶机与反向飞鸟" /> | `pec-deck` | 蝴蝶机与反向飞鸟 | 10 | `leverage machine` 10 | 坐姿蝴蝶机夹胸、反向飞鸟后束机 |
| <img src="assets/equipment/mk-shoulder-press.svg" width="72" height="72" alt="推肩机" /> | `shoulder-press` | 推肩机 | 9 | `leverage machine` 9 | 坐姿肩部推举机 |
| <img src="assets/equipment/mk-triceps-machine.svg" width="72" height="72" alt="三头与双杠臂屈伸机" /> | `triceps-machine` | 三头与双杠臂屈伸机 | 7 | `leverage machine` 7 | 坐姿臂屈伸机、机械三头下压/伸展机 |
| <img src="assets/equipment/mk-lateral-raise.svg" width="72" height="72" alt="侧平举机" /> | `lateral-raise` | 侧平举机 | 4 | `leverage machine` 4 | 坐姿/站姿侧平举机 |

### 4.3 拉类（`pull`，5 类，共 69 个动作）

| 示意图 | `machineKind` | 官方中文名 | 动作数 | 跨主标签构成 | 常见别名 / 覆盖器械 |
|:---:|---|---|---:|---|---|
| <img src="assets/equipment/mk-seated-row.svg" width="72" height="72" alt="划船机" /> | `seated-row` | 划船机 | 18 | `leverage machine` 18 | 坐姿划船机、胸托划船机、高低拉划船机 |
| <img src="assets/equipment/mk-lat-pulldown.svg" width="72" height="72" alt="高位下拉" /> | `lat-pulldown` | 高位下拉 | 16 | `leverage machine` 16 | 固定轨迹高位下拉机、高拉机 |
| <img src="assets/equipment/mk-t-bar-row.svg" width="72" height="72" alt="T杠划船" /> | `t-bar-row` | T杠划船 | 15 | `leverage machine` 15 | 胸托/杠杆 T 杠划船机 |
| <img src="assets/equipment/mk-biceps-curl.svg" width="72" height="72" alt="二头弯举机" /> | `biceps-curl` | 二头弯举机 | 11 | `leverage machine` 11 | 机械牧师凳弯举机、二头肌弯举机 |
| <img src="assets/equipment/mk-back-extension.svg" width="72" height="72" alt="背部伸展与GHD" /> | `back-extension` | 背部伸展与GHD | 9 | `leverage machine` 9 | 机械背部伸展机、GHD 臀腿开发机、罗马椅 |

### 4.4 史密斯与助力（`racks`，2 类，共 104 个动作）

| 示意图 | `machineKind` | 官方中文名 | 动作数 | 跨主标签构成 | 常见别名 / 覆盖器械 |
|:---:|---|---|---:|---|---|
| <img src="assets/equipment/smith-machine.svg" width="72" height="72" alt="史密斯机" /> | `smith` | 史密斯机 | 94 | `smith machine` 94 | 全部史密斯机动作 |
| <img src="assets/equipment/mk-assisted-pullup.svg" width="72" height="72" alt="助力引体向上与臂屈伸" /> | `assisted-pullup` | 助力引体向上与臂屈伸 | 10 | `leverage machine` 8 + `assisted` 2 | 配重助力引体向上/双杠臂屈伸机（Gravitron） |

### 4.5 其他专项器械（`more`，5 类，共 71 个动作）

| 示意图 | `machineKind` | 官方中文名 | 动作数 | 跨主标签构成 | 具体器械构成说明 |
|:---:|---|---|---:|---|---|
| <img src="assets/equipment/mk-ab-machine.svg" width="72" height="72" alt="腹部与转体器械" /> | `ab-machine` | 腹部与转体器械 | 20 | `leverage machine` 20 | 坐姿卷腹机、躯干旋转机 |
| <img src="assets/equipment/mk-push-sled.svg" width="72" height="72" alt="推拉雪橇" /> | `push-sled` | 推拉雪橇 | 18 | `sled machine` 18 | 动力雪橇（Prowler / Power Sled）推、拉、行走 |
| <img src="assets/equipment/mk-pilates.svg" width="72" height="72" alt="普拉提核心床" /> | `pilates` | 普拉提核心床 | 15 | `leverage machine` 15 | Pilates Reformer 核心床训练动作（`10654–10856`） |
| <img src="assets/equipment/mk-other.svg" width="72" height="72" alt="其他所有器械" /> | `other` | 其他所有器械 | 12 | `leverage machine` 12 | 挂片四向练颈机（3）、杠杆耸肩/无握耸肩机（3）、杠杆硬拉/罗马尼亚硬拉机（2）、杠杆上拉机 Pullover（1）、杠杆坐姿早安式体前屈机（1）、杠杆站姿抬腿机（1）、杠杆握力器机（1） |
| <img src="assets/equipment/mk-cardio.svg" width="72" height="72" alt="有氧器械" /> | `cardio` | 有氧器械 | 6 | `leverage machine` 6 | 划船机（`1161`）、坡度/倒走跑步机（`3666` / `9608`）、杠杆踏步机（`0938`）、椭圆交叉机（`2331`）、固定单车（`0798`） |

### 4.6 非机器辅助标记（`none`，41 个动作）

| 示意图 | `machineKind` | 动作数 | 适用范围 | 实际辅助方式 |
|:---:|---|---:|---|---|
| <img src="assets/equipment/mk-none.svg" width="72" height="72" alt="非机器辅助" /> | `none` | 41 | 全部属于 `equipment: "assisted"`，**无需任何固定器械** | **搭档辅助**（如 `9510`）、**毛巾 / 床单**（`0018`、`3747`）、**弹力带**（`2997`、`4718`）、**木棍**（`9980`、`9989`）、**稳定球**（`1715`、`1716`） |

> 合计：`123 + 56 + 69 + 104 + 71 + 41 = 464` 个动作（与 `279 + 94 + 48 + 43 = 464` 完全一致）。

---

## 5. 第三层：3 类必选附加设施（`ACCESSORIES`）

除了 `equipment` 主标签外，[equipment.js](../frontend/src/lib/equipment.js) 还维护了 3 项附加设施。自带座椅/靠背的机器（`SELF_CONTAINED`：`leverage machine`、`sled machine`、`assisted`）豁免此检查。

| 示意图 | 附加设施键 | 官方中文名 | 涉及动作数 | 来源拆解 | 主要分布主标签（Top） |
|:---:|---|---|---:|---|---|
| <img src="assets/equipment/acc-bench.svg" width="72" height="72" alt="卧推凳" /> | `bench` | 卧推凳（平凳） | **428** | JSON `"needs": ["bench"]` 显式声明 **101** 个 + 名称含 `bench`/`incline`/`decline` 推断 **327** 个（其中仅需平凳 **248** 个） | `dumbbell` 167、`barbell` 88、`body weight` 66、`cable` 48、`smith machine` 17、`weighted` 13、`ez barbell` 10 |
| <img src="assets/equipment/acc-adjustable-bench.svg" width="72" height="72" alt="可调节训练凳" /> | `adjustable bench` | 可调节训练凳 | **180** | 名称含 `incline`/`decline` 且排除 `NO_TILT_BENCH`（俯卧撑、平板支撑、跑步机坡度、跳箱、台阶等） | `dumbbell` 80、`cable` 29、`barbell` 26、`body weight` 22、`smith machine` 10、`band` 5、`ez barbell` 4 |
| <img src="assets/equipment/acc-pull-up-bar.svg" width="72" height="72" alt="引体向上杆" /> | `pull-up bar` | 引体向上杆（单杠） | **138** | JSON `"needs": ["pull-up bar"]` 显式声明 **9** 个 + 名称含 `pull-up`/`chin-up`/`hanging`/`dead hang`/`muscle-up` 推断 **129** 个 | `body weight` 106、`suspension trainer` 11、`weighted` 9、`band` 5、`barbell` 3 |

---

## 6. 第四层：单馆重量库存体系（Per-Gym Inventory）

每个器械档案（`equipProfiles`）可独立保存所在健身房的真实重量配置（[gym-inventory.ts](../frontend/src/lib/gym-inventory.ts)）：

### 6.1 5 类杠铃杆默认空杆重（[bar.ts](../frontend/src/lib/bar.ts)）

| 示意图 | `equipment` 值 | 默认空杆（公制 kg） | 默认空杆（英制 lb） | 说明 |
|:---:|---|---:|---:|---|
| <img src="assets/equipment/barbell.svg" width="72" height="72" alt="标准直杠" /> | `barbell` | 20 kg | 45 lb | 标准直杠 |
| <img src="assets/equipment/olympic-barbell.svg" width="72" height="72" alt="举重奥杆" /> | `olympic barbell` | 20 kg | 45 lb | 举重奥杆（快捷可选 15 / 10 / 7.5 kg 短杆） |
| <img src="assets/equipment/ez-barbell.svg" width="72" height="72" alt="曲杆" /> | `ez barbell` | 10 kg | 25 lb | 曲杆（W 杆） |
| <img src="assets/equipment/trap-bar.svg" width="72" height="72" alt="六角杠" /> | `trap bar` | 25 kg | 55 lb | 六角杠 |
| <img src="assets/equipment/smith-machine.svg" width="72" height="72" alt="史密斯挂杆" /> | `smith machine` | 9 kg | 20 lb | 史密斯挂杆重；配重平衡机型可设为 `0`（无杆重） |

### 6.2 杠铃片库存（[plates.ts](../frontend/src/lib/plates.ts)）
- **公制片规格（kg）**：`25, 20, 15, 10, 5, 2.5, 2, 1.5, 1.25, 1, 0.5`（默认标准馆不含 `2, 1.5, 1, 0.5` 微小片，其余默认各 6 对）
- **英制片规格（lb）**：`45, 35, 25, 15, 10, 5, 2.5, 1.25, 1, 0.5`（默认标准馆不含 `15, 1.25, 1, 0.5`，其余默认各 6 对）
- **装片模式**：默认双侧对称装片；`SINGLE_EQ`（`weighted`、`sled machine`）按单叠挂片计算。

### 6.3 哑铃架、壶铃与插销配重片栈（[dumbbells.ts](../frontend/src/lib/dumbbells.ts)）
- **哑铃架预设**：公制 `2–50 kg`（步进 2 kg）、英制 `5–100 lb`（步进 5 lb）；支持全局开关 `S.dumbbells.none.on`（“我没有哑铃”）。
- **单/双只计重语义（`BELL_EQ`：`dumbbell`、`kettlebell`）**：支持 `as`（按输入）、`each`（单只重量，双手动作容量 ×2）、`total`（两只总重）。
- **插销配重片栈（`STACK_EQ`：`leverage machine`、`cable`、`sled machine`，非助力类）**：可按具体动作录入机器真实插销重量档位（如 `5, 11.3, 18.1 kg`），避免递增和热身组落到不存在的重量档。

---

## 7. 第五层：隐含器械、龙门架配件与“一标多物”深度拆解

以下实体器械**没有独立的一级 `equipment` 标签**，但在真实健身房盘点、器材拍照识别或生成训练计划时非常关键。

### 7.1 绳索龙门架（`cable`，446 个动作）的 6 类必配把手/附件

| 示意图 | 配件名称 | 动作提及规模 | 典型用途 |
|:---:|---|---:|---|
| <img src="assets/equipment/att-d-handle.svg" width="72" height="72" alt="单手 D 型把手" /> | 单手 D 型把手 / 马镫握把（Single D-handle） | ~80 个单臂动作 | 单臂绳索划船、侧平举、弯举、面拉等 |
| <img src="assets/equipment/att-triceps-rope.svg" width="72" height="72" alt="双头麻绳" /> | 双头麻绳 / 三头肌绳（Rope attachment） | 51（43 个标题含 `with rope`） | 绳索下压、过头三头伸展、绳索胯下拉、锤式弯举 |
| <img src="assets/equipment/att-lat-bar.svg" width="72" height="72" alt="直杆/高位下拉长杆" /> | 直杆 / 高位下拉长杆（Straight / Lat bar） | 23+（直杆）+ 宽握下拉系列 | 高位下拉、直杆弯举、直杆下压 |
| <img src="assets/equipment/att-ankle-strap.svg" width="72" height="72" alt="脚踝扣带" /> | 脚踝扣带（Ankle strap / cuff） | 24（见于动作步骤） | 绳索后踢、髋外展、髋内收 |
| <img src="assets/equipment/att-v-bar.svg" width="72" height="72" alt="V 型窄距三角把" /> | V 型把 / 窄距三角把（V-bar） | 13 | 坐姿/站姿窄距划船、三头下压 |
| <img src="assets/equipment/att-ez-attachment.svg" width="72" height="72" alt="曲杆附件" /> | 曲杆附件（EZ-bar cable attachment） | 若干 | 绳索曲杆弯举与下压（此外有 48 个绳索动作需配合平凳，其中 29 个需可调斜凳） |

### 7.2 隐藏在自由重量与自重标签下的 8 类专用架台/凳类

| 示意图 | 隐含设施 | 提及动作数 | 实际分散在哪些主标签下 | 说明 |
|:---:|---|---:|---|---|
| <img src="assets/equipment/st-power-rack.svg" width="72" height="72" alt="深蹲架" /> | **深蹲架 / 力量举框架（Squat Rack / Power Cage）** | 杠铃复合主项默认依赖 | `barbell` | 深蹲、架上硬拉（Rack pull）、安全销推举（Pin press）、颈前/后推举等无独立 `rack` 开关 |
| <img src="assets/equipment/st-plyo-box.svg" width="72" height="72" alt="跳箱" /> | **跳箱 / 有氧踏板（Plyo Box / Aerobic Step）** | 74 | `body weight` 41、`dumbbell` 13、`barbell` 5、`cable` 5、`kettlebell` 4 等 | 箱式深蹲、跳箱、登阶（Step-up） |
| <img src="assets/equipment/st-roman-chair.svg" width="72" height="72" alt="罗马椅" /> | **罗马椅 / 45° 山羊挺身凳（Roman Chair / GHD）** | 52 | `body weight` 20、`leverage machine` 10、`band` 7、`dumbbell` 3、`weight plate` 3 等 | 仅 10 个在 `back-extension` 机械类下 |
| <img src="assets/equipment/st-dip-bars.svg" width="72" height="72" alt="双杠" /> | **双杠 / 臂屈伸架（Parallel Dip Bars）** | 44 | `body weight` 27、`leverage machine` 6、`suspension trainer` 4、`weighted` 3 等 | 无双杠场地仍会看到标为 `body weight` 的双杠臂屈伸 |
| <img src="assets/equipment/st-preacher-bench.svg" width="72" height="72" alt="牧师凳" /> | **牧师凳 / 斯科特弯举凳（Preacher Bench）** | 43 | `dumbbell` 17、`leverage machine` 8、`ez barbell` 7、`cable` 7、`barbell` 3、`band` 1 | 仅 8 个在 `biceps-curl` 机械类下 |
| <img src="assets/equipment/st-gymnastic-rings.svg" width="72" height="72" alt="体操吊环" /> | **体操吊环（Gymnastic Rings）** | 32 | `suspension trainer` 26、`body weight` 6 | 如 `0677` ring dips 被归在 `body weight` |
| <img src="assets/equipment/st-captains-chair.svg" width="72" height="72" alt="船长椅" /> | **船长椅 / 悬垂举腿架（Captain's Chair）** | 3 | `body weight` 2、`weighted` 1 | 靠背肘垫抬腿架 |
| <img src="assets/equipment/st-parallettes.svg" width="72" height="72" alt="俄挺架" /> | **俄挺架 / 俯卧撑支架（Parallettes）** | 3 | `body weight` 3 | 如 `10989` 团身俄挺 |

### 7.3 “一标多物”混合标签拆解

**`rope`（44 个动作）实际涵盖 6 种不同用途器材**：

| 示意图 | 细分器材 | 动作数 | 说明 |
|:---:|---|---:|---|
| <img src="assets/equipment/rope.svg" width="72" height="72" alt="战绳" /> | 战绳（Battle Ropes） | **21** | 波浪甩绳、砸绳、半跪/坐姿战绳 |
| <img src="assets/equipment/sub-jump-rope.svg" width="72" height="72" alt="跳绳" /> | 跳绳（Jump Rope） | **8** | 基础跳绳、双摇、高抬腿跳绳 |
| <img src="assets/equipment/sub-climbing-rope.svg" width="72" height="72" alt="攀爬绳" /> | 攀爬绳 / 悬挂绳（Climbing Rope） | **6** | 爬绳、双绳攀爬、绳索引体、反向划船、伦敦桥 |
| <img src="assets/equipment/sub-stretch-strap.svg" width="72" height="72" alt="拉伸绳" /> | 拉伸绳 / 瑜伽拉伸带（Stretch Strap） | **6** | 小腿、腘绳肌、仰卧大脚趾式辅助拉伸 |
| <img src="assets/equipment/sub-strongman-rope.svg" width="72" height="72" alt="大力士拖车拉绳" /> | 大力士拖车拉绳（Strongman Rope） | **2** | 交替拉绳、拉卡车 |
| <img src="assets/equipment/rope.svg" width="72" height="72" alt="绳索交替肩屈曲" /> | 绳索交替肩屈曲（`9185`） | **1** | 归入 `rope` 的单绳肩屈曲动作 |

**`weighted`（148 个动作）实际涵盖的负重装备**：

| 示意图 | 细分装备 | 典型用途 |
|:---:|---|---|
| <img src="assets/equipment/weighted.svg" width="72" height="72" alt="负重腰带" /> | 负重腰带 / 挂片 | 负重引体向上、双杠臂屈伸挂片 |
| <img src="assets/equipment/sub-head-harness.svg" width="72" height="72" alt="颈部负重头带" /> | 颈部训练负重头带（Head harness） | 颈部前后/侧向抗阻抬头 |
| <img src="assets/equipment/sub-weight-vest.svg" width="72" height="72" alt="负重背心" /> | 负重背心 / 负重徒步背包（Weighted vest / Backpack） | 负重行走、负重跑步、徒手进阶 |
| <img src="assets/equipment/sub-wrist-roller.svg" width="72" height="72" alt="卷腕棒与握力器" /> | 卷腕棒与握力器（Wrist roller / Hand squeeze） | 前臂屈伸与握力挤压训练 |
| <img src="assets/equipment/sub-atlas-stone.svg" width="72" height="72" alt="大力士石球" /> | 大力士石球（Atlas stone） | 过头推举、抱球举升 |
| <img src="assets/equipment/weight-plate.svg" width="72" height="72" alt="徒手怀抱配重片" /> | 徒手怀抱杠铃片或哑铃 | 负重卷腹、俄罗斯转体、凳上臂屈伸 |

**日常灵活性与康复辅具（分散在 `body weight` / `assisted` 下）**：

| 示意图 | 辅具类别 | 动作数 | 说明 |
|:---:|---|---:|---|
| <img src="assets/equipment/sub-chair-wall.svg" width="72" height="72" alt="椅子与墙面支撑" /> | 椅子与墙面支撑（Chair / Wall） | **101** | 标题提及 36 个（如靠墙静蹲、椅撑屈伸、坐姿颈部活动度） |
| <img src="assets/equipment/sub-towel-sliders.svg" width="72" height="72" alt="毛巾与滑盘" /> | 毛巾 / 滑盘 / 床单（Towel / Sliders / Bed sheet） | **50+** | 滑盘核心、毛巾阻力拉伸与辅助动作 |
| <img src="assets/equipment/sub-stick-dowel.svg" width="72" height="72" alt="木棍" /> | 木棍 / 肩部体操棍（Stick / Dowel） | **35** | 标题提及 30 个（肩部绕环、胸椎伸展辅助） |

### 7.4 有氧器械分散分布与历史数据注意点

有氧器械在动作库中分散在 **7 处**：

| 示意图 | 有氧器械 | 所在标签位置 | 动作数 | 代表条目 |
|:---:|---|---|---:|---|
| <img src="assets/equipment/stationary-bike.svg" width="72" height="72" alt="固定单车" /> | 动感单车 / 风阻单车 | `stationary bike` + `cardio` | 5 + 1 | `2138` 固定自行车、`3893` 战斗风阻单车、`0798` 固定单车（`cardio`） |
| <img src="assets/equipment/elliptical-machine.svg" width="72" height="72" alt="椭圆机" /> | 椭圆机 / 波浪机 | `elliptical machine` + `cardio` | 5 + 1 | `2141` 椭圆机步行、`2140` 步行波浪机、`2331` 椭圆交叉机（`cardio`） |
| <img src="assets/equipment/sub-treadmill.svg" width="72" height="72" alt="跑步机" /> | 跑步机 | `cardio` + `body weight` + `stationary bike`* | 2 + 1 + 1* | `3666` / `9608` 坡度与倒走（`cardio`）、`2259` 跑步机行走（`body weight`）、`2197` 跑步机跑步* |
| <img src="assets/equipment/sub-rowing-machine.svg" width="72" height="72" alt="划船机" /> | 划船机 | `leverage machine`（`cardio`） | 1 | `1161` rowing machine（动作库唯一划船机） |
| <img src="assets/equipment/upper-body-ergometer.svg" width="72" height="72" alt="上肢功率车" /> | 上肢功率车（手摇车） | `upper body ergometer` | 1 | `2139` hands bike |
| <img src="assets/equipment/skierg-machine.svg" width="72" height="72" alt="滑雪机" /> | 滑雪机（SkiErg） | `skierg machine` | 1 | `2142` ski ergometer |
| <img src="assets/equipment/stepmill-machine.svg" width="72" height="72" alt="爬楼机" /> | 爬楼机 / 踏步机 | `stepmill machine` + `cardio` | 1 + 1 | `2311` 爬楼机步行、`0938` 杠杆踏步机（`cardio`） |

> **\*历史数据源归类特例**：`2197: run on treadmill`（跑步机跑步）当前被归在 `equipment: "stationary bike"` 下，因此在解析或映射“跑步机 / 单车”时需要注意这一历史遗留标签。

### 7.5 动作库中隐藏的 22 种专项、大力士、居家与格斗器械

以下 22 种实体器械**没有独立的一级 `equipment` 标签**，但在动作库全部 5,632 个独立动作的名称/步骤中真实存在（分散在 `barbell`、`dumbbell`、`cable`、`body weight`、`weighted`、`weight plate`、`smith machine` 等宽泛标签下）：

| 示意图 | 器械名称 | 动作数 | 所在主标签 | 代表动作（ID + 中文名） |
|:---:|---|---:|---|---|
| <img src="assets/equipment/miss-safety-squat-bar.svg" width="72" height="72" alt="安全深蹲杠" /> | 安全深蹲杠（Safety Squat Bar / SSB） | 3 | `barbell` | `4218` 安全杠前蹲、`4219` 安全杠垫高脚跟深蹲、`5911` 安全杠早安式体前屈 |
| <img src="assets/equipment/miss-fat-bar.svg" width="72" height="72" alt="粗杆/阿波罗轴杠" /> | 粗杆 / 阿波罗轴杠（Fat / Axle Bar） | 2 | `barbell` | `10110` 杠铃粗杠反握弯举、`2733` 大力士阿波罗杠铃轴 |
| <img src="assets/equipment/miss-chains.svg" width="72" height="72" alt="力量举变阻铁链" /> | 力量举变阻铁链（Chains） | 8（29 处提及） | `barbell`、`dumbbell` | `1509` 杠铃凳上深蹲(加链条)、`4064` 杠铃挂链深蹲、`4199` 杠铃挂链硬拉 |
| <img src="assets/equipment/miss-bench-board.svg" width="72" height="72" alt="卧推木板" /> | 卧推木板（1–3 Board） | 3 | `barbell` | `4068` 杠铃 3 块板卧推、`4069` 2 块板卧推、`4070` 1 块板卧推 |
| <img src="assets/equipment/miss-arm-blaster.svg" width="72" height="72" alt="二头肌孤立板" /> | 二头肌孤立板（Arm Blaster） | 7 | `dumbbell` | `2401` 哑铃二头弯举(手臂塑形板)、`2402` 锤式弯举、`2403` 交替弯举 |
| <img src="assets/equipment/miss-mag-grip.svg" width="72" height="72" alt="MAG 人体工学背阔肌把" /> | MAG 人体工学背阔肌把（MAG Grip） | 1（另 4 处宽中立握下拉） | `cable` | `6392` 绳索磁力握把高位下拉 |
| <img src="assets/equipment/miss-decline-ab-bench.svg" width="72" height="72" alt="下斜仰卧起坐凳" /> | 下斜仰卧起坐凳 / 腹肌板（Decline Bench） | 16 | `body weight`、`band` | `0277` 下斜卷腹、`0281` / `0282` 下斜仰卧起坐 |
| <img src="assets/equipment/miss-slant-board.svg" width="72" height="72" alt="足跟垫高斜板" /> | 足跟垫高斜板 / 提踵垫块（Slant Board / Block） | 20 | `smith machine`、`barbell`、`body weight` | `1050` 史密斯机提踵(垫块)、`1532` 垫高站立罗马尼亚硬拉、`11568` 垫高前脚分腿蹲 |
| <img src="assets/equipment/miss-sissy-squat.svg" width="72" height="72" alt="西西深蹲架" /> | 西西深蹲架（Sissy Squat Stand） | 5 | `body weight`、`weighted` | `0851` 负重西西深蹲、`1489` 西西里深蹲 |
| <img src="assets/equipment/miss-stall-bars.svg" width="72" height="72" alt="肋木架" /> | 肋木架 / 瑞典墙梯（Stall / Wall Bars） | 4 | `body weight` | `11878` 肋木抬腿、`1928` 肋木胫骨屈曲拉伸 |
| <img src="assets/equipment/miss-nordic-bench.svg" width="72" height="72" alt="北欧腿弯举凳" /> | 北欧腿弯举凳 / 勾脚器（Nordic Bench） | 2 | `body weight`、`resistance band` | `7746` 北欧腘绳肌弯举、`4204` 弹力带辅助北欧腿弯举 |
| <img src="assets/equipment/miss-seal-row-bench.svg" width="72" height="72" alt="高架海豹划船凳" /> | 高架海豹划船凳（Seal Row Bench） | 1 | `barbell` | `8798` 杠铃架上海豹划船 |
| <img src="assets/equipment/miss-farmers-handles.svg" width="72" height="72" alt="农夫行走专用杠" /> | 农夫行走专用杠（Farmer's Walk Handles） | 7 | `dumbbell`、`barbell`、`trap bar` | `2133` 农夫行走、`2734` 大力士杠铃农夫行走、`2912` 六角杠农夫行走 |
| <img src="assets/equipment/miss-strongman-log.svg" width="72" height="72" alt="大力士圆木杠" /> | 大力士圆木杠（Strongman Log） | 1 | `weight plate` | `2707` 大力士抬圆木 |
| <img src="assets/equipment/miss-yoke.svg" width="72" height="72" alt="大力士挑担架" /> | 大力士挑担架（Yoke） | 1 | `barbell` | `2735` 大力士轭行走 |
| <img src="assets/equipment/miss-keg.svg" width="72" height="72" alt="大力士负重桶" /> | 大力士负重桶（Keg） | 1 | `weighted` | `3307` 大力士酒桶抛掷 |
| <img src="assets/equipment/miss-water-bottle.svg" width="72" height="72" alt="居家负重水瓶" /> | 居家负重水瓶（Water Bottle） | 39 | `weighted` | `3554` 瓶装锤式弯举、`5988` 瓶装负重硬拉、`6041` 负重瓶罗马尼亚硬拉 |
| <img src="assets/equipment/miss-balance-board.svg" width="72" height="72" alt="摇摆平衡板" /> | 摇摆平衡板（Balance Board） | 3 | `body weight` | `0020` 平衡板、`10733` 平衡板单腿平衡、`5302` 平衡板 v. 2 |
| <img src="assets/equipment/miss-balance-pad.svg" width="72" height="72" alt="平衡软垫" /> | 平衡软垫（Balance Pad） | 1 | `body weight` | `10734` 平衡垫单腿平衡 |
| <img src="assets/equipment/miss-ab-mat.svg" width="72" height="72" alt="腹肌垫" /> | 腹肌垫（AbMat） | 1 | `body weight` | `6555` 腹肌垫仰卧起坐 |
| <img src="assets/equipment/miss-boxing-bag.svg" width="72" height="72" alt="拳击沙袋" /> | 拳击沙袋（Heavy / Boxing Bag） | 7（另 24 拳击动作） | `body weight` | `4582` 刺拳(打沙袋)、`4583` 右直拳(打沙袋)、`4584` 右勾拳(打沙袋) |
| <img src="assets/equipment/miss-hurdle-cones.svg" width="72" height="72" alt="敏捷跨栏架与标志桶" /> | 敏捷跨栏架与标志桶（Hurdles / Cones） | 4（11 处提及） | `body weight` | `4198` 深跳接跨栏跳、`5986` 锥桶训练、`5990` 高栏跳接冲刺和变向 |

---

## 8. 动作库暂未收录（0 内置条目）的 12 种常见健身房扩展器械

以下 12 种器械在商业力量房、CrossFit、普拉提与康复馆十分常见，但 openGym 当前内置词表与动作库均**未单独收录（0 条目）**；在系统中使用时需通过 `equipProfiles[].kit` 自定义标签配合自定义动作接入：

| 示意图 | 扩展器械 | 常见场景 | 现状与在 openGym 中的接入方式 |
|:---:|---|---|---|
| <img src="assets/equipment/ext-swiss-bar.svg" width="72" height="72" alt="瑞士多握位杠铃" /> | 瑞士多握位杠铃（Swiss / Football Bar） | 护肩卧推、划船、锤式弯举 | 暂无内置条目；可在 `kit` 添加 `"Swiss Bar"` 或归入 `barbell` 备注 |
| <img src="assets/equipment/ext-cambered-bar.svg" width="72" height="72" alt="弧形杠" /> | 弧形深蹲/卧推杠（Cambered Bar） | 力量举大行程卧推、低重心深蹲 | 暂无内置条目；可在 `kit` 添加 `"Cambered Bar"` |
| <img src="assets/equipment/ext-tib-bar.svg" width="72" height="72" alt="胫骨前肌训练器" /> | 胫骨前肌训练器（Tib Bar） | 跑跳膝保护、胫骨前肌强化 | 暂无内置条目；可在 `kit` 添加 `"Tib Bar"` |
| <img src="assets/equipment/ext-curved-treadmill.svg" width="72" height="72" alt="无动力弧形跑步机" /> | 无动力弧形跑步机（Curved Treadmill / AirRunner） | CrossFit / HIIT 冲刺跑 | 动作库仅 `4229` 泛指 `assault run`（归 `body weight`）；建议 `kit` 标注 `"Curved Treadmill"` |
| <img src="assets/equipment/ext-versaclimber.svg" width="72" height="72" alt="立式攀爬机" /> | 立式攀爬机（VersaClimber / Jacob's Ladder） | 全身爆发有氧攀爬 | 暂无内置条目；可在 `kit` 添加 `"VersaClimber"` |
| <img src="assets/equipment/ext-ab-slings.svg" width="72" height="72" alt="悬垂举腿吊带" /> | 悬垂举腿吊带（Ab Slings） | 单杠悬垂抬腿护握减压 | 暂无内置条目；挂在 `pull-up bar` 上使用，可在 `kit` 标注 `"Ab Slings"` |
| <img src="assets/equipment/ext-viking-press.svg" width="72" height="72" alt="地雷管维京推举附件" /> | 地雷管维京推举附件（Viking Press Handle） | 站姿对握推肩、大力士模拟 | 暂无内置条目；配合 `landmine` 使用，可在 `kit` 标注 `"Viking Press"` |
| <img src="assets/equipment/ext-slam-ball.svg" width="72" height="72" alt="无弹力重力砸球" /> | 无弹力重力砸球 / 墙球（Slam Ball / Wall Ball） | 砸地爆发力、高墙抛球 | 动作库仅 `2458` 墙球（归 `medicine ball`）；建议按 `medicine ball` 或 `kit: "Slam Ball"` 记录 |
| <img src="assets/equipment/ext-agility-ladder.svg" width="72" height="72" alt="敏捷绳梯" /> | 敏捷绳梯（Agility Ladder） | 脚步协调、变向热身 | 暂无内置条目；可在 `kit` 添加 `"Agility Ladder"` |
| <img src="assets/equipment/ext-bulgarian-bag.svg" width="72" height="72" alt="保加利亚能量包" /> | 保加利亚能量包（Bulgarian Bag） | 摔跤/格斗旋转挥甩体能 | 暂无内置条目；可在 `kit` 添加 `"Bulgarian Bag"` |
| <img src="assets/equipment/ext-pilates-ring.svg" width="72" height="72" alt="普拉提魔力圈" /> | 普拉提魔力圈（Pilates Ring / Magic Circle） | 内收肌、骨盆底与上肢等长收缩 | 暂无内置条目；可在 `kit` 添加 `"Pilates Ring"` |
| <img src="assets/equipment/ext-yoga-block-wheel.svg" width="72" height="72" alt="瑜伽砖与瑜伽轮" /> | 瑜伽砖与瑜伽轮（Yoga Block & Wheel） | 胸椎开肩、瑜伽辅助与灵活性 | 暂无内置条目；可在 `kit` 添加 `"Yoga Block"` / `"Yoga Wheel"` |

> **边界说明**：护腰带、助力带、护膝、护腕、镁粉等属于**个人穿戴护具或耗材**，并非场地固定/共享器械，故不列入本器械清单。

---

## 9. 面向健身房器材导入 / 图片识别的映射建议

若需要将真实健身房的照片或器材清单映射回 openGym 现有的数据结构（不新增后端接口与字段），建议按以下优先顺序归类：

1. **基础自由重量与功能性小器械** → 直接映射至 `equipProfiles[].equipment`（第 3 节的 35 种枚举值，注意区分 `band` 与 `resistance band`、`roller` 与 `massage ball`）。
2. **大型固定插销 / 挂片器械、史密斯机、倒蹬与动力雪橇** → 映射至 `equipProfiles[].machines`（第 4 节的 27 张 `machineKind` 卡片；若照片是冷门机器如练颈机/耸肩机则归 `other`，同时按 `machineFields()` 同步对应的 `equipment` 主标签）。
3. **训练凳与单杠** → 识别是否存在平凳或可调角度斜凳以及引体向上架，映射至 `bench` / `adjustable bench` / `pull-up bar`（并同步 `S.bench` 语义）。
4. **隐含架台、龙门架特殊把手与扩展器械** → 第 7.1、7.2、7.5 节的隐含器械（如深蹲架、牧师凳、双杠、罗马椅、跳箱、MAG 把手、SSB 安全杠、大力士器材）及第 8 节的 12 种常见扩展器械，openGym 暂无原生过滤字段，建议统一写入 `equipProfiles[].kit`（最多 24 个自定义标签、每个上限 30 字符），或在传给 AI 教练的上下文中作为补充说明，避免推荐场地实际缺乏的动作。
5. **具体重量信息（杠铃空杆、杠铃片数量、哑铃重量序列、插销配重片刻度）** → 若可识别或人工补录，可直接填入 `barDefaults`、`plates`、`dumbbells`、`stackWeights`。
