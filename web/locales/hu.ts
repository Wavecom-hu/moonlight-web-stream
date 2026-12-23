// Wavecom Play, 2026-12-21, GPL-3.0-or-later
import type { Translations } from "./en"

function duration(ms: number) {
    if (ms >= 120_000) return `${Math.ceil(ms / 60_000)} perc`
    const seconds = Math.ceil(ms / 1000)
    if (seconds < 60) return `${seconds} másodperc`
    return `${Math.floor(seconds / 60)} perc ${seconds % 60} másodperc`
}

export const playbackText = {
    time: (ms: number | null) => ms === null ? "Idő frissítése…" : `Hátralévő idő: ${duration(ms)}`,
    save: "Mentsd el a játékot!",
    left: (ms: number) => `Még ${duration(ms)} van hátra.`,
}

export const hu: Pick<Translations, "stream" | "modal" | "common"> = {
    stream: {
        missingHostOrApp: "Hiányos indítási adatok. Indítsd újra a játékot az ügyfélkapuból.",
        fullscreenUnsupported: "Nem sikerült teljes képernyőre váltani. Ablakban folytathatod a játékot.",
        fullscreenEscapeHint: "Az ablakhoz való visszatéréshez tartsd lenyomva az Esc billentyűt.",
        pointerLockUnsupported: "Az egérzár nem érhető el.",
        connecting: "Kapcsolódás…",
        showLogs: "Napló megjelenítése",
        hideLogs: "Napló elrejtése",
        close: "Bezárás",
        autoFullscreenPrompt: "Teljes képernyőre váltasz?",
        connectionComplete: "Sikerült kapcsolódni.",
        serverMessage: () => "Megszakadt a kapcsolat. Indítsd újra a játékot az ügyfélkapuból.",
        sendKeycode: "Billentyűkód küldése",
        lockMouse: "Egér zárolása",
        keyboard: "Billentyűzet",
        hideKeyboard: "Billentyűzet elrejtése",
        fullscreen: "Teljes képernyő",
        stats: "Statisztika",
        exit: "Kilépés",
        mouseMode: "Egérmód",
        touchMode: "Érintési mód",
        relative: "Relatív",
        follow: "Követés",
        pointAndDrag: "Kijelölés és húzás",
        touch: "Érintés",
        localCursor: "Helyi mutató",
        selectKeycode: "Billentyűkód kiválasztása",
        rootNotFound: "A lejátszó nem tölthető be.",
    },
    modal: {
        ok: "Rendben",
        cancel: "Mégse",
        login: "Bejelentkezés",
        username: "Felhasználónév",
        password: "Jelszó",
        passwordAsFile: "Jelszó fájlból",
    },
    common: {
        openFile: "Fájl megnyitása",
        notSelected: "(Nincs kiválasztva)",
        missingContextMenu: "A helyi menü nem érhető el.",
        missingModalParent: "A párbeszédablak nem nyitható meg.",
        missingModalOverlay: "A párbeszédablak háttere nem érhető el.",
        missingSidebar: "Az oldalsáv nem érhető el.",
    },
}
