import type {
  CustomLayerInterface,
  CustomRenderMethodInput,
  Map as MapLibreMap,
} from "maplibre-gl";
import { TERRITORY_FILL_OPACITY, TERRITORY_LINE_WIDTH } from "@/lib/constants";
import { WarMap, WarMoment } from "@/lib/conquest/flow";
import { GRAIN_SIZE, GRAIN_SPAN, ROUGHNESS, grainPicture } from "@/lib/conquest/grain";
import {
  type AdvanceFrame,
  type ConquestFrame,
  type WarFrame,
  conquestStage,
} from "@/lib/conquest/stage";
import type { AdvanceFilm, ArrivalField, Film, Mesh, WarFilm } from "@/lib/conquest/types";
import { widthScaleAt } from "@/lib/mapStyle";
import { useWarStore } from "@/store/warStore";
import type { FactionId } from "@/types/war";
import {
  ADVANCE_FRAGMENT,
  BLUR_FRAGMENT,
  COVER_VERTEX,
  FILL_FRAGMENT,
  GLOBE_FRAGMENT,
  LIGHT_FRAGMENT,
  MAX_SIDES,
  SCREEN_VERTEX,
  STILL_FRAGMENT,
  WAR_FRAGMENT,
  globeVertex,
} from "./conquestShaders";
import { Program, rgb, setProjection, worldCopies } from "./gl";

/*
 * Draws land that is being conquered. Everything is decided per pixel and per frame:
 *
 * 1. Cover: which owner each pixel belongs to, from exact country shapes and the current
 *    state of the war, one colour channel per owner. A second picture marks land that
 *    was taken a moment ago.
 * 2. Two blurs of it. How far a blurred edge has faded says how far away the edge is, which
 *    gives lines and glows of even width around any shape.
 * 3. Paint: land under the country borders, light above them.
 *
 * Four channels hold four owners. Where there are more, they are drawn three at a time,
 * with the fourth channel for everybody else.
 */

/** How long a square takes to change hands, in seconds either side of its moment. */
const SPREAD_SECONDS = 0.55;
const MIN_SPREAD_TICKS = 3.2;
/** Size of a sample of an arrival field, in squares of a war of the same extent. */
const GRAIN_PER_SAMPLE = 0.5;
/** Blurs, in CSS px at the default zoom: one for the line, one for the glow around it. */
const NEAR_SIGMA = 1.35;
const FAR_SIGMA = 9;
/** The glow is so soft that a quarter of the resolution is plenty. */
const FAR_SHRINK = 4;
const GLOW_REACH = 25;
const MAX_TAPS = 8;
/** Films whose shapes stay on the graphics card. */
const KEPT_FILMS = 4;
const GLOBE_GRID = 72;
/** Pixels of the flat layout behind the globe, as a multiple of those on screen. */
const MAX_FLAT = 1.7;

interface GpuMesh {
  mesh: Mesh;
  vertices: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  count: number;
}

interface GpuWar {
  kind: "war";
  film: WarFilm;
  lands: GpuMesh[];
  now: WarSheet;
  before: WarSheet;
}

interface GpuAdvance {
  kind: "advance";
  film: AdvanceFilm;
  still: { owner: FactionId; mesh: GpuMesh }[];
  moving: {
    from: FactionId | null;
    to: FactionId | null;
    mesh: GpuMesh;
    field: number | null;
    flipAt: number;
  }[];
  fields: WebGLTexture[];
}

/** Cover and heat, drawn together. */
interface Pair {
  framebuffer: WebGLFramebuffer;
  cover: WebGLTexture;
  heat: WebGLTexture;
  width: number;
  height: number;
}

interface TargetSet {
  full: Pair;
  near: Pair;
  nearHalf: Pair;
  far: Pair;
  farHalf: Pair;
}

/** Owners drawn in one go, each with a channel. */
interface Batch {
  channels: (FactionId | null)[];
  hasOthers: boolean;
}

export function planBatches(owners: readonly FactionId[]): Batch[] {
  if (owners.length <= 4) {
    return [{ channels: [0, 1, 2, 3].map((i) => owners[i] ?? null), hasOthers: false }];
  }
  const batches: Batch[] = [];
  for (let i = 0; i < owners.length; i += 3) {
    batches.push({
      channels: [owners[i] ?? null, owners[i + 1] ?? null, owners[i + 2] ?? null, null],
      hasOthers: true,
    });
  }
  return batches;
}

function classOf(batch: Batch, owner: FactionId | null): [number, number, number, number] {
  if (owner === null) return [0, 0, 0, 0];
  const channel = batch.channels.indexOf(owner);
  const at = channel === -1 && batch.hasOthers ? 3 : channel;
  return [Number(at === 0), Number(at === 1), Number(at === 2), Number(at === 3)];
}

