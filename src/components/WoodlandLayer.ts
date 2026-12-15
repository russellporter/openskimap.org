import {
  MercatorCoordinate,
  type CustomLayerInterface,
  type CustomRenderMethodInput,
  type Map,
} from "maplibre-gl";

const pointSize = 4;
export const woodlandMinZoom = 13.5;
const fullZoom = 15.5;
const heightMapSize = 1024;
// A 57-vertex mesh stays under a million submitted vertices per frame.
const maxInstances = 16000;

// The worker sorts seeds in ascending order. Use the first omitted seed
// as the fade threshold so the cutoff follows the draw budget.
export function woodlandDrawRange(points: Float32Array, density: number) {
  const total = points.length / pointSize;
  let count = 0;
  let end = Math.min(total, maxInstances);
  if (end < total) density = Math.min(density, points[end * pointSize + 3]);
  while (count < end) {
    const middle = Math.floor((count + end) / 2);
    if (points[middle * pointSize + 3] < density) count = middle + 1;
    else end = middle;
  }
  return { count, density };
}

function coniferMesh() {
  const vertices: number[] = [];
  function cone(
    bottom: number,
    top: number,
    radius: number,
    angle: number,
    tint: number,
    faces: number,
  ) {
    for (let i = 0; i < faces; i++) {
      const a = angle + (i * 2 * Math.PI) / faces;
      const b = angle + ((i + 1) * 2 * Math.PI) / faces;
      const normal = [Math.cos((a + b) / 2), Math.sin((a + b) / 2), 0.32, tint];
      vertices.push(
        Math.cos(a) * radius,
        Math.sin(a) * radius,
        bottom,
        ...normal,
        0,
        0,
        top,
        ...normal,
        Math.cos(b) * radius,
        Math.sin(b) * radius,
        bottom,
        ...normal,
      );
    }
  }
  cone(0.08, 0.76, 1, 0, 0.77, 5);
  cone(0.34, 0.89, 0.84, 0.6, 0.95, 5);
  cone(0.58, 1.04, 0.59, 0.19, 1.13, 5);
  cone(-0.32, 0.46, 0.14, 0, 0.54, 4);
  return new Float32Array(vertices);
}

const vertex = `#version 300 es
layout(location = 0) in vec3 corner;
layout(location = 1) in vec4 facet;
layout(location = 2) in vec4 tree;
uniform mat4 clip;
uniform highp sampler2D ground;
uniform vec3 sun;
uniform float diameter;
uniform float density;
uniform float opacity;
uniform float pixelsPerMeter;
out mediump vec4 color;

void main() {
  vec2 uv = tree.xy / diameter;
  vec4 dem = textureLod(ground, vec2(uv.x, -uv.y) + 0.5, 0.0);
  // MapLibre returns surface height in meters, already exaggerated.
  vec4 base = clip * vec4(tree.xy, dem.r, 1.0);
  float projectedHeight = tree.z * pixelsPerMeter / max(base.w, 1.0);
  float visibleDensity = density * mix(0.25, 1.0, smoothstep(1.5, 6.0, projectedHeight));
  float alpha = opacity * (1.0 - smoothstep(0.41, 0.5, max(abs(uv.x), abs(uv.y)))) * smoothstep(0.0, 0.12, visibleDensity - tree.w)
    * smoothstep(0.7, 2.0, projectedHeight);
  if (dem.a < 0.999 || alpha < 0.015 || base.w <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    color = vec4(0.0);
    return;
  }

  float variation = fract(tree.w * 31.0);
  float angle = tree.w * 6.283185;
  mat2 turn = mat2(cos(angle), sin(angle), -sin(angle), cos(angle));
  float radius = min(6.0, 1.45 + tree.z * 0.145) * (0.85 + 0.3 * variation);
  vec3 offset = vec3(turn * corner.xy * radius, corner.z * tree.z);
  gl_Position = base + clip * vec4(offset, 0.0);

  float direct = max(0.0, dot(normalize(vec3(turn * facet.xy, facet.z)), sun));
  float daylight = smoothstep(0.0, 0.18, sun.z);
  vec3 needles = mix(vec3(.075,.205,.22), vec3(.19,.36,.32), variation);
  vec3 lit = needles * (0.64 + daylight * 0.33) + daylight * direct * vec3(.25,.24,.15);
  vec3 snow = vec3(.64,.76,.84) + daylight * direct * vec3(.34,.21,.11);
  vec3 pine = mix(lit * facet.w, snow, smoothstep(.50, 1.1, corner.z) * .38);
  color = vec4(pine * alpha, alpha);
}`;

