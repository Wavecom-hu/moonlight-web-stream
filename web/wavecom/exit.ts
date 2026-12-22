// Wavecom Play, GPL-3.0-or-later
export type ExitReason = "user" | "unload" | "stream_ended" | "stream_error" | "fatal"
    | "rtc_failed" | "rtc_closed" | "ice_failed" | "expired"

export function exitReason(reason: ExitReason, state: RTCPeerConnectionState): ExitReason {
    if (reason === "fatal") {
        if (state === "failed") return "rtc_failed"
        if (state === "closed") return "rtc_closed"
    }
    return reason
}

export function isExpiry(win: Window, event: MessageEvent): boolean {
    const data = event.data
    if (win.parent === win || event.source !== win.parent || event.origin !== win.location.origin ||
        !data || typeof data !== "object" || Array.isArray(data)) return false
    const keys = Object.keys(data)
    return keys.length === 1 && keys[0] === "type" && data.type === "playback_expired"
}
