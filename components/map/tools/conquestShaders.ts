import type { CustomRenderMethodInput } from "maplibre-gl";
import { FINE } from "@/lib/conquest/grain";

/** Sides a war can have. */
export const MAX_SIDES = 8;

export const COVER_VERTEX = `#version 300 es
layout(location = 0) in vec2 a_point;
uniform mat4 u_matrix;
/** Place of the mesh's origin, and places per unit of the world. */
uniform highp vec3 u_place;
out highp vec2 v_place;
void main() {
  v_place = u_place.xy + a_point * u_place.z;
  vec4 position = u_matrix * vec4(a_point, 0.0, 1.0);
  // Depth plays no part, but it must not cut anything off.
  gl_Position = vec4(position.xy, 0.0, position.w);
}`;

const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
layout(location = 0) out vec4 o_cover;
layout(location = 1) out vec4 o_heat;
`;

/** Where to look, and how much each look counts, for a smooth curve through samples. */
const SPLINE = `
void spline(vec2 at, vec2 size, out vec4 looks, out vec4 weights) {
  vec2 p = at - 0.5;
  vec2 i = floor(p);
  vec2 f = p - i;
  vec2 f2 = f * f;
  vec2 f3 = f2 * f;
  vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 g0 = w0 + w1;
  vec2 g1 = 1.0 - g0;
  looks = vec4((i - 0.5 + w1 / g0) / size, (i + 1.5 + w3 / g1) / size);
  weights = vec4(g0.x * g0.y, g1.x * g0.y, g0.x * g1.y, g1.x * g1.y);
}
`;

/** Offset of the front at a place, in squares of the war at a roughness of one. */
const GRAIN = `
#define FINE_SCALE ${FINE.scale.toFixed(4)}
#define FINE_SHIFT ${FINE.shift.toFixed(4)}
#define FINE_SHARE ${FINE.share.toFixed(4)}
uniform sampler2D u_grain;
uniform float u_grain_span;
vec2 grain(vec2 place, vec2 across, vec2 down) {
  vec2 uv = place / u_grain_span;
  across /= u_grain_span;
  down /= u_grain_span;
  vec2 coarse = textureGrad(u_grain, uv, across, down).rg - 0.50196;
  vec2 fine = textureGrad(u_grain, uv * FINE_SCALE + FINE_SHIFT, across * FINE_SCALE, down * FINE_SCALE).rg - 0.50196;
  return 2.0 * (coarse + fine * FINE_SHARE);
}
`;

export const WAR_FRAGMENT = `${HEADER}
in vec2 v_place;
uniform sampler2DArray u_now;
uniform sampler2DArray u_before;
uniform vec2 u_size;
uniform float u_home;
uniform float u_groups;
uniform int u_sides;
uniform float u_roughness;
uniform vec4 u_class[${MAX_SIDES}];
${SPLINE}
${GRAIN}
vec4 shares(vec4 looks, vec4 weights, float sheet) {
  return textureLod(u_now, vec3(looks.xy, sheet), 0.0) * weights.x
    + textureLod(u_now, vec3(looks.zy, sheet), 0.0) * weights.y
    + textureLod(u_now, vec3(looks.xw, sheet), 0.0) * weights.z
    + textureLod(u_now, vec3(looks.zw, sheet), 0.0) * weights.w;
}

float largest(vec4 v) {
  return max(max(v.x, v.y), max(v.z, v.w));
}

