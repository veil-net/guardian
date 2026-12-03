"use client"

/**
 * Protect's network map in three.js: the model `network-layout.ts` made, drawn
 * in WebGL on an endless grid floor, seen from a fixed 45° look-down camera
 * without perspective. Loaded on its own (`network-view.tsx` imports it with
 * `next/dynamic`), so three is a chunk only Protect's overview fetches.
 *
 * The floor is one plane that follows the camera, its grid drawn by a shader
 * and fading into the dark at the rim, so the view never reaches an edge.
 * Each realm is a lit zone in its own colour, its edges on grid lines; each
 * node a block on its cell; each delegation a line along the grid with its
 * days in words. Labels are the page's own text laid over the canvas, so no
 * font loads. The map is dark in both console themes: the view sits in a
 * `.dark` box and reads its colours there.
 *
 * On unmount everything it made is disposed and its context released; a
 * context the browser takes away instead is the view's cue to show the list
 * alone.
 */
import * as React from "react"
import {
  AdditiveBlending,
  BoxGeometry,
  Color,
  Group,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  type Material,
} from "three"
import { LineMaterial } from "three/addons/lines/LineMaterial.js"
import { LineSegments2 } from "three/addons/lines/LineSegments2.js"
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js"
import { cn } from "cn"

import { StatusDot } from "@/components/console/primitives"
import { LIGHT_TONE, type Block, type Cell, type NetworkModel, type Zone } from "@/components/console/protect/network-layout"
import { cssRgb, mixRgb, realmCss, surfaceRgb, themeRgb, toneRgb, type Rgb } from "@/lib/guardian/canvas-colour"
import type { Tone } from "@/lib/guardian/tone"

/** What the buttons over the view do: a step each. */
export interface SceneControls {
  zoom: (dir: 1 | -1) => void
  reset: () => void
}

/** What the scene says of itself: drawn, with what it drew, or gone to the list. */
export type SceneReport = { state: "ready"; nodes: number; flows: number; online: number } | { state: "fallback" }

interface SceneProps {
  model: NetworkModel
  /** The node the list has under the pointer or in focus. */
  focus: string | null
  /** Light or dark: the colours are read again when it changes. */
  theme: string
  /** What the picture shows, for a screen reader. */
  summary: string
  onOpen: (id: string) => void
  onReport: (report: SceneReport) => void
  ref?: React.Ref<SceneControls>
}

/** The camera looks down at 45° around and about 35° down, the isometric angle, from the front. */
const VIEW = new Vector3(1, 1, 1).normalize()
/** A step of the zoom buttons, and how near and far the zoom may go, in pixels per cell. */
const ZOOM = 1.25
const SCALE = { min: 6, max: 160 }
/** How much of the view the whole network fills when the camera frames it. */
const FILL = 0.86
/** The floor: how large its plane is, in cells, and where its grid is lit most. */
const FLOOR = 4000

/** The colours of the view, each over its dark floor. */
interface Palette {
  floor: Rgb
  fg: Rgb
  tone: (t: Tone) => Rgb
  realm: (hue: number) => Rgb
}

function palette(host: HTMLElement): Palette {
  const floor = surfaceRgb(host)
  const tones = new Map<Tone, Rgb>()
  const realms = new Map<number, Rgb>()
  return {
    floor,
    fg: themeRgb(host, "--foreground", [250, 250, 250]),
    tone: (t) => {
      let c = tones.get(t)
      if (!c) tones.set(t, (c = toneRgb(host, t, floor)))
      return c
    },
    realm: (hue) => {
      let c = realms.get(hue)
      if (!c) realms.set(hue, (c = cssRgb(host, realmCss(hue), floor)))
      return c
    },
  }
}

/** A theme colour, given in sRGB as the page uses it, into a three.js colour. */
const srgb = ([r, g, b]: Rgb, c = new Color()) => c.setRGB(r / 255, g / 255, b / 255, SRGBColorSpace)

/** A floor cell's point in the scene: x across, height up, y toward the front. */
const at = ([x, y]: Cell, h = 0) => new Vector3(x, h, y)