/* ------------------------------------------------------------------ */
/* State of a war as textures                                          */
/* ------------------------------------------------------------------ */

/** The shares of `WarMoment` on the graphics card. Only squares that changed are sent. */
class WarSheet {
  readonly texture: WebGLTexture;
  private readonly groups: number;
  private scratch = new Uint8Array(0);

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly map: WarMap,
    private readonly moment: WarMoment,
  ) {
    const { grid, lands } = map.film;
    this.groups = Math.ceil(map.sides / 4);
    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.texture);
    gl.texStorage3D(
      gl.TEXTURE_2D_ARRAY,
      1,
      gl.RGBA8,
      grid.width,
      grid.height,
      lands.length * this.groups,
    );
    for (const [key, value] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ] as const) {
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, key, value);
    }
  }

  update(tick: number): void {
    const { gl, map, moment, groups } = this;
    const { width, height } = map.film.grid;
    const { sides } = map;
    moment.seek(tick);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.texture);
    moment.dirty.forEach((rect, home) => {
      if (!rect) return;
      moment.dirty[home] = null;
      const across = rect.right - rect.left + 1;
      const down = rect.bottom - rect.top + 1;
      const size = across * down * 4;
      if (this.scratch.length < size) this.scratch = new Uint8Array(size);
      for (let group = 0; group < groups; group += 1) {
        const bytes = this.scratch;
        const channels = Math.min(4, sides - group * 4);
        let at = 0;
        for (let y = rect.top; y <= rect.bottom; y += 1) {
          let square = home * width * height + y * width + rect.left;
          for (let x = 0; x < across; x += 1, square += 1, at += 4) {
            const entry = map.entryAt[square]!;
            for (let c = 0; c < 4; c += 1) {
              bytes[at + c] =
                entry === -1 || c >= channels
                  ? 0
                  : Math.round(255 * moment.shares[entry * sides + group * 4 + c]!);
            }
          }
        }
        gl.texSubImage3D(
          gl.TEXTURE_2D_ARRAY,
          0,
          rect.left,
          rect.top,
          home * groups + group,
          across,
          down,
          1,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          bytes,
        );
      }
    });
  }

  delete(): void {
    this.gl.deleteTexture(this.texture);
  }
}

/* ------------------------------------------------------------------ */
/* Renderer                                                            */
/* ------------------------------------------------------------------ */

type ProgramName = "war" | "still" | "advance" | "blur" | "fill" | "light" | "resample";