const fragment = `#version 300 es
precision mediump float;
in mediump vec4 color;
out vec4 pixel;
void main() {
  pixel = color;
}`;

function createProgram(gl: WebGL2RenderingContext): WebGLProgram | null {
  const program = gl.createProgram();
  if (!program) return null;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) {
      gl.deleteProgram(program);
      return null;
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      if (import.meta.env?.DEV)
        console.warn("Woodland shader", gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      gl.deleteProgram(program);
      return null;
    }
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  if (import.meta.env?.DEV)
    console.warn("Woodland program", gl.getProgramInfoLog(program));
  gl.deleteProgram(program);
  return null;
}

function lightAngle(value: unknown, fallback: number) {
  const angle = Array.isArray(value) ? value[0] : value;
  return (
    ((typeof angle === "number" && Number.isFinite(angle) ? angle : fallback) *
      Math.PI) /
    180
  );
}

export class WoodlandLayer implements CustomLayerInterface {
  readonly id = "woodland-trees";
  readonly type = "custom";
  readonly renderingMode = "3d";
  private map?: Map;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private mesh: WebGLBuffer | null = null;
  private instances: WebGLBuffer | null = null;
  private ground: WebGLTexture | null = null;
  private groundReady = false;
  private vertexCount = 0;
  private pendingUpload = false;
  private origin = new MercatorCoordinate(0, 0);
  private worldX = 0;
  private radius = 0;
  private points: Float32Array = new Float32Array(0);
  private clip = new Float32Array(16);
  private uniforms: Record<string, WebGLUniformLocation | null> = {};

  get supported() {
    return !!this.program;
  }

  setTrees(center: [number, number], radius: number, points: Float32Array) {
    this.origin = MercatorCoordinate.fromLngLat(center);
    this.radius = radius;
    // The worker sorts by seed for a stable prefix at each zoom.
    this.points = points;
    this.pendingUpload = true;
    this.groundReady = false;
    this.map?.triggerRepaint();
  }

  onAdd(map: Map, gl: WebGL2RenderingContext) {
    if (!gl.getExtension("EXT_color_buffer_float")) return;
    this.map = map;

    this.program = createProgram(gl);
    this.vao = gl.createVertexArray();
    this.mesh = gl.createBuffer();
    this.instances = gl.createBuffer();
    this.ground = gl.createTexture();
    if (
      !this.program ||
      !this.vao ||
      !this.mesh ||
      !this.instances ||
      !this.ground
    ) {
      this.onRemove(map, gl);
      return;
    }
    for (const name of [
      "clip",
      "ground",
      "sun",
      "diameter",
      "density",
      "opacity",
      "pixelsPerMeter",
    ]) {
      this.uniforms[name] = gl.getUniformLocation(this.program, name);
    }

    const previousVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
    const previousBuffer = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
    const previousTexture = gl.getParameter(gl.TEXTURE_BINDING_2D);
    const mesh = coniferMesh();
    this.vertexCount = mesh.length / 7;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.mesh);
    gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, pointSize, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(2, 1);
    gl.bindVertexArray(previousVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, previousBuffer);