void main() {
  float sheet = u_home * u_groups;
  vec2 across = dFdx(v_place);
  vec2 down = dFdy(v_place);
  vec4 low = textureLod(u_now, vec3(v_place / u_size, sheet), 0.0);
  vec4 high = u_groups > 1.5 ? textureLod(u_now, vec3(v_place / u_size, sheet + 1.0), 0.0) : vec4(0.0);
  // Deep inside somebody's land, as most of the picture is, one look is enough.
  if (max(largest(low), largest(high)) < 0.995) {
    vec4 looks;
    vec4 weights;
    spline(v_place + grain(v_place, across, down) * u_roughness, u_size, looks, weights);
    low = shares(looks, weights, sheet);
    if (u_groups > 1.5) high = shares(looks, weights, sheet + 1.0);
  }
  vec4 low_x = dFdx(low);
  vec4 low_y = dFdy(low);
  vec4 high_x = dFdx(high);
  vec4 high_y = dFdy(high);

  int holder = 0;
  int rival = 1;
  float most = -1.0;
  float next = -1.0;
  for (int i = 0; i < u_sides; i++) {
    float share = i < 4 ? low[i] : high[i - 4];
    if (share > most) {
      next = most;
      rival = holder;
      most = share;
      holder = i;
    } else if (share > next) {
      next = share;
      rival = i;
    }
  }
  vec2 slope = (holder < 4 ? vec2(low_x[holder], low_y[holder]) : vec2(high_x[holder - 4], high_y[holder - 4]))
    - (rival < 4 ? vec2(low_x[rival], low_y[rival]) : vec2(high_x[rival - 4], high_y[rival - 4]));
  // Distance to the front in pixels: the pixel it runs through is shared.
  float apart = (most - next) / max(length(slope), 1e-5);
  float hold = clamp(0.5 + apart, 0.5, 1.0);
  o_cover = u_class[holder] * hold + u_class[rival] * (1.0 - hold);

  vec4 earlier = textureLod(u_before, vec3(v_place / u_size, sheet + float(holder / 4)), 0.0);
  o_heat = vec4(clamp(1.0 - 2.0 * earlier[holder % 4], 0.0, 1.0) * hold);
}`;

export const STILL_FRAGMENT = `${HEADER}
in vec2 v_place;
uniform vec4 u_class;
void main() {
  o_cover = u_class;
  o_heat = vec4(0.0);
}`;

export const ADVANCE_FRAGMENT = `${HEADER}
in vec2 v_place;
uniform sampler2D u_arrival;
uniform vec2 u_size;
uniform float u_roughness;
uniform float u_grain_scale;
uniform float u_flip_at;
uniform vec4 u_from;
uniform vec4 u_to;
uniform float u_warm;
uniform float u_t;
uniform float u_seconds;
/** Seconds since the transition was over. */
uniform float u_since;
${SPLINE}
${GRAIN}
float arrival(vec2 place) {
  vec4 looks;
  vec4 weights;
  spline(place, u_size, looks, weights);
  return texture(u_arrival, looks.xy).r * weights.x
    + texture(u_arrival, looks.zy).r * weights.y
    + texture(u_arrival, looks.xw).r * weights.z
    + texture(u_arrival, looks.zw).r * weights.w;
}

void main() {
  float due;
  float taken;
  if (u_flip_at >= 0.0) {
    due = u_flip_at;
    taken = smoothstep(0.0, 0.25, (u_t - due) * u_seconds);
  } else {
    // Irregular on the way, but exactly the old border at the start and the new one at the end.
    float about = clamp(arrival(v_place), 0.0, 1.0);
    vec2 across = dFdx(v_place) * u_grain_scale;
    vec2 down = dFdy(v_place) * u_grain_scale;
    vec2 offset = grain(v_place * u_grain_scale, across, down) * u_roughness * 4.0 * about * (1.0 - about);
    due = arrival(v_place + offset);
    float slope = max(length(vec2(dFdx(due), dFdy(due))), 1e-6);
    taken = u_t <= 0.0 ? 0.0 : u_t >= 1.0 ? 1.0 : clamp(0.5 + (u_t - due) / slope, 0.0, 1.0);
  }
  o_cover = mix(u_from, u_to, taken);
  float age = (u_t - clamp(due, 0.0, 1.0)) * u_seconds + u_since;
  o_heat = vec4(taken * u_warm * exp(-max(age, 0.0) * 1.7));
}`;

export const SCREEN_VERTEX = `#version 300 es
out vec2 v_uv;
void main() {
  v_uv = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0;
  gl_Position = vec4(v_uv * 2.0 - 1.0, 0.0, 1.0);
}`;

export const BLUR_FRAGMENT = `${HEADER}
in vec2 v_uv;
uniform sampler2D u_cover;
uniform sampler2D u_heat;
uniform vec2 u_step;
uniform float u_offsets[8];
uniform float u_weights[8];
uniform int u_count;
uniform bool u_with_heat;
void main() {
  o_cover = texture(u_cover, v_uv) * u_weights[0];
  o_heat = vec4(0.0);
  if (u_with_heat) o_heat = texture(u_heat, v_uv) * u_weights[0];
  for (int i = 1; i < u_count; i++) {
    vec2 aside = u_step * u_offsets[i];
    o_cover += (texture(u_cover, v_uv + aside) + texture(u_cover, v_uv - aside)) * u_weights[i];
    if (u_with_heat) {
      o_heat += (texture(u_heat, v_uv + aside) + texture(u_heat, v_uv - aside)) * u_weights[i];
    }
  }
}`;

const PAINT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 v_uv;
uniform sampler2D u_cover;
uniform sampler2D u_heat;
uniform sampler2D u_near;
uniform sampler2D u_far;
uniform sampler2D u_far_heat;
uniform vec4 u_painted;
uniform vec3 u_fill[4];
uniform vec3 u_border[4];
uniform float u_opacity;
uniform float u_near_sigma;
uniform float u_far_sigma;
uniform float u_reach;
uniform float u_line;
uniform float u_pixel;
out vec4 o_color;
`;