class Renderer {
  private readonly programs = new Map<string, Program | null>();
  private readonly films = new Map<Film, GpuWar | GpuAdvance>();
  private readonly empty: WebGLVertexArrayObject;
  private readonly grain: WebGLTexture;
  private multisample: {
    framebuffer: WebGLFramebuffer;
    buffers: WebGLRenderbuffer[];
    width: number;
    height: number;
  } | null = null;
  private targets: TargetSet[] = [];
  /** The world laid out flat, before it is wrapped around the globe. */
  private flat: Pair | null = null;
  private globeMesh: {
    vertices: WebGLVertexArrayObject;
    buffer: WebGLBuffer;
    count: number;
  } | null = null;
  private batches: Batch[] = [];
  /** Whether the last `prepare` left something to paint. */
  isDrawn = false;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly map: MapLibreMap,
  ) {
    this.empty = gl.createVertexArray();
    this.grain = gl.createTexture();
    unpackPlainly(gl);
    gl.bindTexture(gl.TEXTURE_2D, this.grain);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RG8,
      GRAIN_SIZE,
      GRAIN_SIZE,
      0,
      gl.RG,
      gl.UNSIGNED_BYTE,
      grainPicture(),
    );
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /** Whether the driver takes all shaders. Without them the ordinary layers do the work. */
  get works(): boolean {
    const names: ProgramName[] = ["war", "still", "advance", "blur", "fill", "light"];
    return names.every((name) => this.program(name) !== null);
  }

  private program(
    name: ProgramName,
    globe?: CustomRenderMethodInput["shaderData"],
  ): Program | null {
    const key = globe ? `${name}/${globe.variantName}` : name;
    let program = this.programs.get(key);
    if (program === undefined) {
      const { gl } = this;
      switch (name) {
        case "war":
          program = Program.create(gl, COVER_VERTEX, WAR_FRAGMENT);
          break;
        case "still":
          program = Program.create(gl, COVER_VERTEX, STILL_FRAGMENT);
          break;
        case "advance":
          program = Program.create(gl, COVER_VERTEX, ADVANCE_FRAGMENT);
          break;
        case "blur":
          program = Program.create(gl, SCREEN_VERTEX, BLUR_FRAGMENT);
          break;
        case "fill":
          program = Program.create(gl, SCREEN_VERTEX, FILL_FRAGMENT);
          break;
        case "light":
          program = Program.create(gl, SCREEN_VERTEX, LIGHT_FRAGMENT);
          break;
        case "resample":
          program = globe ? Program.create(gl, globeVertex(globe), GLOBE_FRAGMENT) : null;
      }
      this.programs.set(key, program);
    }
    return program;
  }

  /* ---------------------------- pictures ---------------------------- */

  prepare(frame: ConquestFrame, input: CustomRenderMethodInput): void {
    const { gl } = this;
    this.isDrawn = false;
    unpackPlainly(gl);
    const film = this.load(frame.film);
    const previous = "previous" in frame && frame.previous ? this.load(frame.previous.film) : null;
    if (film.kind === "war" && !("previous" in frame)) {
      film.now.update(frame.tick);
      film.before.update(frame.before);
    }
    this.forget(film, previous);

    const owners = ownersOf(frame);
    this.batches = planBatches(owners);
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;
    this.fitTargets(width, height);

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.CULL_FACE);
    gl.colorMask(true, true, true, true);
    gl.clearColor(0, 0, 0, 0);

    const isGlobe = input.shaderData.define.includes("GLOBE");
    this.batches.forEach((batch, i) => {
      const { full } = this.targets[i]!;
      if (isGlobe) {
        const view = globeView(this.map);
        const size = { width: view.width, height: view.height };
        this.flat = this.fitPair(this.flat, size.width, size.height);
        const window = flatMatrix(view);
        const matrices = [-1, 0, 1].map((copy) => shifted(window, copy, 0));
        this.cover(frame, film, previous, batch, matrices, this.flat);
        this.resample(input, view, this.flat, full);
      } else {
        const world = input.defaultProjectionData.mainMatrix;
        // One more to the west: a war across the date line runs on past the world's edge.
        const [first = 0, ...others] = worldCopies(this.map);
        const matrices = [first - 1, first, ...others].map((copy) => shifted(world, copy, 0));
        this.cover(frame, film, previous, batch, matrices, full);
      }
      this.blur(this.targets[i]!);
    });
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.isDrawn = true;
  }

  /** Who owns each pixel, and what was taken just now. */
  private cover(
    frame: ConquestFrame,
    film: GpuWar | GpuAdvance,
    previous: GpuWar | GpuAdvance | null,
    batch: Batch,
    matrices: number[][],
    into: Pair,
  ): void {
    const { gl } = this;
    const { width, height } = into;
    this.fitMultisample(width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.multisample!.framebuffer);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    // Neighbours share their edges exactly, so their shares of an edge pixel add up to one.
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (const matrix of matrices) {
      if (film.kind === "war") this.coverWar(film, batch, matrix);
      else {
        this.coverAdvance(film, frame as AdvanceFrame, batch, matrix);
        const earlier = (frame as AdvanceFrame).previous;
        if (previous?.kind === "advance" && earlier) {
          this.coverAfterglow(previous, frame as AdvanceFrame, earlier.seconds, matrix);
        }
      }
    }
    for (const attachment of [0, 1]) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.multisample!.framebuffer);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, into.framebuffer);
      gl.readBuffer(gl.COLOR_ATTACHMENT0 + attachment);
      gl.drawBuffers(
        attachment === 0 ? [gl.COLOR_ATTACHMENT0, gl.NONE] : [gl.NONE, gl.COLOR_ATTACHMENT1],
      );
      gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    }
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, into.framebuffer);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
  }

  private coverWar({ film, lands, now, before }: GpuWar, batch: Batch, world: number[]): void {
    const { gl } = this;
    const program = this.program("war")!;
    program.use();
    bindTexture(gl, 0, gl.TEXTURE_2D_ARRAY, now.texture);
    bindTexture(gl, 1, gl.TEXTURE_2D_ARRAY, before.texture);
    bindTexture(gl, 2, gl.TEXTURE_2D, this.grain);
    gl.uniform1i(program.at("u_now"), 0);
    gl.uniform1i(program.at("u_before"), 1);
    gl.uniform1i(program.at("u_grain"), 2);
    const { grid } = film;
    gl.uniform2f(program.at("u_size"), grid.width, grid.height);
    gl.uniform1f(program.at("u_groups"), Math.ceil(film.sides.length / 4));
    gl.uniform1i(program.at("u_sides"), film.sides.length);
    gl.uniform1f(program.at("u_roughness"), ROUGHNESS);
    gl.uniform1f(program.at("u_grain_span"), GRAIN_SPAN);
    const classes = Array.from({ length: MAX_SIDES }, (_, s) =>
      classOf(batch, film.sides[s] ?? null),
    );
    gl.uniform4fv(program.at("u_class"), classes.flat());
    lands.forEach((land, home) => {
      const [x, y] = land.mesh.origin;
      gl.uniform1f(program.at("u_home"), home);
      gl.uniform3f(
        program.at("u_place"),
        (x - grid.x) / grid.cell,
        (y - grid.y) / grid.cell,
        1 / grid.cell,
      );
      this.draw(program, land, world);
    });
  }

  private coverAdvance(film: GpuAdvance, frame: AdvanceFrame, batch: Batch, world: number[]): void {
    const { gl } = this;
    const still = this.program("still")!;
    still.use();
    for (const { owner, mesh } of film.still) {
      gl.uniform4fv(still.at("u_class"), classOf(batch, owner));
      this.draw(still, mesh, world);
    }
    this.sweep(film, world, (program, land) => {
      gl.uniform4fv(program.at("u_from"), classOf(batch, land.from));
      gl.uniform4fv(program.at("u_to"), classOf(batch, land.to));
      gl.uniform1f(program.at("u_warm"), land.to === null ? 0 : 1);
      gl.uniform1f(program.at("u_t"), frame.t);
      gl.uniform1f(program.at("u_seconds"), frame.seconds);
      gl.uniform1f(program.at("u_since"), 0);
    });
  }

  /** Land taken at the end of the transition before cools down during this one. */
  private coverAfterglow(
    film: GpuAdvance,
    frame: AdvanceFrame,
    seconds: number,
    world: number[],
  ): void {
    const { gl } = this;
    const since = frame.t * frame.seconds;
    if (since > 4) return;
    this.sweep(film, world, (program, land) => {
      gl.uniform4f(program.at("u_from"), 0, 0, 0, 0);
      gl.uniform4f(program.at("u_to"), 0, 0, 0, 0);
      gl.uniform1f(program.at("u_warm"), land.to === null ? 0 : 1);
      gl.uniform1f(program.at("u_t"), 1);
      gl.uniform1f(program.at("u_seconds"), seconds);
      gl.uniform1f(program.at("u_since"), since);
    });
  }

  private sweep(
    film: GpuAdvance,
    world: number[],
    setUp: (program: Program, land: GpuAdvance["moving"][number]) => void,
  ): void {
    const { gl } = this;
    const program = this.program("advance")!;
    program.use();
    bindTexture(gl, 2, gl.TEXTURE_2D, this.grain);
    gl.uniform1i(program.at("u_grain"), 2);
    gl.uniform1i(program.at("u_arrival"), 0);
    gl.uniform1f(program.at("u_grain_span"), GRAIN_SPAN);
    for (const land of film.moving) {
      setUp(program, land);
      const { mesh, field } = land;
      const [x, y] = mesh.mesh.origin;
      const info = field === null ? null : film.film.fields[field]!;
      gl.uniform1f(program.at("u_flip_at"), info ? -1 : land.flipAt);
      if (info) {
        bindTexture(gl, 0, gl.TEXTURE_2D, film.fields[field!]!);
        gl.uniform2f(program.at("u_size"), info.width, info.height);
        gl.uniform3f(
          program.at("u_place"),
          (x - info.x) / info.step + 0.5,
          (y - info.y) / info.step + 0.5,
          1 / info.step,
        );
        gl.uniform1f(program.at("u_roughness"), ROUGHNESS / GRAIN_PER_SAMPLE);
        gl.uniform1f(program.at("u_grain_scale"), GRAIN_PER_SAMPLE);
      } else {
        bindTexture(gl, 0, gl.TEXTURE_2D, this.grain);
        gl.uniform2f(program.at("u_size"), 1, 1);
        gl.uniform3f(program.at("u_place"), 0, 0, 0);
        gl.uniform1f(program.at("u_roughness"), 0);
        gl.uniform1f(program.at("u_grain_scale"), 1);
      }
      this.draw(program, mesh, world);
    }
  }

  private draw(program: Program, { mesh, vertices, count }: GpuMesh, world: number[]): void {
    if (count === 0) return;
    const { gl } = this;
    const matrix = shifted(world, mesh.origin[0], mesh.origin[1]);
    gl.uniformMatrix4fv(program.at("u_matrix"), false, Float32Array.from(matrix));
    gl.bindVertexArray(vertices);
    gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0);
  }

  /** From the flat layout onto the globe, as seen on screen. */
  private resample(input: CustomRenderMethodInput, view: FlatView, from: Pair, into: Pair): void {
    const { gl } = this;
    const program = this.program("resample", input.shaderData);
    gl.bindFramebuffer(gl.FRAMEBUFFER, into.framebuffer);
    gl.viewport(0, 0, into.width, into.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!program) return;
    this.globeMesh ??= createGlobeMesh(gl);
    gl.disable(gl.BLEND);
    program.use();
    setProjection(gl, program, input);
    gl.uniform4f(program.at("u_window"), view.x, view.y, view.across, view.down);
    bindTexture(gl, 0, gl.TEXTURE_2D, from.cover);
    bindTexture(gl, 1, gl.TEXTURE_2D, from.heat);
    gl.uniform1i(program.at("u_cover"), 0);
    gl.uniform1i(program.at("u_heat"), 1);
    gl.bindVertexArray(this.globeMesh.vertices);
    gl.drawElements(gl.TRIANGLES, this.globeMesh.count, gl.UNSIGNED_SHORT, 0);
  }

  private blur({ full, near, nearHalf, far, farHalf }: TargetSet): void {
    const { gl } = this;
    const program = this.program("blur")!;
    const scale = widthScaleAt(this.map.getZoom());
    gl.disable(gl.BLEND);
    program.use();
    gl.uniform1i(program.at("u_cover"), 0);
    gl.uniform1i(program.at("u_heat"), 1);
    gl.bindVertexArray(this.empty);
    const pass = (
      from: Pick<Pair, "cover" | "heat">,
      into: Pair,
      sigma: number,
      x: number,
      y: number,
      withHeat: boolean,
    ) => {
      const { offsets, weights, count } = gaussian(sigma);
      gl.bindFramebuffer(gl.FRAMEBUFFER, into.framebuffer);
      gl.viewport(0, 0, into.width, into.height);
      bindTexture(gl, 0, gl.TEXTURE_2D, from.cover);
      bindTexture(gl, 1, gl.TEXTURE_2D, from.heat);
      gl.uniform2f(program.at("u_step"), x / into.width, y / into.height);
      gl.uniform1fv(program.at("u_offsets"), offsets);
      gl.uniform1fv(program.at("u_weights"), weights);
      gl.uniform1i(program.at("u_count"), count);
      gl.uniform1i(program.at("u_with_heat"), withHeat ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    // Sizes of the shrunken pictures are in CSS px and quarters of them.
    pass(full, nearHalf, NEAR_SIGMA * scale, 1, 0, false);
    pass(nearHalf, near, NEAR_SIGMA * scale, 0, 1, false);
    const start = { cover: near.cover, heat: full.heat };
    pass(start, farHalf, (FAR_SIGMA * scale) / FAR_SHRINK, 1, 0, true);
    pass(farHalf, far, (FAR_SIGMA * scale) / FAR_SHRINK, 0, 1, true);
  }

  /* ------------------------------ paint ------------------------------ */

  paint(layer: "fill" | "light"): void {
    const { gl, map } = this;
    if (!this.isDrawn) return;
    const program = this.program(layer)!;
    const factions = new Map(useWarStore.getState().factions.map((f) => [f.id, f]));
    const scale = widthScaleAt(map.getZoom());
    program.use();
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.empty);
    gl.uniform1i(program.at("u_cover"), 0);
    gl.uniform1i(program.at("u_heat"), 1);
    gl.uniform1i(program.at("u_near"), 2);
    gl.uniform1i(program.at("u_far"), 3);
    gl.uniform1i(program.at("u_far_heat"), 4);
    gl.uniform1f(program.at("u_opacity"), TERRITORY_FILL_OPACITY);
    gl.uniform1f(program.at("u_near_sigma"), NEAR_SIGMA * scale);
    gl.uniform1f(program.at("u_far_sigma"), FAR_SIGMA * scale);
    gl.uniform1f(program.at("u_reach"), GLOW_REACH * scale);
    gl.uniform1f(program.at("u_line"), TERRITORY_LINE_WIDTH * scale);
    gl.uniform1f(program.at("u_pixel"), 1 / map.getPixelRatio());
    this.batches.forEach((batch, i) => {
      const { full, near, far } = this.targets[i]!;
      const painted = batch.channels.map((id) => (id === null ? undefined : factions.get(id)));
      bindTexture(gl, 0, gl.TEXTURE_2D, full.cover);
      bindTexture(gl, 1, gl.TEXTURE_2D, full.heat);
      bindTexture(gl, 2, gl.TEXTURE_2D, near.cover);
      bindTexture(gl, 3, gl.TEXTURE_2D, far.cover);
      bindTexture(gl, 4, gl.TEXTURE_2D, far.heat);
      gl.uniform4fv(
        program.at("u_painted"),
        painted.map((f) => (f ? 1 : 0)),
      );
      gl.uniform3fv(
        program.at("u_fill"),
        painted.flatMap((f) => rgb(f?.fill ?? "#000000")),
      );
      gl.uniform3fv(
        program.at("u_border"),
        painted.flatMap((f) => rgb(f?.border ?? "#000000")),
      );
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    });
    for (let unit = 0; unit < 5; unit += 1) bindTexture(gl, unit, gl.TEXTURE_2D, null);
    gl.bindVertexArray(null);
  }

  /* ----------------------------- storage ----------------------------- */

  private load(film: Film): GpuWar | GpuAdvance {
    const known = this.films.get(film);
    if (known) {
      this.films.delete(film);
      this.films.set(film, known);
      return known;
    }
    const { gl } = this;
    let loaded: GpuWar | GpuAdvance;
    if (film.kind === "war") {
      const map = new WarMap(film);
      const spread = spreadOf(film);
      loaded = {
        kind: "war",
        film,
        lands: film.lands.map((mesh) => uploadMesh(gl, mesh)),
        now: new WarSheet(gl, map, new WarMoment(map, spread)),
        before: new WarSheet(gl, map, new WarMoment(map, spread)),
      };
    } else {
      loaded = {
        kind: "advance",
        film,
        still: film.still.map(({ owner, mesh }) => ({ owner, mesh: uploadMesh(gl, mesh) })),
        moving: film.moving.map((land) => ({ ...land, mesh: uploadMesh(gl, land.mesh) })),
        fields: film.fields.map((field) => uploadField(gl, field)),
      };
    }
    this.films.set(film, loaded);
    return loaded;
  }

  private forget(...inUse: (GpuWar | GpuAdvance | null)[]): void {
    for (const [film, loaded] of this.films) {
      if (this.films.size <= KEPT_FILMS) return;
      if (inUse.includes(loaded)) continue;
      this.films.delete(film);
      this.release(loaded);
    }
  }

  private release(film: GpuWar | GpuAdvance): void {
    const { gl } = this;
    const drop = ({ vertices, buffers }: GpuMesh) => {
      gl.deleteVertexArray(vertices);
      for (const buffer of buffers) gl.deleteBuffer(buffer);
    };
    if (film.kind === "war") {
      film.lands.forEach(drop);
      film.now.delete();
      film.before.delete();
      return;
    }
    for (const { mesh } of film.still) drop(mesh);
    for (const { mesh } of film.moving) drop(mesh);
    for (const texture of film.fields) gl.deleteTexture(texture);
  }

  private fitTargets(width: number, height: number): void {
    const ratio = Math.max(1, this.map.getPixelRatio());
    const nearWidth = Math.max(1, Math.round(width / ratio));
    const nearHeight = Math.max(1, Math.round(height / ratio));
    const farWidth = Math.max(1, Math.round(nearWidth / FAR_SHRINK));
    const farHeight = Math.max(1, Math.round(nearHeight / FAR_SHRINK));
    while (this.targets.length > this.batches.length) this.dropTargets(this.targets.pop()!);
    for (let i = 0; i < this.batches.length; i += 1) {
      const known = this.targets[i];
      this.targets[i] = {
        full: this.fitPair(known?.full ?? null, width, height),
        near: this.fitPair(known?.near ?? null, nearWidth, nearHeight),
        nearHalf: this.fitPair(known?.nearHalf ?? null, nearWidth, nearHeight),
        far: this.fitPair(known?.far ?? null, farWidth, farHeight),
        farHalf: this.fitPair(known?.farHalf ?? null, farWidth, farHeight),
      };
    }
  }

  private dropTargets(set: TargetSet): void {
    for (const pair of Object.values(set) as Pair[]) this.dropPair(pair);
  }

  private dropPair(pair: Pair): void {
    this.gl.deleteFramebuffer(pair.framebuffer);
    this.gl.deleteTexture(pair.cover);
    this.gl.deleteTexture(pair.heat);
  }

  private fitPair(known: Pair | null, width: number, height: number): Pair {
    if (known && known.width === width && known.height === height) return known;
    if (known) this.dropPair(known);
    const { gl } = this;
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    const [cover, heat] = [gl.RGBA8, gl.R8].map((format, i) => {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, texture, 0);
      return texture;
    }) as [WebGLTexture, WebGLTexture];
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return { framebuffer, cover, heat, width, height };
  }

  private fitMultisample(width: number, height: number): void {
    const known = this.multisample;
    if (known && known.width === width && known.height === height) return;
    this.dropMultisample();
    const { gl } = this;
    // On a dense screen half as many samples look just as smooth.
    const wanted = this.map.getPixelRatio() >= 1.75 ? 2 : 4;
    const samples = Math.min(wanted, gl.getParameter(gl.MAX_SAMPLES) as number);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    const buffers = [gl.RGBA8, gl.R8].map((format, i) => {
      const buffer = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, width, height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.RENDERBUFFER, buffer);
      return buffer;
    });
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    this.multisample = { framebuffer, buffers, width, height };
  }

  private dropMultisample(): void {
    if (!this.multisample) return;
    this.gl.deleteFramebuffer(this.multisample.framebuffer);
    for (const buffer of this.multisample.buffers) this.gl.deleteRenderbuffer(buffer);
    this.multisample = null;
  }

  dispose(): void {
    const { gl } = this;
    for (const film of this.films.values()) this.release(film);
    this.films.clear();
    for (const set of this.targets) this.dropTargets(set);
    this.targets = [];
    if (this.flat) this.dropPair(this.flat);
    this.dropMultisample();
    if (this.globeMesh) {
      gl.deleteVertexArray(this.globeMesh.vertices);
      gl.deleteBuffer(this.globeMesh.buffer);
    }
    for (const program of this.programs.values()) program?.delete();
    gl.deleteTexture(this.grain);
    gl.deleteVertexArray(this.empty);
  }

  /** Frees everything that belongs to a film, once none is shown. */
  rest(): void {
    this.isDrawn = false;
    for (const film of this.films.values()) this.release(film);
    this.films.clear();
  }
}