/** The grid floor: fine lines a cell apart and brighter ones every four, fading out away from where the camera looks. */
const floorShader = {
  vertexShader: /* glsl */ `
    varying vec2 vFloor;
    void main() {
      vec4 world = modelMatrix * vec4(position, 1.0);
      vFloor = world.xz;
      gl_Position = projectionMatrix * viewMatrix * world;
    }`,
  fragmentShader: /* glsl */ `
    uniform vec3 uColour;
    uniform vec2 uCentre;
    uniform float uReach;
    varying vec2 vFloor;
    float line(vec2 p) {
      vec2 d = abs(fract(p - 0.5) - 0.5) / fwidth(p);
      return 1.0 - min(min(d.x, d.y), 1.0);
    }
    void main() {
      float minor = line(vFloor);
      float major = line(vFloor / 4.0);
      float fade = 1.0 - smoothstep(uReach * 0.35, uReach, length(vFloor - uCentre));
      gl_FragColor = vec4(uColour, max(minor * 0.10, major * 0.24) * fade);
    }`,
}

/** Lines that glow: a wide faint halo under a sharp core, both added to what is behind them. */
function glowLines(points: number[], colour: Rgb, width: number, { halo = 4, opacity = 1 }: { halo?: number; opacity?: number } = {}) {
  const group = new Group()
  const geometry = new LineSegmentsGeometry()
  geometry.setPositions(points)
  for (const [w, o] of [
    [width * halo, 0.16 * opacity],
    [width, opacity],
  ]) {
    const material = new LineMaterial({ linewidth: w, transparent: true, opacity: o, blending: AdditiveBlending, depthWrite: false })
    srgb(colour, material.color)
    group.add(new LineSegments2(geometry, material))
  }
  return group
}

/** A route along the grid, as the segment ends `glowLines` takes, a little over the floor. */
const segments = (path: Cell[], h = 0.01) =>
  path.slice(1).flatMap((p, i) => [...at(path[i], h).toArray(), ...at(p, h).toArray()])

/** A block's faces over the floor: its top lit most, the side facing right less, the one facing left least. */
function faces(colour: Rgb, floor: Rgb) {
  const m = (k: number) => new MeshBasicMaterial({ color: srgb(mixRgb(floor, colour, k)) })
  const [right, top, left, hidden] = [m(0.22), m(0.4), m(0.12), m(0)]
  // BoxGeometry's groups: +x, -x, +y, -y, +z, -z.
  return [right, hidden, top, hidden, left, hidden]
}

interface Engine {
  setModel: (model: NetworkModel) => { nodes: number; flows: number; online: number }
  setFocus: (id: string | null) => void
  controls: SceneControls
  dispose: () => void
}

/**
 * The renderer, camera and what they draw, on `gl`'s canvas in `host`, with
 * `overlay` holding the labels it places.
 */
