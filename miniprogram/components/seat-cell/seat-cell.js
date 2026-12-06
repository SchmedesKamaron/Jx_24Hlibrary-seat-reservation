const { SEAT_META } = require('../../utils/constants')
Component({
  properties: {
    seat: { type: Object, value: {} }
  },
  data: { meta: {} },
  observers: {
    'seat.status': function (status) {
      this.setData({ meta: SEAT_META[status] || { text: '未知', tag: 'tag-plain', color: '#9AA5B1' } })
    }
  },
  lifetimes: {
    attached() {
      const status = this.data.seat && this.data.seat.status
      this.setData({ meta: SEAT_META[status] || { text: '未知', tag: 'tag-plain', color: '#9AA5B1' } })
    }
  },
  methods: {
    onTap() { this.triggerEvent('seattap', { seat: this.data.seat }) }
  }
})