/** Ticks either side of its moment that a square takes to change hands. */
export function spreadOf(film: WarFilm): number {
  const ticks = film.ticks[film.ticks.length - 1] ?? 1;
  return Math.max(MIN_SPREAD_TICKS, (ticks * SPREAD_SECONDS) / Math.max(1, film.seconds));
}

function ownersOf(frame: ConquestFrame): FactionId[] {
  if (!("previous" in frame)) return (frame as WarFrame).film.sides;
  const owners = new Set<FactionId>();
  for (const { owner } of frame.film.still) owners.add(owner);
  for (const { from, to } of frame.film.moving) {
    if (from !== null) owners.add(from);
    if (to !== null) owners.add(to);
  }
  return [...owners];
}

function bindTexture(
  gl: WebGL2RenderingContext,
  unit: number,
  target: GLenum,
  texture: WebGLTexture | null,
): void {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(target, texture);
}

/** MapLibre uploads images flipped or premultiplied at times, and leaves it that way. */
function unpackPlainly(gl: WebGL2RenderingContext): void {
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.activeTexture(gl.TEXTURE0);
}

function uploadMesh(gl: WebGL2RenderingContext, mesh: Mesh): GpuMesh {
  const vertices = gl.createVertexArray();
  const points = gl.createBuffer();
  const triangles = gl.createBuffer();
  gl.bindVertexArray(vertices);
  gl.bindBuffer(gl.ARRAY_BUFFER, points);
  gl.bufferData(gl.ARRAY_BUFFER, mesh.points, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, triangles);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.triangles, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return { mesh, vertices, buffers: [points, triangles], count: mesh.triangles.length };
}

