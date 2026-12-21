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
    // Küszöb és az átvétel monoton ideje.
    notice?: ReadonlyMap<number, number>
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

// Az utolsó küszöb jelzése a végéig marad, a többi a saját átvételétől 12 másodpercig.
function visibleNotice({ notice, last }: Playback, now: number) {
    return new Map([...notice ?? []].filter(([n, received]) => n === last || now - received < 12_000))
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
        const notice = new Map([...visibleNotice(current, now)].filter(([n]) => schedule.has(n)))
        return { ...current, schedule, last: thresholds[thresholds.length - 1], notice }
    }

    const { schedule, shown, last } = current
    if (type !== "save_notice" || !schedule || last === undefined || !thresholds.length ||
        thresholds.some(n => !schedule.has(n)) || thresholds.every(n => shown.has(n))) return current

    // A küszöböket a szülő időzíti. A keret csak a jelzés láthatóságát kezeli.
    const notice = visibleNotice(current, now)
    for (const n of thresholds) if (!shown.has(n)) notice.set(n, now)
    return { ...current, shown: new Set([...shown, ...thresholds]), notice }
}

export function playbackView(sample: Playback | undefined, now: number) {
    if (!sample) return { remainingMs: null, saving: false }
    const remainingMs = remaining(sample, now)
    const saving = remainingMs > 0 && visibleNotice(sample, now).size > 0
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