function createEngine(
  host: HTMLDivElement,
  overlay: HTMLDivElement,
  canvas: HTMLCanvasElement,
  gl: WebGL2RenderingContext,
  on: { lost: () => void }
): Engine {
  const renderer = new WebGLRenderer({ canvas, context: gl, antialias: true, alpha: true })
  renderer.setClearColor(0x000000, 0)
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
  const scene = new Scene()
  const camera = new OrthographicCamera()
  const box = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0)

  const floor = new Mesh(
    new PlaneGeometry(FLOOR, FLOOR).rotateX(-Math.PI / 2),
    new ShaderMaterial({
      ...floorShader,
      uniforms: { uColour: { value: new Color() }, uCentre: { value: [0, 0] }, uReach: { value: 60 } },
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    })
  )
  floor.renderOrder = -1
  scene.add(floor)
  const content = new Group()
  scene.add(content)

  let model: NetworkModel | null = null
  let raf = 0
  let disposing = false
  /** Where the camera looks on the floor, and how many pixels a cell is. */
  const view = { x: 0, y: 0, scale: 24 }
  let home = { ...view }
  const w = () => host.clientWidth || 1
  const h = () => host.clientHeight || 1

  const aim = () => {
    const [cw, ch] = [w() / view.scale / 2, h() / view.scale / 2]
    Object.assign(camera, { left: -cw, right: cw, top: ch, bottom: -ch, near: -500, far: 500 })
    camera.position.copy(at([view.x, view.y])).addScaledVector(VIEW, 100)
    camera.lookAt(at([view.x, view.y]))
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    // The floor follows the camera, a whole cell at a time, so its lines stay on the cells.
    floor.position.set(Math.round(view.x), 0, Math.round(view.y))
    const u = (floor.material as ShaderMaterial).uniforms
    u.uCentre.value = [view.x, view.y]
    u.uReach.value = Math.max(w(), h()) / view.scale
  }

  /** A point's place on the canvas in CSS pixels. */
  const v = new Vector3()
  const project = (p: Vector3) => {
    v.copy(p).project(camera)
    return { x: ((v.x + 1) / 2) * w(), y: ((1 - v.y) / 2) * h() }
  }

  /** Where each label's point is, by its `data-at` key. */
  let anchors = new Map<string, Vector3>()
  const place = () => {
    for (const el of overlay.querySelectorAll<HTMLElement>("[data-at]")) {
      const p = anchors.get(el.dataset.at ?? "")
      el.style.visibility = p ? "visible" : "hidden"
      if (p) {
        const s = project(p)
        el.style.transform = `translate(${s.x.toFixed(1)}px, ${s.y.toFixed(1)}px)`
      }
    }
  }

  const draw = () => {
    raf = 0
    if (disposing) return
    aim()
    renderer.render(scene, camera)
    place()
  }
  const invalidate = () => {
    if (!raf && !disposing) raf = requestAnimationFrame(draw)
  }

  const resize = () => {
    renderer.setSize(w(), h(), false)
    invalidate()
  }
  const sized = new ResizeObserver(resize)
  sized.observe(host)
  resize()

  /** The camera framing the whole network. */
  const frame = (m: NetworkModel) => {
    const { x0, y0, x1, y1 } = m.bounds
    view.x = (x0 + x1) / 2
    view.y = (y0 + y1) / 2
    view.scale = 1
    aim()
    const pts = [at([x0, y0]), at([x1, y0]), at([x1, y1]), at([x0, y1]), at([x0, y0], 2), at([x1, y0], 2)].map(project)
    const [sw, sh] = [Math.max(...pts.map((p) => p.x)) - Math.min(...pts.map((p) => p.x)), Math.max(...pts.map((p) => p.y)) - Math.min(...pts.map((p) => p.y))]
    view.scale = Math.min(SCALE.max, Math.max(SCALE.min, Math.min((w() * FILL) / sw, (h() * FILL) / sh)))
    home = { ...view }
  }

  /** Every geometry and material under `o` let go, but the shared box. */
  const release = (o: Object3D) => {
    o.traverse((x) => {
      const part = x as Partial<Mesh>
      if (part.geometry && part.geometry !== box) part.geometry.dispose()
      const m = part.material as Material | Material[] | undefined
      for (const mat of Array.isArray(m) ? m : m ? [m] : []) mat.dispose()
    })
  }

  const drawZone = (z: Zone, p: Palette) => {
    const colour = p.realm(z.hue)
    const [w, d] = [z.x1 - z.x0, z.y1 - z.y0]
    const fill = new Mesh(
      new PlaneGeometry(w, d).rotateX(-Math.PI / 2),
      new MeshBasicMaterial({ color: srgb(colour), transparent: true, opacity: 0.07, depthWrite: false })
    )
    fill.position.set(z.x0 + w / 2, 0.002, z.y0 + d / 2)
    content.add(fill)
    const ring: Cell[] = [
      [z.x0, z.y0],
      [z.x1, z.y0],
      [z.x1, z.y1],
      [z.x0, z.y1],
      [z.x0, z.y0],
    ]
    content.add(glowLines(segments(ring), colour, 1.25))
    // A brighter tick along each corner, a cell each way.
    const ticks = ([cx, cy, sx, sy]: number[]): Cell[] => [
      [cx + sx, cy],
      [cx, cy],
      [cx, cy],
      [cx, cy + sy],
    ]
    const tick = [
      [z.x0, z.y0, 1, 1],
      [z.x1, z.y0, -1, 1],
      [z.x1, z.y1, -1, -1],
      [z.x0, z.y1, 1, -1],
    ].flatMap((c) => {
      const t = ticks(c)
      return [...at(t[0], 0.01).toArray(), ...at(t[1], 0.01).toArray(), ...at(t[2], 0.01).toArray(), ...at(t[3], 0.01).toArray()]
    })
    content.add(glowLines(tick, colour, 2.5))
  }

  const drawBlock = (b: Block, p: Palette) => {
    const colour = p.tone(LIGHT_TONE[b.light])
    const group = new Group()
    const inset = 0.15
    const body = new Mesh(box, faces(colour, p.floor))
    body.scale.set(1 - 2 * inset, b.height, 1 - 2 * inset)
    group.add(body)
    group.position.set(b.cell[0] + 0.5, 0, b.cell[1] + 0.5)
    content.add(group)
  }

  const setModel = (m: NetworkModel) => {
    const first = !model
    model = m
    for (const child of [...content.children]) {
      release(child)
      content.remove(child)
    }
    const p = palette(host)
    srgb(p.tone("ok"), (floor.material as ShaderMaterial).uniforms.uColour.value)

    for (const z of m.zones) drawZone(z, p)
    for (const wire of m.wires) {
      const zone = m.zones.find((z) => z.id === wire.realm)
      const colour = wire.tone === "ok" || wire.tone === "default" ? p.realm(zone?.hue ?? 0) : p.tone(wire.tone)
      content.add(glowLines(segments(wire.path), colour, 1.5))
    }
    for (const b of m.blocks) drawBlock(b, p)

    const next = new Map<string, Vector3>()
    for (const z of m.zones) next.set(`zone:${z.id}`, at([z.x0 + 0.3, z.y1 - 0.25]))
    for (const wire of m.wires) next.set(`wire:${wire.realm}`, at(wire.at))
    for (const b of m.blocks) next.set(`block:${b.id}`, at([b.cell[0] + 0.5, b.cell[1] + 0.5], b.height))
    anchors = next

    if (first) frame(m)
    invalidate()
    return { nodes: m.nodes, flows: m.flows.length, online: m.online }
  }

  const onLost = () => {
    if (!disposing) on.lost()
  }
  canvas.addEventListener("webglcontextlost", onLost)

  const zoomBy = (k: number) => {
    view.scale = Math.min(SCALE.max, Math.max(SCALE.min, view.scale * k))
    invalidate()
  }

  return {
    setModel,
    setFocus: () => invalidate(),
    controls: {
      zoom: (dir) => zoomBy(dir > 0 ? ZOOM : 1 / ZOOM),
      reset: () => {
        Object.assign(view, home)
        invalidate()
      },
    },
    dispose: () => {
      disposing = true
      cancelAnimationFrame(raf)
      sized.disconnect()
      canvas.removeEventListener("webglcontextlost", onLost)
      release(scene)
      box.dispose()
      renderer.dispose()
      // One the browser took is gone already: asked again, three says it
      // has no extension to lose it with.
      if (!renderer.getContext().isContextLost()) renderer.forceContextLoss()
    },
  }
}