/** Land as such. What was taken a moment ago is brighter, and settles. */
export const FILL_FRAGMENT = `${PAINT}
void main() {
  vec4 cover = texture(u_cover, v_uv) * u_painted;
  float heat = texture(u_heat, v_uv).r;
  vec4 paint = vec4(0.0);
  for (int i = 0; i < 4; i++) {
    float alpha = (u_opacity + 0.2 * heat) * cover[i];
    paint += vec4(mix(u_fill[i], u_border[i], 0.55 * heat), 1.0) * alpha;
  }
  o_color = paint;
}`;

/**
 * Light along the borders: a wide haze of the fill colour, a tighter rim and a crisp line
 * of the border colour, each inside its own land. Fronts on the move burn brighter.
 */
export const LIGHT_FRAGMENT = `${PAINT}
vec4 over(vec4 below, vec3 color, float alpha) {
  return vec4(color * alpha, alpha) + below * (1.0 - alpha);
}

/** Distance to an edge, positive on the inside, from how far it has faded. */
float depth(float share, float sigma) {
  float p = clamp(share, 0.004, 0.996);
  return sigma * 0.5877 * log(p / (1.0 - p));
}

void main() {
  vec4 far = texture(u_far, v_uv);
  // Far from any border, on land or at sea, there is nothing to light.
  if (max(max(far.r, far.g), max(far.b, far.a)) > 0.996 || far.r + far.g + far.b + far.a < 0.003) {
    o_color = vec4(0.0);
    return;
  }
  vec4 cover = texture(u_cover, v_uv);
  vec4 near = texture(u_near, v_uv);
  float hot = clamp(texture(u_far_heat, v_uv).r * 2.2, 0.0, 1.0);
  vec4 light = vec4(0.0);

  float land = min(1.0, cover.r + cover.g + cover.b + cover.a);
  float around = far.r + far.g + far.b + far.a;
  float closeness = clamp(1.0 + depth(around, u_far_sigma) / u_reach, 0.0, 1.0);
  float glow = clamp((closeness - 0.5) / 0.5, 0.0, 1.0);

  for (int i = 0; i < 4; i++) {
    if (u_painted[i] == 0.0) continue;
    // On neutral ground: the reflection of whoever is near.
    float outside = (1.0 - land) * far[i] / max(around, 1e-4);
    if (outside > 0.0) {
      vec4 seen = over(vec4(0.0), u_fill[i], 0.58 * closeness * closeness);
      seen = over(seen, u_border[i], 0.68 * glow * glow);
      light += seen * outside;
    }
    if (cover[i] <= 0.0) continue;
    float inside = clamp(1.0 - max(depth(far[i], u_far_sigma), 0.0) / u_reach, 0.0, 1.0);
    float rim = clamp((inside - 0.5) / 0.5, 0.0, 1.0);
    vec4 seen = over(vec4(0.0), u_fill[i], 0.58 * inside * inside);
    seen = over(seen, u_border[i], (0.6 + 0.3 * hot) * rim * rim);
    float width = u_line * (0.88 + 0.28 * hot);
    float edge = depth(near[i], u_near_sigma);
    float line = 1.0 - smoothstep(width - 0.55 - u_pixel * 0.5, width + 0.55 + u_pixel * 0.5, edge);
    seen = over(seen, mix(u_border[i], vec3(1.0), 0.1 + 0.42 * hot), line);
    light += seen * cover[i];
  }
  o_color = light;
}`;

/** Wraps the flat layout around the globe. */
export const globeVertex = ({
  vertexShaderPrelude,
  define,
}: CustomRenderMethodInput["shaderData"]) => `#version 300 es
${vertexShaderPrelude}
${define}
layout(location = 0) in vec2 a_point;
uniform vec4 u_window;
out vec2 v_uv;
void main() {
  v_uv = a_point;
  gl_Position = projectTile(u_window.xy + a_point * u_window.zw);
}`;

export const GLOBE_FRAGMENT = `${HEADER}
in vec2 v_uv;
uniform sampler2D u_cover;
uniform sampler2D u_heat;
void main() {
  o_cover = texture(u_cover, v_uv);
  o_heat = texture(u_heat, v_uv);
}`;
