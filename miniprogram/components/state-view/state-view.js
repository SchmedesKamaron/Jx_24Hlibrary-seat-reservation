Component({
  properties: {
    state: { type: String, value: 'loading' }, // loading | empty | error | content
    loadingText: { type: String, value: '' },
    emptyText: { type: String, value: '' },
    errorText: { type: String, value: '' },
    actionText: { type: String, value: '' }
  },
  methods: {
    onRetry() { this.triggerEvent('retry') },
    onAction() { this.triggerEvent('action') }
  }
})
