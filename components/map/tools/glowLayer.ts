import type { CustomLayerInterface, CustomRenderMethodInput, Map as MapLibreMap } from "maplibre-gl";
import type { MultiPolygon, Position } from "geojson";
import { openAtDateline } from "@/lib/countries";
import { widthScaleAt } from "@/lib/mapStyle";
import type { FactionId } from "@/types/war";

/** Reach of the glow to either side of an outline, in px at the default zoom. */
const REACH_PX = 25;
/** Shortest detail kept of an outline, in px. The glow is far too soft to show less. */
const DETAIL_PX = 0.7;
/** Longer edges, as a share of the world's width, are split so that they bend with the globe. */
const LONGEST_EDGE = 1 / 120;
const TILE_SIZE = 512;
const MAX_LATITUDE = 85.051129;
/** Each outline takes two of a texture's four channels: see `edgeVertex`. */
const OUTLINES_PER_PAGE = 2;
/** Outlines lit in one pass. More take another pass. */
const PASS_SIZE = 32;
/** Floats per edge: both ends, the size of its shape, and what `isOpenCorner` says of each end. */
const STRIDE = 7;

export interface GlowOutline {
  territory: MultiPolygon;
  fill: string;
  border: string;
}

/* ------------------------------------------------------------------ */
/* Edges                                                               */
/* ------------------------------------------------------------------ */

function worldX(lng: number): number {
  return lng / 360 + 0.5;
}

function worldY(lat: number): number {
  const phi = (Math.min(MAX_LATITUDE, Math.max(-MAX_LATITUDE, lat)) * Math.PI) / 180;
  return 0.5 - Math.asinh(Math.tan(phi)) / (2 * Math.PI);
}

/**
 * How large a ring is on the map, as a share of the world's width. Negative when
 * it runs with its land on the right instead of on the left.
 */
function signedSize(ring: Position[], isHole: boolean): number {
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  let area = 0;
  let [ax = 0, ay = 0] = ring[ring.length - 1] ?? [];
  for (const [x = 0, y = 0] of ring) {
    west = Math.min(west, x);
    east = Math.max(east, x);
    south = Math.min(south, y);
    north = Math.max(north, y);
    area += (x - ax) * (y + ay);
    ax = x;
    ay = y;
  }
  const size = Math.max(worldX(east) - worldX(west), worldY(south) - worldY(north));
  const isCounterClockwise = area < 0;
  return isCounterClockwise === isHole ? -size : size;
}

/** Corners of a line in Web Mercator, leaving out those too close together to matter. */
function toCorners(line: Position[], detail: number): [number, number][] {
  const corners: [number, number][] = [];
  let x = Infinity;
  let y = Infinity;
  for (const [lng = 0, lat = 0] of line) {
    const nextX = worldX(lng);
    const nextY = worldY(lat);
    if (Math.max(Math.abs(nextX - x), Math.abs(nextY - y)) < detail) continue;
    corners.push([nextX, nextY]);
    x = nextX;
    y = nextY;
  }
  return corners;
}

/**
 * Whether the land wraps around a corner. Beyond any other corner lies open ground,
 * even where the nearest edge, taken alone, would place it on the land's side.
 */
function isOpenCorner(
  before: [number, number],
  corner: [number, number],
  after: [number, number],
  landOnLeft: boolean,
): boolean {
  // World y runs south, so a left turn comes out negative.
  const turn =
    (corner[0] - before[0]) * (after[1] - corner[1]) -
    (corner[1] - before[1]) * (after[0] - corner[0]);
  return landOnLeft ? turn >= 0 : turn <= 0;
}

