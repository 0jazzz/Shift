export type Pinch = ['begin' | 'update' | 'end', number, number, number]

// GTK reports absolute scale, while wheel events report incremental deltas.
// Only one input stream may control a gesture.
export function createZoomGesture() {
    let pinch: { scale: number; x: number; y: number; engaged: boolean } | null = null
    let suppressUntil = 0
    let pinchTail = 0

    return {
        reset() {
            pinch = null
            suppressUntil = pinchTail = 0
        },
        pinch([phase, scale, x, y]: Pinch, now: number) {
            if (phase === 'begin') {
                pinch = { scale: 1, x, y, engaged: false }
                return
            }
            if (!pinch) return
            if (phase === 'end') {
                if (pinch.engaged) suppressUntil = pinchTail = now + 100
                pinch = null
                return
            }
            if (!Number.isFinite(scale) || scale <= 0) return
            // Ignore incidental finger separation, but allow immediate reversal.
            if (!pinch.engaged && Math.abs(scale - 1) < 0.015) return
            pinch.engaged = true
            const factor = scale / pinch.scale
            pinch.scale = scale
            return { factor, x: pinch.x, y: pinch.y }
        },
        wheel(modified: boolean, now: number) {
            if (pinch || now < pinchTail) return 'ignore'
            if (!modified) return now < suppressUntil ? 'ignore' : 'scroll'
            suppressUntil = now + 100
            return 'zoom'
        },
    }
}