function uploadField(gl: WebGL2RenderingContext, field: ArrivalField): WebGLTexture {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  // Half precision: finer than a frame, and every device can blend between samples of it.
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.R16F,
    field.width,
    field.height,
    0,
    gl.RED,
    gl.FLOAT,
    field.value,
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return texture;
}

/** Column-major `matrix * translate(x, y)`, in double precision. */
function shifted(matrix: ArrayLike<number>, x: number, y: number): number[] {
  const out = Array.from(matrix);
  for (let row = 0; row < 4; row += 1) {
    out[12 + row] = matrix[12 + row]! + matrix[row]! * x + matrix[4 + row]! * y;
  }
  return out;
}

/** Offsets that let the graphics card average two neighbours per look. */
function gaussian(sigma: number): { offsets: Float32Array; weights: Float32Array; count: number } {
  const reach = Math.min(2 * (MAX_TAPS - 1), Math.max(1, Math.ceil(sigma * 2.6)));
  const weightAt = (i: number) => (i > reach ? 0 : Math.exp(-(i * i) / (2 * sigma * sigma)));
  const offsets = new Float32Array(MAX_TAPS);
  const weights = new Float32Array(MAX_TAPS);
  weights[0] = weightAt(0);
  let sum = weights[0];
  let count = 1;
  for (let i = 1; i <= reach && count < MAX_TAPS; i += 2) {
    const pair = weightAt(i) + weightAt(i + 1);
    offsets[count] = i + weightAt(i + 1) / pair;
    weights[count] = pair;
    sum += 2 * pair;
    count += 1;
  }
  for (let i = 0; i < count; i += 1) weights[i]! /= sum;
  return { offsets, weights, count };
}

