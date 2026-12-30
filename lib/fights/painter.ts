/*
 * Draws a fight with the flags of whoever is fighting.
 *
 * Every picture of the video has three parts, one below the other: the scene without flags,
 * the light that falls on the flags in it, and which spot of the flag each pixel shows. The
 * last one also tells the two armies apart.
 */

/** Size of the video, and of its parts. As in the script that filmed them. */
export const FIGHT_VIDEO = { width: 1600, height: 1584 } as const;
export const FIGHT_PICTURE = { width: 1600, height: 900 } as const;
/** The rows of the picture in which there are flags. */
const BAND = { top: 272, rows: 448 } as const;

/** A power of two, for flags that stay calm when they are small. */
const FLAG_PX = 64;

const VERTEX = `
attribute vec2 corner;
varying vec2 place;
void main() {
  place = vec2(corner.x, 1.0 - corner.y);
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT = `
precision highp float;
varying vec2 place;
uniform sampler2D sheet;
uniform sampler2D left;
uniform sampler2D right;
uniform float mirrored;
uniform float scale;
uniform float seed;
const vec2 SIZE = vec2(${FIGHT_VIDEO.width}.0, ${FIGHT_VIDEO.height}.0);
const float PICTURE = ${FIGHT_PICTURE.height}.0;
const float TOP = ${BAND.top}.0;
const float ROWS = ${BAND.rows}.0;

float noise(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

void main() {
  vec2 p = (place - 0.5) / scale + 0.5;
  float x = clamp(mirrored > 0.5 ? 1.0 - p.x : p.x, 0.5 / SIZE.x, 1.0 - 0.5 / SIZE.x);
  float y = clamp(p.y * PICTURE, 0.5, PICTURE - 0.5);
  vec3 color = texture2D(sheet, vec2(x, y / SIZE.y)).rgb;

  float row = clamp(y - TOP, 1.0, ROWS - 1.0);
  float inside = step(TOP + 1.0, y) * step(y, TOP + ROWS - 1.0);
  vec3 light = texture2D(sheet, vec2(x, (PICTURE + row) / SIZE.y)).rgb;
  float at = (PICTURE + ROWS + clamp(row * 0.5, 1.0, ROWS * 0.5 - 1.0)) / SIZE.y;
  float half_ = clamp(x * 0.5, 1.0 / SIZE.x, 0.5 - 1.0 / SIZE.x);
  float across = texture2D(sheet, vec2(half_, at)).g;
  float up = texture2D(sheet, vec2(0.5 + half_, at)).g;
  float side = step(0.5, across);
  float u = clamp((across - mix(0.05, 0.55, side)) / 0.40, 0.0, 1.0);
  // A mirrored flag would be wrong.
  vec2 spot = vec2(mirrored > 0.5 ? 1.0 - u : u, 1.0 - up);
  // Sizes of flags differ more than a mipmap could guess from neighbouring pixels.
  vec3 flag = mix(texture2D(left, spot, 0.5).rgb, texture2D(right, spot, 0.5).rgb, side);
  color += max(light - 0.02, 0.0) * 1.02 * flag * inside;

  color += (noise(gl_FragCoord.xy + seed) - 0.5) * 0.035;
  gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}`;

export type Picture = Exclude<TexImageSource, ImageData>;

export interface FightLook {
  isMirrored: boolean;
  scale: number;
  /** Changes with every picture, for the grain. */
  seed: number;
}

export class FightPainter {
  readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGLRenderingContext;
  private readonly program: WebGLProgram;
  private readonly textures: WebGLTexture[];

  /** Null where there is no WebGL. */
  static create(width: number): FightPainter | null {
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width);
    canvas.height = Math.round((width * FIGHT_PICTURE.height) / FIGHT_PICTURE.width);
    const gl = canvas.getContext("webgl", {
      alpha: false,
      antialias: false,
      depth: false,
      // It is drawn onto other canvases, some time after.
      preserveDrawingBuffer: true,
    });
    try {
      return gl && new FightPainter(canvas, gl);
    } catch {
      return null;
    }
  }

  private constructor(canvas: HTMLCanvasElement, gl: WebGLRenderingContext) {
    this.canvas = canvas;
    this.gl = gl;
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, FRAGMENT],
    ] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error("No shader.");
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) ?? "The fight cannot be drawn.");
    }
    this.program = program;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const corner = gl.getAttribLocation(program, "corner");
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
    this.textures = ["sheet", "left", "right"].map((name, unit) => {
      const texture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) {
        gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
      }
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.uniform1i(gl.getUniformLocation(program, name), unit);
      return texture;
    });
  }

  /** The flag of the winner, who comes from the left, and that of the loser. */
  setFlags(flags: readonly [HTMLCanvasElement, HTMLCanvasElement]): void {
    const { gl } = this;
    flags.forEach((flag, i) => {
      gl.activeTexture(gl.TEXTURE1 + i);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, flag);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    });
  }

  draw(picture: Picture, { isMirrored, scale, seed }: FightLook): void {
    const { gl, program, canvas } = this;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, picture);
    const set = (name: string, value: number) =>
      gl.uniform1f(gl.getUniformLocation(program, name), value);
    set("mirrored", isMirrored ? 1 : 0);
    set("scale", scale);
    set("seed", (seed * 61) % 997);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  dispose(): void {
    for (const texture of this.textures) this.gl.deleteTexture(texture);
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

/** A flag as cloth on a sleeve: always the same shape, whatever the country's proportions. */
export function flagCloth(image: HTMLImageElement | null, color: string): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = FLAG_PX;
  canvas.height = FLAG_PX;
  const pen = canvas.getContext("2d");
  if (!pen) return canvas;
  pen.fillStyle = color;
  pen.fillRect(0, 0, FLAG_PX, FLAG_PX);
  pen.imageSmoothingQuality = "high";
  if (image) pen.drawImage(image, 0, 0, FLAG_PX, FLAG_PX);
  return canvas;
}