/** Every outline as separate edges in Web Mercator, 0..1 across the world. */
function toEdges(territory: MultiPolygon, detail: number): Float32Array {
  const edges: number[] = [];

  const addLine = (line: Position[], size: number) => {
    const corners = toCorners(line, detail);
    const [first] = corners;
    const last = corners[corners.length - 1];
    if (!first || !last) return;
    const [startLng, startLat] = line[0] ?? [];
    const [endLng, endLat] = line[line.length - 1] ?? [];
    const isClosed = startLng === endLng && startLat === endLat;
    if (isClosed && corners.length > 1 && last[0] === first[0] && last[1] === first[1]) corners.pop();

    const count = corners.length;
    const at = (i: number) => corners[(i + count) % count] ?? first;
    const open = corners.map((corner, i) =>
      Number(
        (isClosed || (i > 0 && i < count - 1)) &&
          isOpenCorner(at(i - 1), corner, at(i + 1), size > 0),
      ),
    );
    for (let i = 0; i < (isClosed ? count : count - 1); i += 1) {
      const [ax, ay] = at(i);
      const [bx, by] = at(i + 1);
      const length = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
      const pieces = Math.max(1, Math.ceil(length / LONGEST_EDGE));
      const dx = (bx - ax) / pieces;
      const dy = (by - ay) / pieces;
      for (let n = 0; n < pieces; n += 1) {
        edges.push(ax + dx * n, ay + dy * n, ax + dx * (n + 1), ay + dy * (n + 1), size);
        edges.push(n === 0 ? (open[i] ?? 0) : 1, n === pieces - 1 ? (open[(i + 1) % count] ?? 0) : 1);
      }
    }
  };

  for (const polygon of territory.coordinates) {
    polygon.forEach((ring, index) => {
      const size = signedSize(ring, index > 0);
      if (Math.abs(size) < detail / 2) return;
      for (const line of openAtDateline(ring)) addLine(line, size);
    });
  }
  return Float32Array.from(edges);
}