    gl.bindTexture(gl.TEXTURE_2D, this.ground);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, heightMapSize, heightMapSize);
    const filter = gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, previousTexture);
    this.pendingUpload = true;
  }

  onRemove(_map: Map, gl: WebGL2RenderingContext) {
    gl.deleteTexture(this.ground);
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.mesh);
    gl.deleteBuffer(this.instances);
    gl.deleteProgram(this.program);
    this.ground = this.vao = this.mesh = this.instances = this.program = null;
    this.map = undefined;
    this.points = new Float32Array(0);
    this.groundReady = false;
  }

  prerender(_gl: WebGL2RenderingContext, args: CustomRenderMethodInput) {
    this.groundReady = false;
    const map = this.map;
    if (
      !map ||
      !this.ground ||
      !args.renderTerrainHeightMap ||
      !this.points.length ||
      this.radius <= 0 ||
      map.getZoom() < woodlandMinZoom ||
      map.getPitch() <= 0
    )
      return;

    const cameraX = MercatorCoordinate.fromLngLat(map.getCenter()).x;
    this.worldX = this.origin.x + Math.round(cameraX - this.origin.x);
    const radius = this.radius * this.origin.meterInMercatorCoordinateUnits();
    const { y } = this.origin;
    args.renderTerrainHeightMap({
      texture: this.ground,
      width: heightMapSize,
      height: heightMapSize,
      bounds: [
        this.worldX - radius,
        y - radius,
        this.worldX + radius,
        y + radius,
      ],
    });
    this.groundReady = true;
  }

  render(gl: WebGL2RenderingContext, args: CustomRenderMethodInput) {
    const map = this.map;
    if (!map || !this.groundReady) return;

    const zoomFade = Math.max(
      0,
      Math.min(
        1,
        (map.getZoom() - woodlandMinZoom) / (fullZoom - woodlandMinZoom),
      ),
    );
    const { count, density } = woodlandDrawRange(
      this.points,
      0.2 + zoomFade * 0.92,
    );
    const opacity = Math.min(zoomFade * 2, map.getPitch() / 20, 1);
    if (opacity <= 0 || !count) return;

    // Compose the local origin in double precision before uploading the matrix.
    const matrix = args.defaultProjectionData.mainMatrix;
    const scale = this.origin.meterInMercatorCoordinateUnits();
    for (let i = 0; i < 12; i++) this.clip[i] = matrix[i] * scale;
    for (let i = 0; i < 4; i++) {
      this.clip[12 + i] =
        matrix[12 + i] +
        matrix[i] * this.worldX +
        matrix[i + 4] * this.origin.y;
    }

    const shade = map.getLayer("hillshade");
    const paint = (
      property:
        | "hillshade-illumination-direction"
        | "hillshade-illumination-altitude"
        | "hillshade-illumination-anchor",
    ) => shade && map.getPaintProperty("hillshade", property);
    const anchor = paint("hillshade-illumination-anchor") ?? "viewport";
    const azimuth =
      lightAngle(paint("hillshade-illumination-direction"), 315) +
      (shade && anchor === "viewport" ? (map.getBearing() * Math.PI) / 180 : 0);
    const altitude = lightAngle(paint("hillshade-illumination-altitude"), 35);

    if (this.pendingUpload) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
      gl.bufferData(gl.ARRAY_BUFFER, this.points, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      this.pendingUpload = false;
    }

    const u = this.uniforms;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.ground);
    gl.uniform1i(u.ground, 0);
    gl.uniform1f(u.diameter, this.radius * 2);
    gl.uniform1f(u.density, density);
    gl.uniform1f(u.opacity, opacity);
    gl.uniform1f(
      u.pixelsPerMeter,
      map.getCanvas().clientWidth *
        Math.hypot(this.clip[0], this.clip[4]) *
        0.5,
    );
    gl.uniformMatrix4fv(u.clip, false, this.clip);
    gl.uniform3f(
      u.sun,
      Math.sin(azimuth) * Math.cos(altitude),
      -Math.cos(azimuth) * Math.cos(altitude),
      Math.sin(altitude),
    );
    // MapLibre's translucent 3D pass sets premultiplied alpha blending
    // and LEQUAL depth testing with writes to the shared terrain depth buffer.
    gl.drawArraysInstanced(gl.TRIANGLES, 0, this.vertexCount, count);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindVertexArray(null);
  }
}
