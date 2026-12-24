import type { CustomRenderMethodInput, Map as MapLibreMap } from "maplibre-gl";

/* Shared by the custom layers. */

/** "#rrggbb" to three numbers from 0 to 1. */
export function rgb(hex: string): [number, number, number] {
  const digits = /^#([0-9a-f]{6}|[0-9a-f]{3})/i.exec(hex)?.[1] ?? "ffffff";
  const wide = digits.length === 3 ? digits.replace(/./g, "$&$&") : digits;
  const value = Number.parseInt(wide, 16);
  return [(value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

export class Program {
  private readonly locations = new Map<string, WebGLUniformLocation | null>();

  private constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly program: WebGLProgram,
  ) {}

  /** Null when the driver refuses the shader: the map then goes without its light. */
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

/** What MapLibre's `projectTile` needs to know. */
export function setProjection(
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
export function worldCopies(map: MapLibreMap): number[] {
  const bounds = map.getBounds();
  const first = Math.floor((bounds.getWest() + 180) / 360);
  const last = Math.floor((bounds.getEast() + 180) / 360);
  const copies: number[] = [];
  for (let copy = Math.max(first, -4); copy <= Math.min(last, 4); copy += 1) copies.push(copy);
  return copies;
}