/* ------------------------------------------------------------------ */
/* Globe                                                               */
/* ------------------------------------------------------------------ */

/** The part of the flat world that is laid out before it is wrapped around the globe. */
interface FlatView {
  x: number;
  y: number;
  across: number;
  down: number;
  width: number;
  height: number;
}

function globeView(map: MapLibreMap): FlatView {
  const center = map.getCenter();
  const { clientWidth, clientHeight } = map.getContainer();
  const world = 512 * 2 ** map.getZoom();
  // Towards the limb a screen covers more of the flat world than in its middle, but never
  // more than the near side. Close to a pole that is every meridian.
  const reach = (Math.hypot(clientWidth, clientHeight) / world) * 0.95;
  const across = 2 * Math.min(Math.abs(center.lat) > 40 ? 0.5 : 0.3, reach);
  const phi = (Math.min(85, Math.max(-85, center.lat)) * Math.PI) / 180;
  const middle = 0.5 - Math.asinh(Math.tan(phi)) / (2 * Math.PI);
  const y = Math.max(0, middle - Math.min(0.5, reach));
  const down = Math.min(1, middle + Math.min(0.5, reach)) - y;
  const ratio = map.getPixelRatio();
  const wanted = world * ratio;
  // Not much more than the screen itself holds, however far out the camera is.
  const limit = Math.sqrt(
    (clientWidth * clientHeight * ratio * ratio * MAX_FLAT) / (across * down),
  );
  const detail = Math.min(wanted, limit);
  return {
    x: center.lng / 360 + 0.5 - across / 2,
    y,
    across,
    down,
    width: Math.max(1, Math.round(detail * across)),
    height: Math.max(1, Math.round(detail * down)),
  };
}

