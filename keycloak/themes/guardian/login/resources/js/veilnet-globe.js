/*
 * The VeilNet mark on Guardian's sign-in pages: a slowly turning sphere of
 * anchors, the links between near neighbours, and signals hopping across them.
 *
 * It is the console's own mark (app/components/veilnet-mark.tsx), drawn here
 * with the numbers the console's sign-in gives it (app/components/login-form.tsx)
 * and the two colour helpers it draws with (themeRgb and mixRgb,
 * app/lib/guardian/canvas-colour.ts), as plain script: this image is built
 * without the console's source, so the drawing is kept twice. Keep them in
 * step. What differs is only what React and TypeScript did there: the canvas is
 * put on the page here, in the panel guardian-login.css lays out, and its
 * colours are that stylesheet's --guardian-dark-* values.
 *
 * A change here that a reader would see takes a new file name, in
 * theme.properties too: Keycloak serves this file for thirty days under an
 * address that moves with Keycloak's release, not with this theme.
 *
 * It holds a single still frame when the reader prefers reduced motion, and
 * asks for no frames at all while that frame stands or while it is not laid
 * out. It is decoration: hidden from assistive technology, and the page is
 * whole without it.
 */
(function () {
    "use strict"

    // The console's sign-in: <AuthMarkPanel nodeCount={80} innerCount={22} speed={0.18} glow={1} />, seed its default.
    const OPTIONS = { nodeCount: 80, innerCount: 22, speed: 0.18, glow: 1, seed: 19 }

    /** Resolve a theme variable on `el` to RGB: painted on a 1x1 canvas, so the browser parses whatever syntax it uses. */
    function themeRgb(el, name, fallback) {
        const value = getComputedStyle(el).getPropertyValue(name).trim()
        const probe = document.createElement("canvas")
        probe.width = probe.height = 1
        const ctx = probe.getContext("2d", { willReadFrequently: true })
        if (!value || !ctx) return fallback
        ctx.fillStyle = "rgb(" + fallback.join(",") + ")"
        ctx.fillRect(0, 0, 1, 1)
        // A colour the canvas cannot parse leaves transparent set, which paints nothing.
        ctx.fillStyle = "transparent"
        ctx.fillStyle = value
        ctx.fillRect(0, 0, 1, 1)
        const px = ctx.getImageData(0, 0, 1, 1).data
        return [px[0], px[1], px[2]]
    }

    /** `a` moved toward `b` by `k`: what `b` at opacity `k` shows over `a`. */
    const mixRgb = (a, b, k) => [
        Math.round(a[0] + (b[0] - a[0]) * k),
        Math.round(a[1] + (b[1] - a[1]) * k),
        Math.round(a[2] + (b[2] - a[2]) * k),
    ]

    // The mark is drawn in a 512-unit box and scaled to whatever it is given.
    const W = 512
    const C = 256
    const TRAIL = 0.22
    const LINK_DIST = 0.42
    const RATE = 1
    const HOPS = 4
    const CORE = 0.35

    const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, Math.min(1, a)).toFixed(3)})`
    const norm = (v) => {
        const l = Math.hypot(v[0], v[1], v[2]) || 1
        return [v[0] / l, v[1] / l, v[2] / l]
    }
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
    const basis = (n) => {
        const up = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
        const e1 = norm(cross(up, n))
        return [e1, cross(n, e1)]
    }

    /** Points spread evenly over a sphere by the golden angle, jittered by `seed`. */
    function shell(n, seed, spin) {
        let s = ((seed * 9301 + 49297) % 233280) + 7
        const rnd = () => {
            s = (s * 9301 + 49297) % 233280
            return s / 233280
        }
        const GA = Math.PI * (3 - Math.sqrt(5))
        const out = []
        for (let i = 0; i < n; i++) {
            const y = 1 - (2 * (i + 0.5)) / n + (rnd() - 0.5) * (1.6 / n)
            out.push({
                phi: Math.acos(Math.max(-1, Math.min(1, y))),
                theta: i * GA + seed * 0.7 + (rnd() - 0.5) * 0.9,
                vt: (rnd() - 0.5) * 0.14 * spin,
                vp: (rnd() - 0.5) * 0.09,
                ph: rnd() * Math.PI * 2,
                pr: 0.7 + rnd() * 0.6,
                flare: 0,
            })
        }
        return out
    }

    /** Starts drawing into `cv`; returns the function that stops it. */
    function animate(cv, o, still) {
        const M = themeRgb(cv, "--guardian-dark-sidebar-primary", [127, 208, 230])
        const L = themeRgb(cv, "--guardian-dark-primary", [47, 143, 171])
        const A = themeRgb(cv, "--guardian-dark-primary-foreground", [191, 234, 246])

        const nodes = shell(Math.max(8, Math.round(o.nodeCount)), o.seed, 1)
        const inner = o.innerCount > 0 ? shell(Math.round(o.innerCount), o.seed + 7, -1) : []
        let ds = ((o.seed * 7717 + 13) % 233280) + 11
        const drnd = () => {
            ds = (ds * 9301 + 49297) % 233280
            return ds / 233280
        }
        const dust = Array.from({ length: 110 }, () => ({
            a: drnd() * Math.PI * 2,
            r: 178 + drnd() * 74,
            w: (drnd() - 0.5) * 0.05,
            sz: 0.4 + drnd() * 0.9,
            ph: drnd() * 6.28,
            tw: 0.5 + drnd() * 1.4,
        }))

        const pulses = []
        const rings = []
        const ripples = []
        const sparks = []
        const lit = new Map()
        const seenSpokes = new Set()
        let rippleAt = 1.2
        let spawnAt = 0.5
        let t = 0
        let last = performance.now()
        let lastS = 0
        let drawnOnce = false
        let raf = 0
        const host = cv.parentElement ?? cv
        // A frame is asked for only while there is something to move. The mark
        // sleeps when it is not laid out (the panel is hidden under 64rem) and
        // once a still frame is drawn, and wakes when its size changes: being laid
        // out again, or needing the still frame redrawn at another size.
        const wake = () => {
            if (!raf) raf = requestAnimationFrame(frame)
        }
        const resized = new ResizeObserver(wake)

        const frame = (now) => {
            raf = 0
            if (host.clientWidth === 0) return
            const S = Math.max(16, Math.round(Math.min(host.clientWidth || W, host.clientHeight || W)))
            if (lastS !== S) {
                lastS = S
                drawnOnce = false
                cv.style.width = `${S}px`
                cv.style.height = `${S}px`
            }
            const dtReal = Math.min(0.05, Math.max(0, (now - last) / 1000))
            last = now
            if (still && drawnOnce) return
            if (!still) raf = requestAnimationFrame(frame)
            const dt = still ? 0 : dtReal
            t += dt

            const dpr = Math.min(2, window.devicePixelRatio || 1)
            const k = S / W
            const buf = Math.round(S * dpr)
            const bo = Math.max(1, Math.pow(W / S, 0.62))
            if (cv.width !== buf) {
                cv.width = buf
                cv.height = buf
            }
            const ctx = cv.getContext("2d")
            if (!ctx) return
            ctx.setTransform(dpr * k, 0, 0, dpr * k, 0, 0)
            if (!still && drawnOnce) {
                ctx.globalCompositeOperation = "destination-out"
                ctx.fillStyle = `rgba(0,0,0,${Math.max(0.12, 1 - TRAIL * 0.8).toFixed(3)})`
                ctx.fillRect(0, 0, W, W)
                ctx.globalCompositeOperation = "source-over"
            } else ctx.clearRect(0, 0, W, W)

            const yaw = t * o.speed
            const tilt = -0.34
            const ct = Math.cos(tilt)
            const st = Math.sin(tilt)
            const R = 166 * (1 + 0.024 * Math.sin(t * 0.85))

            const project = (list, RR, ccy, ssy, dr) =>
                list.map((nd) => {
                    const th = nd.theta + dr * (nd.vt * t + 0.16 * Math.sin(t * nd.pr + nd.ph))
                    const ph = Math.max(0.06, Math.min(Math.PI - 0.06, nd.phi + dr * 0.12 * Math.sin(t * nd.vp * 3 + nd.ph)))
                    const sp = Math.sin(ph)
                    const x = sp * Math.cos(th)
                    const y = Math.cos(ph)
                    const z = sp * Math.sin(th)
                    const y1 = y * ct - z * st
                    const z1 = y * st + z * ct
                    const v = [x * ccy + z1 * ssy, y1, -x * ssy + z1 * ccy]
                    return { v, sx: C + RR * v[0], sy: C - RR * v[1], z: v[2] }
                })

            const P = project(nodes, R, Math.cos(yaw), Math.sin(yaw), 1)
            const iyaw = -t * o.speed * 0.62
            const Q = inner.length ? project(inner, R * 0.44, Math.cos(iyaw), Math.sin(iyaw), 0.6) : []
            const nOut = P.length
            const ALL = Q.length ? P.concat(Q) : P
            const nodeAt = (i) => (i < nOut ? nodes[i] : inner[i - nOut])

            for (const d of dust) {
                const a = d.a + t * d.w
                const tw = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * d.tw + d.ph))
                ctx.fillStyle = rgba(M, 0.3 * tw)
                ctx.beginPath()
                ctx.arc(C + Math.cos(a) * d.r, C + Math.sin(a) * d.r * 0.86, d.sz * bo, 0, Math.PI * 2)
                ctx.fill()
            }

            const coreGrad = ctx.createRadialGradient(C, C, 0, C, C, R * 1.15)
            coreGrad.addColorStop(0, rgba(M, 0.16 * CORE))
            coreGrad.addColorStop(0.55, rgba(M, 0.05 * CORE))
            coreGrad.addColorStop(1, rgba(M, 0))
            ctx.fillStyle = coreGrad
            ctx.beginPath()
            ctx.arc(C, C, R * 1.15, 0, Math.PI * 2)
            ctx.fill()

            const fade = 0.1
            const links = []
            const deg = new Array(nOut).fill(0)
            const adj = new Map()
            const connect = (i, j) => {
                if (!adj.has(i)) adj.set(i, [])
                if (!adj.has(j)) adj.set(j, [])
                adj.get(i).push(j)
                adj.get(j).push(i)
            }
            const lkey = (i, j) => (i < j ? `${i}-${j}` : `${j}-${i}`)
            for (let i = 0; i < nOut; i++) {
                for (let j = i + 1; j < nOut; j++) {
                    const d = Math.hypot(P[i].v[0] - P[j].v[0], P[i].v[1] - P[j].v[1], P[i].v[2] - P[j].v[2])
                    if (d >= LINK_DIST + fade) continue
                    links.push({ i, j, k: d <= LINK_DIST ? 1 : 1 - (d - LINK_DIST) / fade, w: 1, kind: "o", z: (P[i].z + P[j].z) / 2 })
                    deg[i]++
                    deg[j]++
                    connect(i, j)
                }
            }
            for (let i = 0; i < Q.length; i++) {
                for (let j = i + 1; j < Q.length; j++) {
                    if (Math.hypot(Q[i].v[0] - Q[j].v[0], Q[i].v[1] - Q[j].v[1], Q[i].v[2] - Q[j].v[2]) > 0.78) continue
                    links.push({ i: nOut + i, j: nOut + j, k: 1, w: 0.4, kind: "i", z: (Q[i].z + Q[j].z) / 2 })
                    connect(nOut + i, nOut + j)
                }
            }
            // Spokes: every third inner anchor reaches the outer one it is most aligned with.
            for (let q = 0; q < Q.length; q += 3) {
                const qv = Q[q].v
                let best = -1
                let bd = -2
                for (let i = 0; i < nOut; i++) {
                    const d = qv[0] * P[i].v[0] + qv[1] * P[i].v[1] + qv[2] * P[i].v[2]
                    if (d > bd) {
                        best = i
                        bd = d
                    }
                }
                if (best >= 0 && bd > 0.972) {
                    const kk = Math.min(1, (bd - 0.972) / 0.02)
                    links.push({ i: nOut + q, j: best, k: kk, w: 0.62, kind: "c", z: (Q[q].z + P[best].z) / 2 })
                    connect(nOut + q, best)
                    const sk = `s${q}`
                    if (kk > 0.85 && !seenSpokes.has(sk)) {
                        seenSpokes.add(sk)
                        sparks.push({ i: nOut + q, a: 1 })
                    } else if (kk < 0.4) seenSpokes.delete(sk)
                }
            }
            links.sort((a, b) => a.z - b.z)

            for (const [key, v] of lit) {
                const nv = v - dt * 0.9
                if (nv <= 0) lit.delete(key)
                else lit.set(key, nv)
            }

            ctx.lineCap = "round"
            for (const l of links) {
                const depth = (l.z + 1) / 2
                const base = (0.09 + 0.8 * depth * depth) * l.k * l.w
                const boost = lit.get(lkey(l.i, l.j)) ?? 0
                const wid = (0.9 + 1.1 * depth) * (l.kind === "o" ? 1 : l.kind === "c" ? 0.8 : 0.68) * bo
                if (boost > 0.01) {
                    const g = ctx.createLinearGradient(ALL[l.i].sx, ALL[l.i].sy, ALL[l.j].sx, ALL[l.j].sy)
                    const cc = mixRgb(L, A, boost)
                    g.addColorStop(0, rgba(cc, base + boost * 0.45))
                    g.addColorStop(0.5, rgba(cc, base + boost * 0.7))
                    g.addColorStop(1, rgba(cc, base + boost * 0.45))
                    ctx.strokeStyle = g
                    ctx.lineWidth = wid + boost * 1.1
                } else {
                    ctx.strokeStyle = rgba(L, base)
                    ctx.lineWidth = wid
                }
                ctx.beginPath()
                ctx.moveTo(ALL[l.i].sx, ALL[l.i].sy)
                ctx.lineTo(ALL[l.j].sx, ALL[l.j].sy)
                ctx.stroke()
            }

            // A ripple: a great circle spreading from one anchor, flaring those it passes.
            if (!still) {
                rippleAt -= dt
                if (rippleAt <= 0 && ripples.length < 1) {
                    rippleAt = 7
                    ripples.push({ i: (Math.random() * nOut) | 0, r: 0 })
                }
            }
            for (let q = ripples.length - 1; q >= 0; q--) {
                const rp = ripples[q]
                rp.r += dt * 1.15
                const prog = rp.r / (Math.PI + 0.3)
                const src = ALL[rp.i]
                if (prog >= 1 || !src) {
                    ripples.splice(q, 1)
                    continue
                }
                const ov = src.v
                const [e1, e2] = basis(ov)
                const life = Math.min(1, prog / 0.1) * (1 - prog) * (1 - prog)
                const sr = Math.sin(rp.r)
                const cr = Math.cos(rp.r)
                const at = (a) => [
                    cr * ov[0] + sr * (e1[0] * Math.cos(a) + e2[0] * Math.sin(a)),
                    cr * ov[1] + sr * (e1[1] * Math.cos(a) + e2[1] * Math.sin(a)),
                    cr * ov[2] + sr * (e1[2] * Math.cos(a) + e2[2] * Math.sin(a)),
                ]
                ctx.lineWidth = 1.1
                for (let s = 0; s < 64; s++) {
                    const q0 = at((s / 64) * Math.PI * 2)
                    const q1 = at(((s + 1) / 64) * Math.PI * 2)
                    const dep = ((q0[2] + q1[2]) / 2 + 1) / 2
                    ctx.strokeStyle = rgba(A, life * (0.04 + 0.4 * dep * dep))
                    ctx.beginPath()
                    ctx.moveTo(C + R * q0[0], C - R * q0[1])
                    ctx.lineTo(C + R * q1[0], C - R * q1[1])
                    ctx.stroke()
                }
                for (let i = 0; i < ALL.length; i++) {
                    const dp = Math.max(-1, Math.min(1, ALL[i].v[0] * ov[0] + ALL[i].v[1] * ov[1] + ALL[i].v[2] * ov[2]))
                    const dd = Math.abs(Math.acos(dp) - rp.r)
                    if (dd < 0.17) {
                        const nd = nodeAt(i)
                        nd.flare = Math.max(nd.flare, life * (1 - dd / 0.17) * 0.95)
                    }
                }
            }

            // Signals: spawn on a front-facing link, then hop on to a neighbour a few times.
            if (!still && links.length) {
                spawnAt -= dt
                if (spawnAt <= 0) {
                    spawnAt = 0.5 / RATE
                    const front = links.filter((l) => l.z > 0.05)
                    const pool = front.length ? front : links
                    const l = pool[(Math.random() * pool.length) | 0]
                    const flip = Math.random() < 0.5
                    pulses.push({ a: flip ? l.i : l.j, b: flip ? l.j : l.i, u: 0, sp: 1.1 + Math.random() * 0.9, h: 0 })
                }
            }
            for (let q = pulses.length - 1; q >= 0; q--) {
                const pu = pulses[q]
                pu.u += dt * pu.sp
                const A0 = ALL[pu.a]
                const B0 = ALL[pu.b]
                if (!A0 || !B0) {
                    pulses.splice(q, 1)
                    continue
                }
                if (pu.u >= 1) {
                    nodeAt(pu.b).flare = 1
                    lit.set(lkey(pu.a, pu.b), 1)
                    const nbrs = (adj.get(pu.b) ?? []).filter((x) => x !== pu.a)
                    if (pu.h + 1 < HOPS && nbrs.length) {
                        pu.a = pu.b
                        pu.b = nbrs[(Math.random() * nbrs.length) | 0]
                        pu.h++
                        pu.u -= 1
                    } else {
                        pulses.splice(q, 1)
                        rings.push({ i: pu.b, r: 0 })
                    }
                    continue
                }
                const e = pu.u < 0.5 ? 2 * pu.u * pu.u : 1 - 2 * (1 - pu.u) * (1 - pu.u)
                const x = A0.sx + (B0.sx - A0.sx) * e
                const y = A0.sy + (B0.sy - A0.sy) * e
                const depth = (A0.z + (B0.z - A0.z) * e + 1) / 2
                const tail = Math.max(0, e - 0.14)
                const xt = A0.sx + (B0.sx - A0.sx) * tail
                const yt = A0.sy + (B0.sy - A0.sy) * tail
                const grd = ctx.createLinearGradient(xt, yt, x, y)
                grd.addColorStop(0, rgba(A, 0))
                grd.addColorStop(1, rgba(A, 0.5 + 0.45 * depth))
                ctx.strokeStyle = grd
                ctx.lineWidth = (1.4 + 1.4 * depth) * bo
                ctx.beginPath()
                ctx.moveTo(xt, yt)
                ctx.lineTo(x, y)
                ctx.stroke()
                ctx.shadowColor = rgba(A, 0.7)
                ctx.shadowBlur = o.glow * 8
                ctx.fillStyle = rgba(A, 0.65 + 0.35 * depth)
                ctx.beginPath()
                ctx.arc(x, y, (1.5 + 1.4 * depth) * bo, 0, Math.PI * 2)
                ctx.fill()
                ctx.shadowBlur = 0
            }

            for (let q = sparks.length - 1; q >= 0; q--) {
                const sp = sparks[q]
                sp.a -= dt * 1.8
                const p = ALL[sp.i]
                if (sp.a <= 0 || !p) {
                    sparks.splice(q, 1)
                    continue
                }
                const dep = (p.z + 1) / 2
                ctx.shadowColor = rgba(A, sp.a * 0.8)
                ctx.shadowBlur = o.glow * 14 * sp.a
                ctx.fillStyle = rgba(A, sp.a * (0.35 + 0.5 * dep))
                ctx.beginPath()
                ctx.arc(p.sx, p.sy, 1.4 + 2.6 * sp.a * dep, 0, Math.PI * 2)
                ctx.fill()
                ctx.shadowBlur = 0
            }

            for (let q = rings.length - 1; q >= 0; q--) {
                const rg = rings[q]
                rg.r += dt * 46
                const nd = ALL[rg.i]
                if (rg.r > 26 || !nd) {
                    rings.splice(q, 1)
                    continue
                }
                const depth = (nd.z + 1) / 2
                ctx.strokeStyle = rgba(A, (1 - rg.r / 26) * 0.4 * (0.25 + 0.75 * depth))
                ctx.lineWidth = 1
                ctx.beginPath()
                ctx.arc(nd.sx, nd.sy, rg.r, 0, Math.PI * 2)
                ctx.stroke()
            }

            // Anchors, back to front.
            const order = ALL.map((_, i) => i).sort((a, b) => ALL[a].z - ALL[b].z)
            for (const i of order) {
                const p = ALL[i]
                const nd = nodeAt(i)
                nd.flare = Math.max(0, nd.flare - dt * 1.7)
                const isInner = i >= nOut
                const depth = (p.z + 1) / 2
                const a = (0.2 + 0.8 * depth * depth) * (isInner ? 0.62 : 1)
                const r = (isInner ? 0.9 + 1.5 * depth + nd.flare * 1.7 : 1.5 + 2.9 * depth + nd.flare * 2.2) * bo
                const col = nd.flare > 0.02 ? mixRgb(M, A, nd.flare) : M
                if (o.glow > 0) {
                    ctx.shadowColor = rgba(col, (0.5 + 0.4 * nd.flare) * a)
                    ctx.shadowBlur = o.glow * ((isInner ? 3 : 5) + (isInner ? 5 : 9) * depth + 10 * nd.flare)
                } else ctx.shadowBlur = 0
                ctx.fillStyle = rgba(col, Math.min(1, a + nd.flare * 0.3))
                ctx.beginPath()
                ctx.arc(p.sx, p.sy, r, 0, Math.PI * 2)
                ctx.fill()
                if (!isInner && nd.flare > 0.5) {
                    ctx.shadowBlur = 0
                    const fl = (nd.flare - 0.5) * 2
                    const len = 9 + 22 * fl * depth
                    const g2 = ctx.createLinearGradient(p.sx - len, p.sy, p.sx + len, p.sy)
                    g2.addColorStop(0, rgba(A, 0))
                    g2.addColorStop(0.5, rgba(A, 0.5 * fl * depth))
                    g2.addColorStop(1, rgba(A, 0))
                    ctx.strokeStyle = g2
                    ctx.lineWidth = 0.9
                    ctx.beginPath()
                    ctx.moveTo(p.sx - len, p.sy)
                    ctx.lineTo(p.sx + len, p.sy)
                    ctx.stroke()
                }
            }
            ctx.shadowBlur = 0

            // Hubs: the three best-connected front anchors get a turning dashed halo.
            const hubs = []
            for (let i = 0; i < nOut; i++) if (deg[i] >= 6 && P[i].z > 0.2) hubs.push(i)
            hubs.sort((a, b) => deg[b] - deg[a])
            for (const i of hubs.slice(0, 3)) {
                const p = P[i]
                const dep = (p.z + 1) / 2
                const rr = 9 + 3.5 * dep
                const rot = t * 0.7 + i
                ctx.strokeStyle = rgba(A, 0.3 * dep)
                ctx.lineWidth = 0.9
                for (let s = 0; s < 8; s++) {
                    const a0 = rot + (s / 8) * Math.PI * 2
                    ctx.beginPath()
                    ctx.arc(p.sx, p.sy, rr, a0, a0 + 0.3)
                    ctx.stroke()
                }
            }

            // The limb: a soft rim of light around the sphere's edge.
            const limb = ctx.createRadialGradient(C, C, R * 0.7, C, C, R * 1.12)
            for (let s = 0; s <= 10; s++) {
                const x = s / 10
                limb.addColorStop(x, rgba(mixRgb(M, A, 0.35 * x), 0.11 * Math.pow(Math.sin(Math.PI * x), 1.7)))
            }
            ctx.fillStyle = limb
            ctx.beginPath()
            ctx.arc(C, C, R * 1.12, 0, Math.PI * 2)
            ctx.fill()
            drawnOnce = true
        }

        resized.observe(host)
        wake()
        return () => {
            resized.disconnect()
            cancelAnimationFrame(raf)
        }
    }

    function mount() {
        const card = document.querySelector(".pf-v5-c-login__container")
        if (!card || card.querySelector(".guardian-mark")) return
        const host = document.createElement("div")
        host.className = "guardian-mark"
        host.setAttribute("aria-hidden", "true")
        const cv = document.createElement("canvas")
        host.appendChild(cv)
        card.appendChild(host)

        const reduce = window.matchMedia("(prefers-reduced-motion: reduce)")
        let stop = animate(cv, OPTIONS, reduce.matches)
        reduce.addEventListener("change", () => {
            stop()
            stop = animate(cv, OPTIONS, reduce.matches)
        })
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount)
    else mount()
})()
