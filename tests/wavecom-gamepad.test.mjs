import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

// The W3C standard layout starts with the bottom, right, left and top buttons.
test("face buttons keep their position", () => {
    const source = readFileSync(new URL("../web/stream/gamepad.ts", import.meta.url), "utf8")
    const list = source.match(/STANDARD_BUTTONS[^=]*= \[([\s\S]*?)\n\]/)[1]
    const names = [...list.matchAll(/^\s*"(\w+)"/gm)].map(match => match[1])
    assert.deepEqual(names.slice(0, 6), ["a", "b", "x", "y", "lb", "rb"])
})