/** Lays the view out over the whole target, north at row 0. */
function flatMatrix({ x, y, across, down }: FlatView): number[] {
  const sx = 2 / across;
  const sy = 2 / down;
  return [sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, 1, 0, -x * sx - 1, -y * sy - 1, 0, 1];
}

function createGlobeMesh(gl: WebGL2RenderingContext) {
  const vertices = gl.createVertexArray();
  const points = gl.createBuffer();
  const buffer = gl.createBuffer();
  const side = GLOBE_GRID + 1;
  const coords = new Float32Array(side * side * 2);
  for (let j = 0; j < side; j += 1) {
    for (let i = 0; i < side; i += 1) {
      coords.set([i / GLOBE_GRID, j / GLOBE_GRID], (j * side + i) * 2);
    }
  }
  const triangles = new Uint16Array(GLOBE_GRID * GLOBE_GRID * 6);
  for (let j = 0; j < GLOBE_GRID; j += 1) {
    for (let i = 0; i < GLOBE_GRID; i += 1) {
      const a = j * side + i;
      triangles.set([a, a + 1, a + side, a + 1, a + side + 1, a + side], (j * GLOBE_GRID + i) * 6);
    }
  }
  gl.bindVertexArray(vertices);
  gl.bindBuffer(gl.ARRAY_BUFFER, points);
  gl.bufferData(gl.ARRAY_BUFFER, coords, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, triangles, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return { vertices, buffer, count: triangles.length };
}

/* ------------------------------------------------------------------ */
/* Layers                                                              */
/* ------------------------------------------------------------------ */

/**
 * The two layers it takes: `fill` goes under the country borders and `light` above them.
 * Both paint from the same pictures, which `fill` makes before anything is drawn.
 */
export function createConquestLayers(ids: { fill: string; light: string }): {
  fill: CustomLayerInterface;
  light: CustomLayerInterface;
} {
  let renderer: Renderer | null = null;
  let map: MapLibreMap | null = null;
  let stopListening: (() => void) | null = null;

  const fill: CustomLayerInterface = {
    id: ids.fill,
    type: "custom",
    onAdd(owner, gl) {
      map = owner;
      renderer = new Renderer(gl as WebGL2RenderingContext, owner);
      conquestStage.setState({ isReady: renderer.works });
      stopListening = conquestStage.subscribe((state, before) => {
        if (state.frame !== before.frame) map?.triggerRepaint();
      });
    },
    onRemove() {
      stopListening?.();
      renderer?.dispose();
      renderer = null;
      map = null;
      conquestStage.setState({ isReady: false });
    },
    prerender(_gl, input) {
      const { frame } = conquestStage.getState();
      if (!renderer) return;
      if (frame) renderer.prepare(frame, input);
      else if (renderer.isDrawn) renderer.rest();
    },
    render() {
      renderer?.paint("fill");
    },
  };
  const light: CustomLayerInterface = {
    id: ids.light,
    type: "custom",
    render() {
      renderer?.paint("light");
    },
  };
  return { fill, light };
}
