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
- 返回：`{ floors, areas, seats, stats, rules, notices, pagination, updatedAt }`；服务端分页读取全量座位，统计不受单次查询上限影响。
- `floors`：`{ _id, name, sort, roomCount, seatCount }`；`areas` 含 `floorId` / `floorName`，读者端按楼层 → 自习室分组展示。
- `stats`：`total / free / reserved / occupied / temporary / walkIn / maintenance / freeRate / areaCount / floorCount`

### `reservation-create`
- 入参：`{ seatId, date: 'YYYY-MM-DD', startMinutes: 540, endMinutes: 660, requestId? }`
- 返回：`{ reservationId, signCode, seatCode, startClock, endClock, idempotent? }`
- 校验链：用户资格 → 真实日期与整数时段 → 日期范围 → 开放时段 → 时长与粒度 → 历史冲突检查 → 事务内每日计数、槽位锁、预约与用户统计。`requestId` 可选，用于重复提交幂等。
- 每日次数按预约创建日期（UTC+8）统计，取消仍计入；无计数器时先统计当天历史预约，再以历史数量 + 1 初始化。
- 槽位锁通过 `add()` 自定义 `_id` 创建，重复写入返回 `CONFLICT`；`set()` 不用于唯一性约束。事务失败整体回滚。

### `reservation-cancel`
- 入参：`{ reservationId }`；返回 `{ cancelled: true }`。仅 `booked` 可取消。

### `check-in`
- 入参：`{ reservationId }` **或** `{ signCode }`
- 返回：`{ seatCode, areaName, checkInAt }`
- 校验：归属、`booked` 状态、`now <= checkInDeadline`、`now <= endTs`；事务内复核预约与座位归属。
- 座位仅允许 `reserved + currentReservationId 匹配` 或 `free + 无绑定预约` 进入 `occupied`；维修、现场占用、暂离、其他预约绑定均返回 `SEAT_UNAVAILABLE`。

### `leave-temp` / `resume-seat` / `finish-seat`
- 入参均为 `{ reservationId }`
- `leave-temp` 返回 `{ leaveDeadline, tempLeaveMinutes }`；其余返回 `{ resumed / finished: true }`

### `my-reservations`
- 入参：`{ page?, pageSize? }`；返回 `{ list, rules, pagination, serverTime }`。默认 `page=1`、`pageSize=100`，`pageSize` 最大 100，按 `createdAt` 倒序。

## 管理端函数

### `admin-space`
楼层 / 自习室 / 座位数配置管理，需管理员权限。

| action | 入参 | 返回 |
| --- | --- | --- |
| `list` | — | `{ floors, rooms, unassigned, seats }`（含 roomCount / seatCount / actualCount / needSync 统计） |
| `saveFloor` | `_id?, name, sort?` | `{ _id }` |
| `removeFloor` | `_id` | `{ removed: true }`（楼层下有自习室时拒绝） |
| `saveRoom` | `_id?, name, floorId, prefix, seatCount, description?, power?, nearWindow?, quiet?` | `{ _id, sync }`（保存后自动同步座位） |
| `syncSeats` | `_id` | `{ sync }`（按配置补齐 / 清理座位） |
| `removeRoom` | `_id` | `{ removed, seatsRemoved }` |

`sync` 返回 `{ created, removed, keptDueToReservation, conflicts, target }`。减少座位数时仅删除无进行中预约的座位；有预约的座位保留。全馆座位编号唯一，编号冲突会跳过并在 `conflicts` 中提示。旧版未配置前缀且有座位时禁止直接同步，需先编辑填写前缀与座位数。

### `admin-seat`
| action | 入参 | 返回 |
| --- | --- | --- |
| `list` | — | `{ floors, areas, seats }` |
| `saveArea` | `name, floor?, floorId?, prefix?, description` | `{ _id }` |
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
| `manualCheckIn` | `reservationId, reason?, requestId?` | `{ seatCode }`；事务内复核管理员角色，并使用与普通签到相同的座位状态校验，操作写入审计日志 |
| `markWalkIn` / `releaseWalkIn` | `seatId` | `{ updated: true }` |

### `admin-stats`
- 入参：`{ action: 'dashboard' }`
- 返回：`{ stats, areas, daily, logs, serverTime }`

### `admin-rules`
- `get` → `{ rules }`；`save` + `{ rules: {...10 项} }` → `{ rules }`

### `admin-violation`
- `list` → `{ violations, blacklist }`
- `handle` + `violationId`（申诉通过，按违规记录中的 `creditDelta` / `noShowDelta` 精确回退，重复处理幂等）
- `unblock` + `openid`（仅 `super_admin`，解除限制但不清零信用与爽约计数）
- `block` + `openid, days, reason?`（仅 `super_admin`，天数 1—365）

### `notice`
- 读者端：`list`（仅已发布，置顶优先）、`detail` + `id`
- 管理端：`adminList`、`save` + `{ _id?, title, content, type, pinned, published }`、`setPublished` + `{ _id, published }`、`remove` + `{ _id }`

## 运维函数

### `release-timer`
- 定时触发：`config.json` 中 `0 */5 * * * * *`（每 5 分钟）
- 手动触发：`{ action: 'run' }`，需馆员权限
- 返回：`{ ranAt, noShows, tempTimeouts, autoFinished, releasedSeats, blockedUsers, skipped, failed, errors }`

处理四类：逾期未签到 → `no_show` ＋ 违规 ＋ 自动限制；暂离超时且预约未结束 → `expired` ＋ 违规；使用到期 → `finished`；暂离跨过预约结束时间 → `finished`。每类按 `_id` 游标分页，单条失败不终止整批，重复执行通过条件更新与确定性违规 ID 保证幂等。

### `init-database`
- 入参：`{}`；幂等
- 返回：`{ message, createdCollections, rules, areas, seats, notices }`
- 安全：若 `users` 中已存在管理员，则要求调用者为管理员。
