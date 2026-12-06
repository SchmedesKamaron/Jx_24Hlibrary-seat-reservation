# 04 · 云函数 API

## 通用约定

- 调用方式：`wx.cloud.callFunction({ name, data })`，前端统一经 `miniprogram/utils/cloud.js` 封装。
- 成功：`{ ok: true, data: <下表返回值> }`
- 失败：`{ ok: false, code: '<错误码>', message: '<可直接展示给读者的中文提示>' }`
- 所有云函数 `cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })`，无需硬编码环境 ID。
- 管理端函数先执行 `requireAdmin(openid)`；失败返回 `NO_PERMISSION`。

## 错误码

| code | 含义 | 前端处理 |
| --- | --- | --- |
| `NOT_LOGIN` | 未取到 openid / 用户未初始化 | 重新进入小程序 |
| `NO_PERMISSION` | 非本人或非馆员 | 提示无权限 |
| `BLACKLISTED` | 处于预约限制期 | 展示限制说明 |
| `SEAT_TAKEN` / `SEAT_UNAVAILABLE` | 座位被抢占 / 不可预约 | 刷新座位图 |
| `TIME_INVALID` | 时段不合法 | 重新选择日期时段 |
| `DAILY_LIMIT` | 当日次数用尽 | 提示次日再约 |
| `CONFLICT` | 同座位时段冲突 | 重新选择 |
| `NOT_FOUND` | 记录不存在 | 刷新列表 |
| `STATUS_INVALID` | 状态机不允许该操作 | 刷新列表 |
| `CHECKIN_EXPIRED` / `SIGN_CODE_INVALID` | 签到超时 / 签到码错误 | 提示联系馆员 |
| `RULE_INVALID` | 规则参数不合法 | 展示具体字段 |
| `INTERNAL` | 云端异常 | 稍后重试 |

## 读者端函数

### `login`
- 入参：`{}` 或 `{ action: 'updateProfile', nickName: '...' }`
- 返回：`{ _id, openid, nickName, role, credit, noShowCount, totalBookings, blacklisted, shortId }`
- 副作用：首次调用创建 `users` 记录；限制期已过自动解除。

### `seat-overview`
- 入参：`{}`
- 返回：`{ areas, seats, stats, rules, notices, updatedAt }`
- `stats`：`total / free / reserved / occupied / temporary / walkIn / maintenance / freeRate / areaCount`

### `reservation-create`
- 入参：`{ seatId, date: 'YYYY-MM-DD', startMinutes: 540, endMinutes: 660 }`
- 返回：`{ reservationId, signCode, seatCode, startClock, endClock }`
- 校验链：用户资格 → 日期范围 → 开放时段 → 时长与粒度 → 每日次数 → 座位状态 → 时段冲突 → 条件占位 → 建单。

### `reservation-cancel`
- 入参：`{ reservationId }`；返回 `{ cancelled: true }`。仅 `booked` 可取消。

### `check-in`
- 入参：`{ reservationId }` **或** `{ signCode }`
- 返回：`{ seatCode, areaName, checkInAt }`
- 校验：归属、`booked` 状态、`now <= checkInDeadline`、`now <= endTs`。

### `leave-temp` / `resume-seat` / `finish-seat`
- 入参均为 `{ reservationId }`
- `leave-temp` 返回 `{ leaveDeadline, tempLeaveMinutes }`；其余返回 `{ resumed / finished: true }`

### `my-reservations`
- 入参：`{}`；返回 `{ list, rules, serverTime }`（最多 100 条，按 `createdAt` 倒序）

## 管理端函数

### `admin-seat`
| action | 入参 | 返回 |
| --- | --- | --- |
| `list` | — | `{ areas, seats }` |
| `saveArea` | `name, floor, description` | `{ _id }` |
| `saveSeat` | `_id?, code, areaId, status, power, nearWindow, quiet, note` | `{ _id, updated? }` |
| `batchCreate` | `areaId, prefix, count, startNo, power, nearWindow, quiet` | `{ created }` |
| `removeSeat` | `_id` | `{ removed: true }` |

存在进行中的预约时禁止改状态 / 删除。

### `admin-order`
| action | 入参 | 返回 |
| --- | --- | --- |
| `list` | `status: 'active'/'all'/具体状态, limit` | `{ list, serverTime }` |
| `patrol` | — | `{ tempList, pendingList, walkInList, freeList, rules, serverTime }` |
| `forceRelease` | `reservationId` | `{ released, seatCode }` |
| `manualCheckIn` | `reservationId` | `{ seatCode }` |
| `markWalkIn` / `releaseWalkIn` | `seatId` | `{ updated: true }` |

### `admin-stats`
- 入参：`{ action: 'dashboard' }`
- 返回：`{ stats, areas, daily, logs, serverTime }`

### `admin-rules`
- `get` → `{ rules }`；`save` + `{ rules: {...10 项} }` → `{ rules }`

### `admin-violation`
- `list` → `{ violations, blacklist }`
- `handle` + `violationId`（申诉通过，回退 1 次爽约、恢复 5 分信用）
- `unblock` + `openid`（提前解除限制并清零计数）
- `block` + `openid, days`（手动限制）

### `notice`
- 读者端：`list`（仅已发布，置顶优先）、`detail` + `id`
- 管理端：`adminList`、`save` + `{ _id?, title, content, type, pinned, published }`、`setPublished` + `{ _id, published }`、`remove` + `{ _id }`

## 运维函数

### `release-timer`
- 定时触发：`config.json` 中 `0 */5 * * * * *`（每 5 分钟）
- 手动触发：`{ action: 'run' }`，需馆员权限
- 返回：`{ ranAt, noShows, tempTimeouts, autoFinished, releasedSeats, blockedUsers }`

处理三类：逾期未签到 → `no_show` ＋ 违规 ＋ 自动限制；暂离超时 → `expired` ＋ 违规；使用到期 → `finished`。三类均释放座位。

### `init-database`
- 入参：`{}`；幂等
- 返回：`{ message, createdCollections, rules, areas, seats, notices }`
- 安全：若 `users` 中已存在管理员，则要求调用者为管理员。
