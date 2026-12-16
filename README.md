# 江西电力职业技术学院图书馆座位实时查询与线上预约小程序

[mail me](mailto:zoexiong@fantastic-studio.top?subject=【Github】江西电力职业技术学院图书馆%2024%20小时座位实时查询与线上预约小程序)


> 一个可直接导入微信开发者工具、可直接推送到 GitHub 的**完整源码工程**：微信原生小程序（读者端 ＋ 馆员管理端）＋ 微信云开发后端（18 个云函数、11 个数据集合、定时清理任务）。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Validate](https://github.com/SchmedesKamaron/Jx_24Hlibrary-seat-reservation/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/SchmedesKamaron/Jx_24Hlibrary-seat-reservation/actions/workflows/ci.yml)



---

## 一、项目定位与设计目标

本项目面向江西电力职业技术学院图书馆阅览空间，构建集**座位实时查询、线上预约、到馆签到与馆员管理**于一体的微信小程序，是对既有现场管理制度的**数字化补充原型**。

| 设计目标 | 本项目的对应实现 |
| --- | --- |
| 一、依托官方公众号开发轻量化小程序，数字化展示座位资源，实时推送空闲 / 占用状态；与号牌取座、暂离登记、50 分钟座位保留制度衔接 | 读者端首页实时座位总览（6 种状态、分区域座位图、60 秒自动刷新）；管理端「现场号牌取座登记」与「暂离保留 50 分钟」规则配置；现场取号席位独立标注，不被线上预约占用 |
| 二、增设线上预约管理，构建「预约申请 → 到馆签到 → 主动取消 → 逾期自动释放」业务闭环，配套预约时限与爽约约束 | `reservation-create` / `check-in` / `reservation-cancel` / `release-timer` 云函数构成完整闭环；签到宽限、单次时长、每日次数、累计爽约自动限制均可配置 |
| 三、坚持普惠便民，线上预约为**可选增值服务**，保留现场号牌取座直接就座 | 现场取号通道完整保留并在管理端可登记 / 清座；读者端固定展示便民说明；线上预约不占用全部席位（示例数据中 C 区为现场取号为主） |

> **项目性质说明**：本项目**并非代表学校或图书馆开发的官方小程序**，而是作者个人独立开发的图书馆座位预约系统原型。作者希望借此原型向图书馆展示方案、提出试点建议，争取馆方认可并推动试点与推广。

> **免责声明**：本项目是为江西电力职业技术学院图书馆设计的**开源技术原型**，并非馆方或任何机构的官方产品，未与任何馆方系统对接。如需用于生产，请自行完成等保、隐私合规、微信平台类目审核与馆方授权。

---

## 二、功能板块

### 读者端（4 个 tabBar ＋ 3 个功能页）

| 板块 | 页面 | 主要能力 |
| --- | --- | --- |
| 实时座位 | `pages/index` | 全馆 / 分区统计、空闲率、6 状态座位图、图例、60 秒轮询、置顶公告、快捷入口 |
| 座位预约 | `pages/booking` | 席位属性展示、日期 / 开始时间 / 时长选择、时段合法性校验、规则告知、提交预约并生成 6 位签到码 |
| 我的预约 | `pages/orders` | 进行中 / 历史分栏、签到与暂离倒计时、签到、暂离登记、返回座位、结束使用、主动取消 |
| 到馆签到 | `pages/checkin` | 凭预约一键签到、签到码输入、扫码录入、宽限期提示 |
| 公告与指南 | `pages/notices` `pages/notice-detail` | 已发布公告列表、到馆指南全文 |
| 个人中心 | `pages/profile` | 微信身份、角色标签、累计预约 / 爽约 / 信用分、昵称设置、管理端入口（仅馆员可见） |

### 管理者端（8 个板块，需 `admin` / `super_admin` 角色）

| 板块 | 页面 | 主要能力 |
| --- | --- | --- |
| 数据看板 | `pages/admin` | 实时座位态势、今日预约 / 签到 / 爽约率、分区占用条、近 7 日预约量、最近操作日志、手动触发逾期清理 |
| 楼层与自习室 | `pages/admin-space` | 楼层 CRUD、自习室 CRUD、按座位数自动生成 / 同步座位（有预约的座位保留）、读者端按楼层 → 自习室展示 |
| 座位管理 | `pages/admin-seats` | 分区创建、席位 CRUD、批量生成席位、状态切换（空闲 / 维护 / 现场取号）、删除保护 |
| 预约订单 | `pages/admin-orders` | 按状态筛选全量订单、协助签到、强制释放 |
| 暂离巡查 | `pages/admin-patrol` | 暂离倒计时清单、待签到 / 逾期清单、现场号牌取座登记与清座、一键清理 |
| 违规处理 | `pages/admin-violations` | 违规记录、申诉通过、预约限制名单、提前解除限制 |
| 规则配置 | `pages/admin-rules` | 10 项业务规则在线配置、恢复推荐默认值（含 50 分钟暂离） |
| 公告发布 | `pages/admin-notices` | 公告 / 指南新建编辑、置顶、发布 / 下线、删除 |

---

## 三、技术架构

```mermaid
graph TB
  subgraph 微信客户端
    U[读者端 4 tabBar + 3 功能页]
    A[管理者端 7 板块]
  end
  subgraph 微信云开发 CloudBase
    F1[读者端云函数 9 个]
    F2[管理端云函数 6 个]
    T[release-timer 定时清理<br/>每 5 分钟]
    I[init-database 初始化]
    DB[(云数据库 10 集合)]
  end
  U -->|wx.cloud.callFunction| F1
  A -->|wx.cloud.callFunction + 角色校验| F2
  F1 --> DB
  F2 --> DB
  T --> DB
  I --> DB
  F1 -.统一响应 ok/data/code.-> U
  F2 -.统一响应.-> A
```

**技术选型**

| 层次 | 方案 | 理由 |
| --- | --- | --- |
| 前端 | 微信原生小程序（WXML / WXSS / JS，无框架、无 npm 前端依赖） | 与官方开发框架一致，零构建、导入即用；避免编译型框架带来的二次依赖 |
| 后端 | 微信云开发 `wx-server-sdk` 云函数 + 云数据库 | 无需自购服务器；源码完全自包含，任何人 clone 后绑定自己的云环境即可运行 |
| 云环境 ID | `wx.cloud.DYNAMIC_CURRENT_ENV` | 源码中**不硬编码任何环境 ID / 密钥**，便于开源分发 |
| 身份 | `cloud.getWXContext().OPENID` | 无需维护账号密码；数据按 openid 隔离 |
| 并发控制 | 事务内 `add()` 自定义 `_id` 建立槽位锁与每日计数器，条件更新座位状态，失败整体回滚 | `set()` 会被覆盖，因此不用作唯一性锁；重复 `_id` 写入返回冲突 |
| 定时清理 | 云函数定时触发器（7 位 cron） | 逾期未签到、暂离超时、使用到期自动释放 |

### 预约并发控制

1. 槽位 ID 为 `slot_` 开头的 SHA-1 确定性标识，由座位、目标日期和槽位分钟组成。
2. 事务内使用 `add({ data: { _id, ... } })` 创建锁；CloudBase 对重复 `_id` 返回 `DATABASE_DUPLICATE_WRITE`，不会覆盖已有锁。
3. 每日计数器同样使用 `add()` 创建，按预约创建日期统计；无计数器时先统计当天历史预约，并以 `历史数量 + 1` 初始化。
4. 槽位锁、计数器、预约记录和用户统计在同一事务中提交；任意一步失败都会回滚，取消 / 结束 / 定时释放再删除对应槽位锁。
5. 座位物理状态仅在预约当前或即将开始时更新，并使用 `status + currentReservationId` 条件更新，避免覆盖维修、现场占用或其他预约。

> Mock 测试验证业务逻辑，但不能证明真实数据库的并发行为。上线前必须在独立 CloudBase 环境执行 `npm run test:integration`，具体见部署指南。

---

## 四、目录结构

```
library-seat-reservation/
├── miniprogram/                 # 小程序源码（project.config.json 的 miniprogramRoot）
│   ├── app.js / app.json / app.wxss / sitemap.json
│   ├── pages/                   # 14 个页面，每个含 .js/.json/.wxml/.wxss
│   │   ├── index/ booking/ orders/ profile/          # 读者端 tabBar
│   │   ├── checkin/ notices/ notice-detail/          # 读者端功能页
│   │   └── admin*/                                   # 管理者端 7 页
│   ├── components/              # stat-card / seat-cell / state-view
│   ├── utils/                   # cloud / auth / constants / format
│   └── images/                  # 8 个 tabBar 图标（源码附带 PNG 生成脚本）
├── cloudfunctions/              # 18 个云函数，每个含 index.js + package.json
│   ├── login/ seat-overview/ my-reservations/
│   ├── reservation-create/ reservation-cancel/
│   ├── check-in/ leave-temp/ resume-seat/ finish-seat/
│   ├── admin-space/             # 楼层 / 自习室 / 座位数配置管理
│   ├── admin-seat/ admin-order/ admin-stats/
│   ├── admin-rules/ admin-violation/ notice/
│   ├── release-timer/           # 含 config.json 定时触发器
│   └── init-database/           # 幂等初始化
├── docs/                        # 文档板块（8 篇）
├── scripts/
│   ├── validate.js              # 工程静态自检（无需安装依赖）
│   └── generate-tab-icons.py    # 复现 tabBar 图标
├── tests/
│   ├── reservation.test.js      # 业务逻辑与模拟并发测试
│   ├── admin-space.test.js      # 楼层 / 自习室 / 座位同步测试
│   ├── helpers/mock-cloud.js    # 模拟 CloudBase 语义
│   └── integration/             # 真实 CloudBase 集成测试（需独立环境）
├── .github/                     # Issue / PR 模板 + CI
├── project.config.json          # 微信开发者工具工程配置
├── README.md / LICENSE / CHANGELOG.md / CONTRIBUTING.md
└── .gitignore
```

完整文件清单与字段说明见 [docs/02-系统架构.md](docs/02-系统架构.md)、[docs/03-数据库设计.md](docs/03-数据库设计.md)。

---

## 五、快速开始

### 5.1 环境要求

- 微信开发者工具（稳定版，基础库 ≥ 2.17.1，建议 3.x；昵称设置使用 `wx.showModal` 的 `editable` 能力）
- 一个已注册的小程序 AppID（用于开通云开发；`touristappid` 无法使用云开发）
- Node.js ≥ 18（仅用于运行本地自检脚本与 CI，小程序本身不需要 Node）
- Git（用于推送 GitHub）

### 5.2 五步跑起来

1. **解压源码**，用微信开发者工具「导入项目」，选择本目录（根目录即含 `project.config.json` 的目录）。
2. **填写 AppID**：编辑 `project.config.json` 的 `appid`，替换 `touristappid`。
3. **开通云开发**：开发者工具顶部「云开发」→ 开通 → 创建环境。`app.js` 使用 `DYNAMIC_CURRENT_ENV`，会自动绑定当前环境，无需改代码。
4. **部署云函数**：在 `cloudfunctions/` 下**逐个**右键 →「上传并部署：云端安装依赖」。共 18 个；`release-timer` 上传后会在云端按 `config.json` 注册每 5 分钟的定时触发器。
5. **初始化数据**：在云开发控制台调用 `init-database` 云函数（幂等），将创建 11 个集合、默认规则、2 个示例楼层、3 个示例自习室、30 个示例席位与 2 篇公告。然后编译预览即可。

> 详细步骤、管理员配置、常见错误码见 [docs/05-部署指南.md](docs/05-部署指南.md)。

### 5.3 设置第一个管理员

`init-database` 不会创建任何账号。读者首次打开小程序后，`login` 云函数会在 `users` 集合写入自己的记录。在云开发控制台 → 数据库 → `users` 集合，把该记录的 `role` 从 `reader` 改为 `super_admin`（或 `admin`），重新进入小程序，「我的」页即出现「馆员工作台」入口。

---

## 六、业务规则（默认值，管理端可逐项单独修改）

以下参数均为**默认值**，可在管理员后台「规则配置」页逐项单独修改，保存后立即生效；修改只影响后续操作，已有预约沿用创建时的规则快照。

| 规则 | 默认值 | 说明 |
| --- | --- | --- |
| 可提前预约天数 | 2 天 | 包含今天 |
| 时段粒度 | 30 分钟 | 开始时间按此切分 |
| 单次最长时长 | 240 分钟 | 4 小时 |
| 开放时间 | 00:00 — 24:00 | 24 小时空间 |
| 每人每日预约限额 | 2 次 | 按预约创建日期（UTC+8）统计，取消的预约仍计入当日次数 |
| 签到宽限 | 15 分钟 | 逾期未签到自动释放并记爽约 |
| **暂离座位保留** | **50 分钟** | 与馆内现行制度一致 |
| 触发限制的累计爽约 | 3 次 | 达到后自动限制 |
| 限制天数 | 7 天 | 管理端可提前解除 |

规则文档与状态机见 [docs/06-业务规则.md](docs/06-业务规则.md)。

---

## 七、云函数 API 一览

所有云函数统一返回 `{ ok: true, data }` 或 `{ ok: false, code, message }`；管理端函数强制校验 `users.role`。

| 云函数 | 作用 | 权限 |
| --- | --- | --- |
| `login` | 获取 openid、初始化 / 更新用户、设置昵称 | 全体 |
| `seat-overview` | 区域 + 席位 + 统计 + 规则 + 置顶公告 | 全体 |
| `reservation-create` | 资格 / 时段 / 冲突校验，原子占位并生成签到码 | 登录读者 |
| `reservation-cancel` | 主动取消并释放座位 | 本人 |
| `check-in` | 凭预约编号或签到码签到 | 本人 |
| `leave-temp` / `resume-seat` / `finish-seat` | 暂离登记 / 返回 / 结束使用 | 本人 |
| `my-reservations` | 我的预约列表 + 规则 + 服务器时间 | 本人 |
| `admin-space` | 楼层 / 自习室 CRUD、按座位数自动生成 / 同步 / 清理座位 | 馆员 |
| `admin-seat` | 分区 / 席位增删改查、批量生成 | 馆员 |
| `admin-order` | 订单筛选、巡查清单、协助签到、强制释放、现场取号 | 馆员 |
| `admin-stats` | 看板统计、近 7 日趋势、操作日志 | 馆员 |
| `admin-rules` | 规则读写与合法性校验 | 馆员 |
| `admin-violation` | 违规、申诉、黑名单 | 馆员 |
| `notice` | 公告读写（读者端只读已发布） | 全体 / 馆员 |
| `release-timer` | 定时 / 手动清理逾期、暂离超时、到期预约 | 定时触发 / 馆员 |
| `init-database` | 幂等建集合与种子数据 | 首次或馆员 |

入参、出参与错误码详见 [docs/04-云函数API.md](docs/04-云函数API.md)。

---

## 八、上传到 GitHub

源码已按开源仓库结构组织，解压后即为仓库根目录。

```bash
cd library-seat-reservation
git init
git add .
git commit -m "feat: initial release - library seat reservation mini program"
git remote add origin https://github.com/<你的用户名>/library-seat-reservation.git
git branch -M main
git push -u origin main
```

**本机网络诊断结论（2026-12-06，GitHub 加速器 check 只读实测）**

| 项目 | 结果 | 影响 |
| --- | --- | --- |
| `github.com` / `api.github.com` / `codeload.github.com` | 直连正常 | HTTPS 推送与仓库创建可用 |
| SSH 22 端口、`ssh.github.com:443` | 均不通 | **请勿使用 `git@github.com:` 形式**，改用 HTTPS + Personal Access Token |
| `raw.githubusercontent.com` / `gist.github.com` | 直连失败，候选 IP 全灭，hosts 无法修复 | 不影响 push；如需拉取 raw 资源，可用镜像前缀 `https://gh-proxy.com/https://raw.githubusercontent.com/...` |
| Agent 沙箱代理 | `github.com` 可通 | 命令行保持默认环境即可 |

> 若需生成 Token：GitHub → Settings → Developer settings → Personal access tokens → 勾选 `repo` 权限；推送时以 Token 替代密码。详见 [docs/09-GitHub上传与网络.md](docs/09-GitHub上传与网络.md)。

---

## 九、自检与 CI

```bash
npm ci
npm run check
```

脚本检查：JSON 严格性、`app.json.pages` 四件套完整性、`tabBar` 图标真实存在、组件引用可解析、18 个云函数的 `index.js` / `package.json` / `exports.main` / `DYNAMIC_CURRENT_ENV`、必需交付物齐全，并运行 37 项业务自动化测试。GitHub Actions（`.github/workflows/ci.yml`）在 push 与 PR 时自动执行静态检查、语法检查和测试，并上传 TAP 测试结果。

真实 CloudBase 集成测试默认不在 CI 中运行，避免访问生产数据：

```bash
npm run test:integration
```

运行前须设置 `CLOUDBASE_ENV_ID`、`CLOUDBASE_SECRET_ID`、`CLOUDBASE_SECRET_KEY` 和 `I_UNDERSTAND_TEST_ENV=1`。脚本会拒绝非空测试环境，覆盖同座位并发、不同座位并发、请求幂等、事务回滚、预约 / 取消竞争和维修状态签到。

---

## 十、已知限制

- 本项目为**原型实现**：席位占用依赖线上预约与馆员登记，未接入座位传感器 / 闸机 / 摄像头等物联网设备，线上状态与现场实际情况需人工核对（线上功能定位为现场管理制度的「数字化补充」）。
- 云数据库使用默认权限，生产部署前应在云开发控制台按 [docs/05-部署指南.md](docs/05-部署指南.md) 收紧集合权限，避免客户端绕过云函数直接读写。
- `init-database` 与 `release-timer` 在首次部署阶段不强制管理员校验（定时触发无 openid）；正式上线前应结合云函数权限策略复核。
- 未接入微信订阅消息、公众号跳转、统一身份认证与等保合规改造，这些属于生产化范围。

---

## 十一、贡献与许可

- 贡献流程见 [CONTRIBUTING.md](CONTRIBUTING.md)，Issue / PR 模板位于 `.github/`，项目板块与标签约定见 [docs/08-项目板块与协作.md](docs/08-项目板块与协作.md)。
- 代码采用 [MIT License](LICENSE)，可自由使用、修改与再分发；请保留版权声明。
- 变更记录见 [CHANGELOG.md](CHANGELOG.md)。