function rgb(hex: string): [number, number, number] {
  const digits = /^#([0-9a-f]{6}|[0-9a-f]{3})/i.exec(hex)?.[1] ?? "ffffff";
  const wide = digits.length === 3 ? digits.replace(/./g, "$&$&") : digits;
  const value = Number.parseInt(wide, 16);
  return [(value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

/* ------------------------------------------------------------------ */
/* Shaders                                                             */
/* ------------------------------------------------------------------ */

/**
 * One quad per edge, wide enough for its glow. It stores closeness, 1 on the line
 * and 0 at full reach, in one channel, and repeats it in another on the side where
 * the land is. Blended by maximum the nearest edge wins, so a pixel lies inside
 * the outline where the two agree.
 */
const edgeVertex = ({ vertexShaderPrelude, define }: CustomRenderMethodInput["shaderData"]) => `#version 300 es
${vertexShaderPrelude}
${define}
layout(location = 0) in vec4 a_edge;
layout(location = 1) in float a_size;
layout(location = 2) in vec2 a_open;
uniform vec2 u_viewport;
uniform vec2 u_center;
uniform float u_copy;
uniform float u_reach;
uniform float u_world_px;
out vec2 v_position;
flat out vec2 v_span;
flat out vec2 v_reach;
flat out vec2 v_strength;
flat out float v_land_side;
flat out vec2 v_open;

// How squarely a place faces the camera, compared with the middle of the view.
vec2 facing(vec4 a, vec4 b, vec4 middle) {
  vec2 z = vec2(a.z / a.w, b.z / b.w);
#ifdef GLOBE
  return smoothstep(0.0, 0.3, (1.0 - z) / max(1.0 - middle.z / middle.w, 1e-6));
#else
  return step(z, vec2(1.0));
#endif
}

void main() {
#ifdef GLOBE
  float copy = round(u_center.x - a_edge.x);
#else
  float copy = u_copy;
#endif
  vec4 middle = projectTile(u_center);
  vec4 a = projectTile(a_edge.xy + vec2(copy, 0.0));
  vec4 b = projectTile(a_edge.zw + vec2(copy, 0.0));
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);

  // Ground behind the camera has no place on screen: cut the edge short of it.
  float near = middle.w * 0.05;
  if (a.w < near && b.w < near) return;
  if (a.w < near) a = mix(a, b, (near - a.w) / (b.w - a.w));
  if (b.w < near) b = mix(b, a, (near - b.w) / (a.w - b.w));

  vec2 seen = facing(a, b, middle);
  if (max(seen.x, seen.y) <= 0.0) return;

  vec2 from = (a.xy / a.w * 0.5 + 0.5) * u_viewport;
  vec2 to = (b.xy / b.w * 0.5 + 0.5) * u_viewport;
  v_reach = u_reach * clamp(middle.w / vec2(a.w, b.w), 0.3, 1.6);
  // A speck of an island gets a faint halo, not one many times its size.
  v_strength = seen * clamp(0.4 + 0.6 * abs(a_size) * u_world_px / u_reach, 0.0, 1.0);

  float reach = max(v_reach.x, v_reach.y);
  float len = distance(from, to);
  vec2 along = len > 1e-3 ? (to - from) / len : vec2(1.0, 0.0);
  vec2 across = vec2(-along.y, along.x);
  float side = float(gl_VertexID & 1) * 2.0 - 1.0;
  vec2 corner = (gl_VertexID < 2 ? from - along * reach : to + along * reach) + across * side * reach;
  v_land_side = sign(a_size);
  v_open = a_open;
  v_position = corner - from;
  v_span = to - from;
  gl_Position = vec4(corner / u_viewport * 2.0 - 1.0, 0.0, 1.0);
}`;

const EDGE_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_position;
flat in vec2 v_span;
flat in vec2 v_reach;
flat in vec2 v_strength;
flat in float v_land_side;
flat in vec2 v_open;
out vec4 o_closeness;

void main() {
  float squared = dot(v_span, v_span);
  float along = squared > 0.0 ? dot(v_position, v_span) / squared : 0.0;
  float t = clamp(along, 0.0, 1.0);
  float apart = distance(v_position, v_span * t) / mix(v_reach.x, v_reach.y, t);
  float closeness = max(0.0, 1.0 - apart) * mix(v_strength.x, v_strength.y, t);
  float side = (v_span.x * v_position.y - v_span.y * v_position.x) * v_land_side;
  // Past either end only the corner is near, and it may belong to a spit of land.
  float faces_land = along < 0.0 ? v_open.x : along > 1.0 ? v_open.y : 1.0;
  float inside = side >= 0.0 ? closeness * faces_land : 0.0;
  o_closeness = vec4(closeness, inside, closeness, inside);
}`;

const SCREEN_VERTEX = `#version 300 es
out vec2 v_uv;
void main() {
  v_uv = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0;
  gl_Position = vec4(v_uv * 2.0 - 1.0, 0.0, 1.0);
}`;

/**
 * Turns closeness into light: a wide haze of the fill, a tight rim of the border
 * colour. Where two outlines run together each lights its own side only, or the
 * faction drawn last would claim the whole front.
 */
const SCREEN_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
in vec2 v_uv;
uniform highp sampler2DArray u_closeness;
uniform int u_first;
uniform int u_count;
uniform vec3 u_fill[${PASS_SIZE}];
uniform vec3 u_border[${PASS_SIZE}];
out vec4 o_color;

vec4 over(vec4 below, vec3 color, float alpha) {
  return vec4(color * alpha, alpha) + below * (1.0 - alpha);
}

vec4 lit(vec4 below, int i, float closeness, float share) {
  float rim = clamp((closeness - 0.5) / 0.5, 0.0, 1.0);
  vec4 hazy = over(below, u_fill[i], 0.58 * closeness * closeness * share);
  return over(hazy, u_border[i], 0.68 * rim * rim * share);
}

void main() {
  // x: how close to the outline, y: whether inside it.
  vec2 places[${PASS_SIZE}];
  float inside = 0.0;
  for (int i = 0; i < u_count; i++) {
    int index = u_first + i;
    vec4 page = texture(u_closeness, vec3(v_uv, float(index / ${OUTLINES_PER_PAGE})));
    vec2 place = index % ${OUTLINES_PER_PAGE} == 0 ? page.xy : page.zw;
    if (place.x > 0.0) place.y = smoothstep(0.92, 0.985, place.y / place.x);
    inside = max(inside, place.x * place.y);
    places[i] = place;
  }
  vec4 light = vec4(0.0);
  for (int i = 0; i < u_count; i++) {
    vec2 place = places[i];
    float yielding = 0.9 * smoothstep(-0.1, 0.0, inside - place.x) * (1.0 - place.y);
    if (place.x > 0.0 && place.y < 0.5) light = lit(light, i, place.x, 1.0 - yielding);
  }
  for (int i = 0; i < u_count; i++) {
    vec2 place = places[i];
    if (place.x > 0.0 && place.y >= 0.5) light = lit(light, i, place.x, 1.0);
  }
  o_color = light;
}`;

class Program {
  private readonly locations = new Map<string, WebGLUniformLocation | null>();

  private constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly program: WebGLProgram,
  ) {}

  /** Null when the driver refuses the shader: the map then goes without its glow. */
  static create(gl: WebGL2RenderingContext, vertex: string, fragment: string): Program | null {
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type);
      if (!shader) return null;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (gl.getProgramParameter(program, gl.LINK_STATUS)) return new Program(gl, program);
    gl.deleteProgram(program);
    return null;
  }

  use(): void {
    this.gl.useProgram(this.program);
  }

  at(name: string): WebGLUniformLocation | null {
    let location = this.locations.get(name);
    if (location === undefined) {
      location = this.gl.getUniformLocation(this.program, name);
      this.locations.set(name, location);
    }
    return location;
  }

  delete(): void {
    this.gl.deleteProgram(this.program);
  }
}

/* ------------------------------------------------------------------ */
/* Layer                                                               */
/* ------------------------------------------------------------------ */

interface Shape extends GlowOutline {
  buffer: WebGLBuffer;
  vertices: WebGLVertexArrayObject;
  edges: number;
  /** The zoom level its detail was made for. */
  level: number | null;
}

/** An array of textures, a page for every two outlines. */
interface Target {
  texture: WebGLTexture;
  framebuffer: WebGLFramebuffer;
  width: number;
  height: number;
  pages: number;
}

/**
 * The glow around every front. MapLibre's own blurred lines overshoot at each kink
 * shorter than the line is wide, which turns islands into star bursts, and add up
 * where they overlap. This measures the distance to the nearest outline instead, so
 * the light falls off evenly whatever the shape.
 */
export class GlowLayer implements CustomLayerInterface {
  readonly type = "custom";
  private map: MapLibreMap | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private outlines: ReadonlyMap<FactionId, GlowOutline> = new Map();
  private readonly shapes = new Map<FactionId, Shape>();
  private readonly edgePrograms = new Map<string, Program | null>();
  private screen: Program | null = null;
  private empty: WebGLVertexArrayObject | null = null;
  private target: Target | null = null;

  constructor(readonly id: string) {}

  /** Replaces all outlines. Later ones are drawn over earlier ones. */
  show(outlines: ReadonlyMap<FactionId, GlowOutline>): void {
    this.outlines = new Map(outlines);
    this.map?.triggerRepaint();
  }

  onAdd(map: MapLibreMap, gl: WebGL2RenderingContext): void {
    this.map = map;
    this.gl = gl;
    this.screen = Program.create(gl, SCREEN_VERTEX, SCREEN_FRAGMENT);
    this.empty = gl.createVertexArray();
  }

  onRemove(_map: MapLibreMap, gl: WebGL2RenderingContext): void {
    for (const shape of this.shapes.values()) this.release(gl, shape);
    this.shapes.clear();
    for (const program of this.edgePrograms.values()) program?.delete();
    this.edgePrograms.clear();
    this.screen?.delete();
    this.screen = null;
    gl.deleteVertexArray(this.empty);
    this.empty = null;
    this.dropTarget(gl);
    this.map = null;
    this.gl = null;
  }

  /** Measures closeness to every outline, off screen and at reduced size. */
  prerender(gl: WebGL2RenderingContext, input: CustomRenderMethodInput): void {
    const { map } = this;
    if (!map || gl !== this.gl) return;
    this.syncShapes(gl, map.getZoom());
    if (this.shapes.size === 0) return;
    const program = this.edgeProgram(gl, input.shaderData);
    if (!program) return;

    const { framebuffer, texture, width, height } = this.sizedTarget(gl, 2 * map.getPixelRatio());
    const zoom = map.getZoom();
    const center = map.getCenter();

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.blendEquation(gl.MAX);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    program.use();
    setProjection(gl, program, input);
    gl.uniform2f(program.at("u_viewport"), width, height);
    gl.uniform2f(program.at("u_center"), worldX(center.lng), worldY(center.lat));
    // Both sizes are in pixels of the shrunken target: half a CSS pixel each.
    gl.uniform1f(program.at("u_reach"), (REACH_PX * widthScaleAt(zoom)) / 2);
    gl.uniform1f(program.at("u_world_px"), (TILE_SIZE * 2 ** zoom) / 2);

    const copies = input.shaderData.define.includes("GLOBE") ? [0] : worldCopies(map);
    [...this.shapes.values()].forEach((shape, index) => {
      const isFirst = index % OUTLINES_PER_PAGE === 0;
      if (isFirst) {
        const page = index / OUTLINES_PER_PAGE;
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texture, 0, page);
        gl.colorMask(true, true, true, true);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      if (shape.edges === 0) return;
      gl.colorMask(isFirst, isFirst, !isFirst, !isFirst);
      gl.bindVertexArray(shape.vertices);
      for (const copy of copies) {
        gl.uniform1f(program.at("u_copy"), copy);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, shape.edges);
      }
    });
    gl.colorMask(true, true, true, true);
    gl.blendEquation(gl.FUNC_ADD);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  render(gl: WebGL2RenderingContext): void {
    const { screen, target } = this;
    if (!screen || !target || gl !== this.gl || this.shapes.size === 0) return;
    const shapes = [...this.shapes.values()];
    screen.use();
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(this.empty);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, target.texture);
    gl.uniform1i(screen.at("u_closeness"), 0);
    for (let first = 0; first < shapes.length; first += PASS_SIZE) {
      const lit = shapes.slice(first, first + PASS_SIZE);
      gl.uniform1i(screen.at("u_first"), first);
      gl.uniform1i(screen.at("u_count"), lit.length);
      gl.uniform3fv(screen.at("u_fill"), lit.flatMap(({ fill }) => rgb(fill)));
      gl.uniform3fv(screen.at("u_border"), lit.flatMap(({ border }) => rgb(border)));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    gl.bindVertexArray(null);
  }

  private edgeProgram(
    gl: WebGL2RenderingContext,
    shaderData: CustomRenderMethodInput["shaderData"],
  ): Program | null {
    let program = this.edgePrograms.get(shaderData.variantName);
    if (program === undefined) {
      program = Program.create(gl, edgeVertex(shaderData), EDGE_FRAGMENT);
      this.edgePrograms.set(shaderData.variantName, program);
    }
    return program;
  }

  /** Uploads what changed, and everything once the zoom calls for another level of detail. */
  private syncShapes(gl: WebGL2RenderingContext, zoom: number): void {
    const level = Math.ceil(zoom);
    const detail = DETAIL_PX / (TILE_SIZE * 2 ** level);
    const previous = new Map(this.shapes);
    // Rebuilt in the order given, which is the order they are drawn in.
    this.shapes.clear();
    for (const [id, outline] of this.outlines) {
      const known = previous.get(id);
      previous.delete(id);
      const shape: Shape = known
        ? { ...known, ...outline }
        : { ...outline, ...createEdgeBuffer(gl), edges: 0, level: null };
      if (known?.territory !== outline.territory || shape.level !== level) {
        const edges = toEdges(outline.territory, detail);
        gl.bindBuffer(gl.ARRAY_BUFFER, shape.buffer);
        gl.bufferData(gl.ARRAY_BUFFER, edges, gl.DYNAMIC_DRAW);
        shape.edges = edges.length / STRIDE;
        shape.level = level;
      }
      this.shapes.set(id, shape);
    }
    for (const gone of previous.values()) this.release(gl, gone);
  }

  private release(gl: WebGL2RenderingContext, shape: Shape): void {
    gl.deleteBuffer(shape.buffer);
    gl.deleteVertexArray(shape.vertices);
  }

  private sizedTarget(gl: WebGL2RenderingContext, shrink: number): Target {
    const width = Math.max(1, Math.round(gl.drawingBufferWidth / shrink));
    const height = Math.max(1, Math.round(gl.drawingBufferHeight / shrink));
    const pages = Math.ceil(this.shapes.size / OUTLINES_PER_PAGE);
    const { target } = this;
    if (target && target.width === width && target.height === height && target.pages >= pages) {
      return target;
    }
    this.dropTarget(gl);
    this.target = createTarget(gl, width, height, pages);
    return this.target;
  }

  private dropTarget(gl: WebGL2RenderingContext): void {
    if (!this.target) return;
    gl.deleteTexture(this.target.texture);
    gl.deleteFramebuffer(this.target.framebuffer);
    this.target = null;
  }
}

function createEdgeBuffer(gl: WebGL2RenderingContext): Pick<Shape, "buffer" | "vertices"> {
  const buffer = gl.createBuffer();
  const vertices = gl.createVertexArray();
  const bytes = STRIDE * Float32Array.BYTES_PER_ELEMENT;
  gl.bindVertexArray(vertices);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 4, gl.FLOAT, false, bytes, 0);
  gl.vertexAttribDivisor(0, 1);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 1, gl.FLOAT, false, bytes, 4 * Float32Array.BYTES_PER_ELEMENT);
  gl.vertexAttribDivisor(1, 1);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 2, gl.FLOAT, false, bytes, 5 * Float32Array.BYTES_PER_ELEMENT);
  gl.vertexAttribDivisor(2, 1);
  gl.bindVertexArray(null);
  return { buffer, vertices };
}

