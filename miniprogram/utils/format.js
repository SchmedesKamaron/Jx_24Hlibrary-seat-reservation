function pad(n) { return n < 10 ? '0' + n : '' + n }

function formatDate(ts) {
  const d = ts instanceof Date ? ts : new Date(ts)
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
}

function formatTime(ts) {
  const d = ts instanceof Date ? ts : new Date(ts)
  return formatDate(d) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

function formatClock(ts) {
  const d = ts instanceof Date ? ts : new Date(ts)
  return pad(d.getHours()) + ':' + pad(d.getMinutes())
}

function weekday(dateStr) {
  const names = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  const d = new Date(dateStr.replace(/-/g, '/'))
  return names[d.getDay()] || ''
}

function minutesToClock(mins) {
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return pad(h) + ':' + pad(m)
}

function clockToMinutes(clock) {
  const parts = String(clock).split(':')
  return Number(parts[0]) * 60 + Number(parts[1])
}

// 生成可预约日期：今天起 maxAdvanceDays 天（含今天）
function buildDates(maxAdvanceDays) {
  const out = []
  const base = new Date()
  base.setHours(0, 0, 0, 0)
  for (let i = 0; i <= maxAdvanceDays; i++) {
    const d = new Date(base.getTime() + i * 86400000)
    const value = formatDate(d)
    out.push({ value, label: (i === 0 ? '今天' : i === 1 ? '明天' : pad(d.getMonth() + 1) + '/' + pad(d.getDate())), week: weekday(value) })
  }
  return out
}

// 生成时段：按 slotMinutes 切分 [openHour, closeHour]，跨零点按 24:00 处理
function buildSlots(openMinutes, closeMinutes, slotMinutes) {
  const out = []
  for (let t = openMinutes; t + slotMinutes <= closeMinutes; t += slotMinutes) {
    out.push({
      start: minutesToClock(t),
      end: minutesToClock(t + slotMinutes),
      startMinutes: t,
      endMinutes: t + slotMinutes
    })
  }
  return out
}

function durationText(minutes) {
  if (minutes < 60) return minutes + ' 分钟'
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m ? h + ' 小时 ' + m + ' 分' : h + ' 小时'
}

function countdownText(deadline) {
  const left = Math.max(0, Math.floor((deadline - Date.now()) / 60000))
  if (left <= 0) return '已超时'
  return left >= 60 ? Math.floor(left / 60) + ' 小时 ' + (left % 60) + ' 分' : left + ' 分钟'
}

module.exports = {
  pad, formatDate, formatTime, formatClock, weekday,
  minutesToClock, clockToMinutes, buildDates, buildSlots,
  durationText, countdownText
}