/** The canvas and the labels laid over it. */
export function NetworkScene({ model, focus, theme, summary, onReport, ref }: SceneProps) {
  const hostRef = React.useRef<HTMLDivElement>(null)
  const overlayRef = React.useRef<HTMLDivElement>(null)
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null)
  const engineRef = React.useRef<Engine | null>(null)

  const report = React.useEffectEvent((r: SceneReport) => onReport(r))

  // A canvas of its own each time, so a context released on unmount is never
  // asked for again. Made before paint, as each step below is, so the
  // labels are never shown where they were not placed.
  React.useLayoutEffect(() => {
    const host = hostRef.current
    const overlay = overlayRef.current
    if (!host || !overlay) return
    const canvas = document.createElement("canvas")
    canvas.className = "absolute inset-0 block size-full"
    canvas.setAttribute("role", "img")
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: true, powerPreference: "low-power" })
    if (!gl) {
      report({ state: "fallback" })
      return
    }
    host.prepend(canvas)
    canvasRef.current = canvas
    const engine = createEngine(host, overlay, canvas, gl, { lost: () => report({ state: "fallback" }) })
    engineRef.current = engine
    return () => {
      engineRef.current = null
      canvasRef.current = null
      engine.dispose()
      canvas.remove()
    }
  }, [])

  React.useEffect(() => {
    canvasRef.current?.setAttribute("aria-label", summary)
  }, [summary])

  React.useLayoutEffect(() => {
    engineRef.current?.setFocus(focus)
  }, [focus])

  React.useLayoutEffect(() => {
    const engine = engineRef.current
    if (engine) report({ state: "ready", ...engine.setModel(model) })
  }, [model, theme])

  React.useImperativeHandle(
    ref,
    () => ({
      zoom: (dir) => engineRef.current?.controls.zoom(dir),
      reset: () => engineRef.current?.controls.reset(),
    }),
    []
  )

  const hueOf = new Map(model.zones.map((z) => [z.id, z.hue]))
  return (
    <div ref={hostRef} className="absolute inset-0 overflow-hidden">
      <div ref={overlayRef} aria-hidden className="pointer-events-none absolute inset-0">
        {model.zones.map((z) => (
          <span key={z.id} data-at={`zone:${z.id}`} data-zone={z.name} data-hue={z.hue} className={point}>
            {/* Its name along its front edge, lying on the floor. */}
            <span
              className="origin-top-left font-mono text-xs tracking-widest whitespace-nowrap text-foreground/60 uppercase"
              style={{ transform: "matrix(0.866, 0.5, -0.866, 0.5, 0, 0)" }}
            >
              {z.name} · {z.cidr}
            </span>
          </span>
        ))}
        {model.wires.map((wire) => (
          <span key={wire.realm} data-at={`wire:${wire.realm}`} className={point}>
            {wire.label && (
              <span
                data-wire={model.zones.find((z) => z.id === wire.realm)?.name}
                data-tone={wire.tone}
                className={cn(
                  "ml-2 -translate-y-1/2 border bg-card px-1.5 font-mono text-xs whitespace-nowrap",
                  wire.tone === "ok" || wire.tone === "default" ? "text-foreground" : "border-destructive text-destructive"
                )}
                style={wire.tone === "ok" || wire.tone === "default" ? { borderColor: realmCss(hueOf.get(wire.realm) ?? 0) } : undefined}
              >
                {wire.label}
              </span>
            )}
          </span>
        ))}
        {model.blocks.map((b) => (
          <span key={b.id} data-at={`block:${b.id}`} data-node={b.node?.id} data-light={b.light} className={point} />
        ))}
        {focus && <Tip model={model} id={focus} />}
      </div>
    </div>
  )
}

/** The tooltip of the node in focus, over its block. */
function Tip({ model, id }: { model: NetworkModel; id: string }) {
  const b = model.blocks.find((x) => x.id === id)
  const n = b?.node
  if (!b || !n) return null
  const zone = model.zones.find((z) => z.id === b.realm)
  return (
    <div data-at={`block:${b.id}`} data-tip={n.id} className={cn(point, "z-10")}>
      <div role="tooltip" className="-mt-3.5 flex -translate-y-full flex-col gap-0.5 border bg-popover px-2.5 py-2 text-xs whitespace-nowrap text-popover-foreground">
        <span className="font-semibold">
          <span className="font-mono">{n.name}</span> · {zone?.name}
        </span>
        <span className="flex items-center gap-1.5">
          <StatusDot tone={LIGHT_TONE[n.light]} className="size-2" />
          {n.word}
        </span>
        {n.meta && <span className="text-muted-foreground">{n.meta}</span>}
      </div>
    </div>
  )
}

/** A point on the canvas: placed by the scene, its content hanging from it. */
const point = "invisible absolute top-0 left-0 flex w-0 flex-col items-start"