function createTarget(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
  pages: number,
): Target {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, width, height, pages);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
  return { texture, framebuffer: gl.createFramebuffer(), width, height, pages };
}

function setProjection(
  gl: WebGL2RenderingContext,
  program: Program,
  { defaultProjectionData: data }: CustomRenderMethodInput,
): void {
  gl.uniformMatrix4fv(program.at("u_projection_matrix"), false, Float32Array.from(data.mainMatrix));
  gl.uniformMatrix4fv(
    program.at("u_projection_fallback_matrix"),
    false,
    Float32Array.from(data.fallbackMatrix),
  );
  gl.uniform4fv(program.at("u_projection_tile_mercator_coords"), data.tileMercatorCoords);
  gl.uniform4fv(program.at("u_projection_clipping_plane"), data.clippingPlane);
  gl.uniform4fv(program.at("u_projection_tile_origin"), data.tileOrigin);
  gl.uniform2fv(program.at("u_projection_tile_origin_position"), data.tileOriginPosition);
  gl.uniform1f(program.at("u_projection_transition"), data.projectionTransition);
}

/** Which repeats of the flat world are in view, as whole-world offsets. */
function worldCopies(map: MapLibreMap): number[] {
  const bounds = map.getBounds();
  const first = Math.floor((bounds.getWest() + 180) / 360);
  const last = Math.floor((bounds.getEast() + 180) / 360);
  const copies: number[] = [];
  for (let copy = Math.max(first, -4); copy <= Math.min(last, 4); copy += 1) copies.push(copy);
  return copies;
}
