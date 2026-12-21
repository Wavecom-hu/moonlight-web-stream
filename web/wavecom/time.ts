// Wavecom Play, 2026-12-21, GPL-3.0-or-later
const maxMinutes = 365 * 24 * 60

type Playback = {
    seq: number
    until: number
    remainingMs: number
    received: number
    schedule?: ReadonlySet<number>
    last?: number
    shown: ReadonlySet<number>
    notice?: { thresholds: number[], received: number }
}

function exact(data: object, ...fields: string[]) {
    return Reflect.ownKeys(data).length === fields.length &&
        fields.every(field => Object.prototype.hasOwnProperty.call(data, field))
}

function positive(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0
}

function validThresholds(values: unknown): values is number[] {
    if (!Array.isArray(values) || values.length > maxMinutes ||
        Reflect.ownKeys(values).length !== values.length + 1) return false
    let previous = maxMinutes + 1
    for (const value of values) {
        if (!positive(value) || value >= previous) return false
        previous = value
    }
    return true
}

export function remaining(sample: Playback, now: number) {
    return Math.max(0, sample.remainingMs - (now - sample.received))
}

function finalNotice({ notice, last }: Playback) {
    // Mindkét lista csökkenő, a jelzés az ütemezés nem üres részhalmaza.
    return !!notice && notice.thresholds[notice.thresholds.length - 1] === last
}

export function receivePlayback(current: Playback | undefined, data: unknown, now: number): Playback | undefined {
    if (!data || typeof data !== "object" || Array.isArray(data)) return current
    const { type, seq, until, remainingMs, thresholds } = data as Record<string, unknown>
    if (!positive(until)) return current

    if (type === "playback_time") {
        if (!exact(data, "type", "seq", "until", "remainingMs") ||
            !positive(seq) || seq <= (current?.seq ?? 0) ||
            typeof remainingMs !== "number" || !Number.isSafeInteger(remainingMs) || remainingMs < 0) return current

        if (current?.until !== until) {
            return { seq, until, remainingMs, received: now, shown: new Set<number>() }
        }
        return { ...current, seq, received: now, remainingMs: Math.min(remainingMs, remaining(current, now)) }
    }

    if (!current || until !== current.until || !exact(data, "type", "until", "thresholds") ||
        !validThresholds(thresholds)) return current

    if (type === "save_schedule") {
        const schedule = new Set(thresholds)
        const active = current.notice && playbackView(current, now).saving
            ? current.notice.thresholds.filter(n => schedule.has(n)) : []
        const notice = current.notice && active.length
            ? { thresholds: active, received: current.notice.received } : undefined
        return { ...current, schedule, last: thresholds[thresholds.length - 1], notice }
    }

    const { schedule, shown, last } = current
    if (type !== "save_notice" || !schedule || last === undefined || !thresholds.length ||
        thresholds.some(n => !schedule.has(n)) || thresholds.every(n => shown.has(n))) return current

    // A küszöböket a szülő időzíti. A keret csak a jelzés láthatóságát kezeli.
    const delivered = new Set(shown)
    for (const n of thresholds) delivered.add(n)
    // A még látható jelzés küszöbei megmaradnak, így ütemezésváltáskor sem tűnik el idő előtt.
    const visible = playbackView(current, now).saving ? current.notice?.thresholds ?? [] : []
    const merged = [...new Set([...visible, ...thresholds])].sort((a, b) => b - a)
    return { ...current, shown: delivered, notice: { thresholds: merged, received: now } }
}

export function playbackView(sample: Playback | undefined, now: number) {
    if (!sample) return { remainingMs: null, saving: false }
    const remainingMs = remaining(sample, now)
    const saving = remainingMs > 0 && !!sample.notice &&
        (finalNotice(sample) || now - sample.notice.received < 12_000)
    return { remainingMs, saving }
}

export function watchPlaybackTime(render: (view: ReturnType<typeof playbackView>) => void) {
    if (!window.parent || window.parent === window) return

    let sample: Playback | undefined
    function refresh() {
        render(playbackView(sample, performance.now()))
    }
    function onMessage(event: MessageEvent<unknown>) {
        if (event.source !== window.parent || event.origin !== location.origin) return
        const next = receivePlayback(sample, event.data, performance.now())
        if (next === sample) return
        sample = next
        refresh()
    }

    window.addEventListener("message", onMessage)
    document.addEventListener("visibilitychange", refresh)
    const tick = window.setInterval(refresh, 1000)
    refresh()
    window.parent.postMessage({ type: "player_ready" }, location.origin)

    return () => {
        window.removeEventListener("message", onMessage)
        document.removeEventListener("visibilitychange", refresh)
        window.clearInterval(tick)
        sample = undefined
        refresh()
    }
}
