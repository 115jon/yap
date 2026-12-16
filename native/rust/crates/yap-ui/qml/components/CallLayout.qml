import QtQml

// The call view's layout logic, kept free of the view so a harness can
// run it: which tiles show (the More menu's "Show people without video"
// and "Show my own tile"), where a mosaic puts them, and whom Speaker
// puts on stage. A row is a VoiceTileModel row's
// { tileId, kind, me, video, videoKey, speaking }.
QtObject {
    // Speaker: a stage that stays this long once someone takes it, and how
    // long a new voice must last before it takes the stage from someone
    // quiet (a cough, a laugh does not); talking over the one on stage
    // takes it after `hold`. Pauses between words shorter than `gap` do
    // not end a voice.
    readonly property int hold: 1500
    readonly property int blip: 500
    readonly property int gap: 400

    // Screen shares always count as video.
    function hasVideo(row) {
        return row.kind === "screen" || (row.video === true && (row.videoKey ?? "").length > 0)
    }

    // The tiles shown, in model order: our own person tile only while
    // `showOwn` (our share stays: it is a share, not us); with `showAudio`
    // off, only the tiles with video, while any of the rest has video
    // (nobody: everyone stays). Never nothing: a call whose every tile is
    // filtered out shows them all. `anyVideo` is about the rest.
    function visibleTiles(rows, showAudio, showOwn) {
        const pool = showOwn ? rows : rows.filter(r => !(r.me && r.kind !== "screen"))
        const anyVideo = pool.some(r => hasVideo(r))
        let shown = !showAudio && anyVideo ? pool.filter(r => hasVideo(r)) : pool
        if (shown.length === 0)
            shown = rows
        const index = {}
        shown.forEach((r, i) => { index[r.tileId] = i })
        return { ids: shown.map(r => r.tileId), index: index, count: shown.length, anyVideo: anyVideo }
    }

    // The mosaic: the column count whose cells come closest to 16:9 in a
    // `width` x `height` box with `gap` between cells; every row fills the
    // width, so a short last row has wider cells.
    function mosaicFit(width, height, count, gap) {
        const n = Math.max(1, count)
        let best = { cols: 1, rows: n, score: Infinity }
        for (let cols = 1; cols <= n; cols++) {
            const rows = Math.ceil(n / cols)
            // A column count that leaves a whole row empty is never better.
            if ((rows - 1) * cols >= n)
                continue
            const w = (width - (cols - 1) * gap) / cols
            const h = (height - (rows - 1) * gap) / rows
            if (w <= 0 || h <= 0)
                continue
            const score = Math.abs(Math.log((w / h) / (16 / 9)))
            if (score < best.score)
                best = { cols: cols, rows: rows, score: score }
        }
        return { cols: best.cols, rows: best.rows }
    }

    // Cell `i` of `count` in that mosaic, in whole pixels, edges shared
    // exactly (no seams wider or narrower than `gap`).
    function mosaicRect(i, count, fit, width, height, gap) {
        const row = Math.floor(i / fit.cols)
        const inRow = row === fit.rows - 1 ? count - row * fit.cols : fit.cols
        const col = i - row * fit.cols
        const cw = (width - (inRow - 1) * gap) / inRow
        const ch = (height - (fit.rows - 1) * gap) / fit.rows
        const x0 = Math.round(col * (cw + gap)), x1 = Math.round(col * (cw + gap) + cw)
        const y0 = Math.round(row * (ch + gap)), y1 = Math.round(row * (ch + gap) + ch)
        return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) }
    }

    // Who Speaker may put on stage: the people shown, never us and never a
    // share; nobody shown, every other person.
    function speakerCandidates(rows, shownIds) {
        const people = rows.filter(r => r.kind !== "screen" && !r.me)
        const shown = people.filter(r => shownIds.indexOf(r.tileId) >= 0)
        return shown.length > 0 ? shown : people
    }

    function emptyFollow() {
        return { current: "", switchedAt: 0, quietSince: 0, challenger: "", challengerSince: 0, challengerQuietSince: 0 }
    }

    // One step of Speaker's follow at `now` (ms): the state after `prev`
    // given the candidates (rows). The one on stage stays while they talk;
    // a new voice takes the stage once it has lasted `hold` over them, or
    // `blip` after they have been quiet for `hold`, and never within
    // `hold` of the last change. Someone who left (or is no longer a
    // candidate) is replaced at once: by whoever talks, else the first
    // candidate.
    function speakerStep(prev, candidates, now) {
        const ids = candidates.map(r => r.tileId)
        const talking = {}
        candidates.forEach(r => { if (r.speaking) talking[r.tileId] = true })
        const s = Object.assign(emptyFollow(), prev || {})
        if (ids.length === 0)
            return emptyFollow()
        if (ids.indexOf(s.current) < 0) {
            const first = ids.find(id => talking[id]) ?? ids[0]
            return Object.assign(emptyFollow(), { current: first, switchedAt: now, quietSince: talking[first] ? 0 : now })
        }
        const currentTalking = talking[s.current] === true
        s.quietSince = currentTalking ? 0 : (s.quietSince || now)

        // The challenger: kept through short pauses, else the first other
        // voice.
        if (s.challenger.length > 0 && s.challenger !== s.current && ids.indexOf(s.challenger) >= 0) {
            if (talking[s.challenger])
                s.challengerQuietSince = 0
            else if (!s.challengerQuietSince)
                s.challengerQuietSince = now
            if (!talking[s.challenger] && now - s.challengerQuietSince >= gap)
                s.challenger = ""
        } else {
            s.challenger = ""
        }
        if (s.challenger.length === 0) {
            const next = ids.find(id => id !== s.current && talking[id])
            s.challenger = next ?? ""
            s.challengerSince = next ? now : 0
            s.challengerQuietSince = 0
        }
        if (s.challenger.length === 0 || now - s.switchedAt < hold)
            return s
        const talked = now - s.challengerSince
        const takes = talked >= hold || (!currentTalking && now - s.quietSince >= hold && talked >= blip)
        if (!takes)
            return s
        return Object.assign(emptyFollow(), {
            current: s.challenger,
            switchedAt: now,
            quietSince: talking[s.challenger] ? 0 : now
        })
    }
}
